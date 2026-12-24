// Invites a staff member by e-mail and adds them to the business with a role.
// Who may give which role is decided in the database (assignable_roles, add_member) with the caller's own sign-in;
// the service role is only used to send the invitation, never to write the membership.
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
    if (!tenant_id || !email || !role) return json({ error: 'tenant_id, email and role are required' }, 400)

    const url = Deno.env.get('SUPABASE_URL')!
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: roles, error: permErr } = await caller.rpc('assignable_roles', { p_tenant: tenant_id })
    if (permErr || !roles?.length) return json({ error: 'You are not allowed to manage staff' }, 403)
    if (!roles.includes(role)) return json({ error: 'Only the owner can give this role' }, 403)

    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    let userId: string | undefined
    const invited = await admin.auth.admin.inviteUserByEmail(email, { data: { display_name } })
    if (invited.error) {
      // already registered: look the user up instead
      for (let page = 1; !userId; page++) {
        const { data: list, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
        userId = list?.users.find((u) => u.email?.toLowerCase() === String(email).toLowerCase())?.id
        if (error || (list?.users.length ?? 0) < 1000) break
      }
      if (!userId) return json({ error: invited.error.message }, 400)
    } else userId = invited.data.user?.id

    const { error } = await caller.rpc('add_member', { p_tenant: tenant_id, p_user: userId, p_role: role, p_name: display_name ?? email })
    if (error) return json({ error: error.message }, 400)
    return json({ message: `Invitation sent to ${email}` })
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
})
