// Invites a staff member by e-mail and adds them to the business with a role.
// The caller must have the staff.manage permission and be allowed to give that role (both checked with the caller's own JWT).
// Someone who is already in the business is never changed from here: their role is changed in Settings, under the same rules.
// Deploy: supabase functions deploy invite-staff
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  try {
    const { tenant_id, email, display_name, role } = await req.json()
    if (!tenant_id || !email || typeof role !== 'string' || !role || role === 'owner') return json({ error: 'tenant_id, email and a valid role are required' }, 400)

    const url = Deno.env.get('SUPABASE_URL')!
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: allowed, error: permErr } = await caller.rpc('has_perm', { p_tenant: tenant_id, p_perm: 'staff.manage' })
    if (permErr || !allowed) return json({ error: 'You are not allowed to manage staff' }, 403)
    const { data: grantable, error: grantErr } = await caller.rpc('can_grant_role', { p_tenant: tenant_id, p_role: role })
    if (grantErr || !grantable) return json({ error: 'only the owner, or someone who holds the same authority, can give this role' }, 403)

    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    let userId: string | undefined
    const invited = await admin.auth.admin.inviteUserByEmail(email, { data: { display_name } })
    if (invited.error) {
      // already registered: look the user up instead
      const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 })
      userId = list?.users.find((u) => u.email?.toLowerCase() === String(email).toLowerCase())?.id
      if (!userId) return json({ error: invited.error.message }, 400)
    } else userId = invited.data.user?.id

    // never touch someone who is already in the business (the owner above all): this door only adds
    const { data: existing, error: readErr } = await admin.from('memberships').select('role').eq('tenant_id', tenant_id).eq('user_id', userId).maybeSingle()
    if (readErr) return json({ error: readErr.message }, 400)
    if (existing) return json({ error: 'This person is already in the business. Change their role in Settings.' }, 409)
    const { error } = await admin.from('memberships').insert({ tenant_id, user_id: userId, role, display_name: display_name ?? email, is_active: true })
    if (error) return json({ error: error.message }, 400)
    return json({ message: `Invitation sent to ${email}` })
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
})
