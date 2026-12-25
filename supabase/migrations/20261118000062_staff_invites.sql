-- Adding staff with a link.
-- The owner (or whoever manages staff) makes an invitation and hands its link to the person: by WhatsApp, on paper, by any means.
-- The person opens the link, signs in or makes an account, and joins with the role chosen for them.
-- No e-mail has to be sent and nothing outside the database is needed.
-- Only a fingerprint of the link's secret is kept: someone who reads the table cannot join with it.

create table if not exists public.staff_invites (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  role         text not null check (role <> 'owner'),
  display_name text not null check (btrim(display_name) <> '' and length(display_name) <= 80),
  email        text check (email is null or (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 200)),
  branch_ids   uuid[],
  token_hash   text not null unique,
  foreign key (tenant_id, role) references public.roles(tenant_id, key) on update cascade on delete cascade,
  created_by   uuid not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '7 days',
  accepted_by  uuid,
  accepted_at  timestamptz,
  revoked_at   timestamptz
);
create index if not exists staff_invites_tenant on public.staff_invites(tenant_id) where accepted_at is null and revoked_at is null;

-- read and changed only through the functions below
alter table public.staff_invites enable row level security;
revoke all on public.staff_invites from anon, authenticated;

create or replace function public._invite_hash(p_token text) returns text
language sql immutable set search_path = public as $$ select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') $$;
revoke execute on function public._invite_hash(text) from public, anon, authenticated;

-- make an invitation; the link's secret is returned once and never again
create or replace function public.create_staff_invite(p_tenant uuid, p_role text, p_display_name text, p_email text default null, p_branch_ids uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_token text; v_id uuid; v_exp timestamptz; v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_name text := btrim(coalesce(p_display_name, '')); v_max int; v_used int;
begin
  if not has_perm(p_tenant, 'staff.manage') then raise exception 'You are not allowed to manage staff' using errcode = '42501'; end if;
  if p_role is null or p_role = 'owner' or not exists (select 1 from roles r where r.tenant_id = p_tenant and r.key = p_role) then
    raise exception 'choose a role' using errcode = 'ZT422';
  end if;
  if not can_grant_role(p_tenant, p_role) then
    raise exception 'only the owner, or someone who holds the same authority, can give this role' using errcode = '42501';
  end if;
  if v_name = '' or length(v_name) > 80 then raise exception 'enter the person''s name' using errcode = 'ZT422'; end if;
  if v_email is not null and (v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 200) then raise exception 'enter a valid e-mail' using errcode = 'ZT422'; end if;
  -- a link without an address is for front-line roles only: any right beyond selling, serving and cooking (approving, managing,
  -- adjusting stock, buying, seeing the accounts) ties the invitation to one confirmed address
  if v_email is null and exists (select 1 from role_permissions rp where rp.tenant_id = p_tenant and rp.role = p_role
       and rp.permission not in ('sale.create', 'sale.discount', 'sale.refund', 'sale.open_item', 'payments.receive', 'kds.view', 'kds.bump',
                                 'inventory.view', 'inventory.receive', 'purchase.request', 'shift.view_expected')) then
    raise exception 'this role needs the person''s e-mail: a link without one is only for roles that sell, serve or cook' using errcode = 'ZT422';
  end if;
  if p_branch_ids is not null and exists (select 1 from unnest(p_branch_ids) b where not exists (select 1 from branches x where x.id = b and x.tenant_id = p_tenant)) then
    raise exception 'unknown branch' using errcode = 'ZT422';
  end if;
  -- the package's number of users counts the invitations still open, so a link is never made that cannot be used
  v_max := (_plan_limits(p_tenant)->>'users')::int;
  select (select count(*) from memberships where tenant_id = p_tenant and is_active)
       + (select count(*) from staff_invites where tenant_id = p_tenant and accepted_at is null and revoked_at is null and expires_at > now()) into v_used;
  if v_max is not null and v_used >= v_max then
    raise exception 'Your plan allows % user(s). Upgrade to add more.', v_max using errcode = 'ZT422', hint = 'plan_limit:users';
  end if;
  if (select count(*) from staff_invites where tenant_id = p_tenant and accepted_at is null and revoked_at is null and expires_at > now()) >= 50 then
    raise exception 'too many open invitations: cancel some first' using errcode = 'ZT422';
  end if;
  v_token := encode(gen_random_bytes(24), 'hex');
  insert into staff_invites(tenant_id, role, display_name, email, branch_ids, token_hash, created_by)
  values (p_tenant, p_role, v_name, v_email, p_branch_ids, _invite_hash(v_token), auth.uid())
  returning id, expires_at into v_id, v_exp;
  perform _audit(p_tenant, null, 'staff.invite', 'staff_invite', v_id, null, null, null, jsonb_build_object('role', p_role, 'name', v_name, 'email', v_email));
  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp);
end $$;
revoke execute on function public.create_staff_invite(uuid, text, text, text, uuid[]) from public, anon;
grant execute on function public.create_staff_invite(uuid, text, text, text, uuid[]) to authenticated;

-- the invitations still open (never the secret)
create or replace function public.staff_invites_open(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not has_perm(p_tenant, 'staff.manage') then raise exception 'You are not allowed to manage staff' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'role', i.role, 'display_name', i.display_name, 'email', i.email,
                 'created_at', i.created_at, 'expires_at', i.expires_at) order by i.created_at desc), '[]')
            from staff_invites i where i.tenant_id = p_tenant and i.accepted_at is null and i.revoked_at is null and i.expires_at > now());
end $$;
revoke execute on function public.staff_invites_open(uuid) from public, anon;
grant execute on function public.staff_invites_open(uuid) to authenticated;

create or replace function public.revoke_staff_invite(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare i staff_invites%rowtype;
begin
  select * into i from staff_invites where id = p_id;
  if not found then raise exception 'You are not allowed to manage staff' using errcode = '42501'; end if;
  if not has_perm(i.tenant_id, 'staff.manage') then raise exception 'You are not allowed to manage staff' using errcode = '42501'; end if;
  if i.accepted_at is not null then raise exception 'this invitation was already used' using errcode = 'ZT422'; end if;
  update staff_invites set revoked_at = now() where id = p_id and revoked_at is null;
  perform _audit(i.tenant_id, null, 'staff.invite_cancel', 'staff_invite', p_id, null, null, null, jsonb_build_object('name', i.display_name));
end $$;
revoke execute on function public.revoke_staff_invite(uuid) from public, anon;
grant execute on function public.revoke_staff_invite(uuid) to authenticated;

-- what the person sees before joining: the business, the role, and whether the link still works.
-- Open to anyone who holds the link; without it nothing can be read (the secret is 192 random bits).
create or replace function public.staff_invite_info(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare i staff_invites%rowtype; t tenants%rowtype; r roles%rowtype;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{48}$' then return jsonb_build_object('status', 'unknown'); end if;
  select * into i from staff_invites where token_hash = _invite_hash(p_token);
  if not found then return jsonb_build_object('status', 'unknown'); end if;
  select * into t from tenants where id = i.tenant_id;
  select * into r from roles where tenant_id = i.tenant_id and key = i.role;
  return jsonb_build_object(
    'status', case when i.accepted_at is not null then 'used' when i.revoked_at is not null then 'cancelled' when i.expires_at <= now() then 'expired' else 'open' end,
    'business', t.name, 'business_ar', t.name_ar, 'role', i.role, 'role_name', r.name_en, 'role_name_ar', r.name_ar, 'display_name', i.display_name,
    'email_needed', i.email is not null,
    -- shown in part only, so the person knows which of their addresses to use
    'email_hint', case when i.email is null then null else left(i.email, 2) || '•••' || substring(i.email from '@.*$') end);
end $$;
revoke execute on function public.staff_invite_info(text) from public;
grant execute on function public.staff_invite_info(text) to anon, authenticated;

-- join: the signed-in person becomes a member with the invitation's role. One use only.
create or replace function public.accept_staff_invite(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i staff_invites%rowtype; v_uid uuid := auth.uid(); v_email text; v_ok timestamptz;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  if p_token is null or p_token !~ '^[0-9a-f]{48}$' then raise exception 'this invitation link is not valid' using errcode = 'ZT422'; end if;
  select * into i from staff_invites where token_hash = _invite_hash(p_token) for update;
  if not found then raise exception 'this invitation link is not valid' using errcode = 'ZT422'; end if;
  if i.accepted_at is not null then raise exception 'this invitation was already used' using errcode = 'ZT422'; end if;
  if i.revoked_at is not null then raise exception 'this invitation was cancelled' using errcode = 'ZT422'; end if;
  if i.expires_at <= now() then raise exception 'this invitation has expired: ask for a new one' using errcode = 'ZT422'; end if;
  if i.email is not null then
    -- an invitation made for an address is only for the person who has shown that the address is theirs
    select lower(u.email), u.email_confirmed_at into v_email, v_ok from auth.users u where u.id = v_uid;
    if v_email is distinct from i.email then raise exception 'this invitation is for another e-mail address' using errcode = '42501'; end if;
    if v_ok is null then raise exception 'confirm your e-mail first, then open the invitation again' using errcode = '42501'; end if;
  end if;
  if exists (select 1 from memberships where tenant_id = i.tenant_id and user_id = v_uid) then
    raise exception 'you are already in this business' using errcode = 'ZT422';
  end if;
  -- the role was checked when the invitation was made; the package's number of users is checked again by the table's own rule
  perform set_config('zt.trusted', 'on', true);
  insert into memberships(tenant_id, user_id, role, display_name, branch_ids, is_active)
  values (i.tenant_id, v_uid, i.role, i.display_name, i.branch_ids, true);
  perform set_config('zt.trusted', 'off', true);
  update staff_invites set accepted_by = v_uid, accepted_at = now() where id = i.id;
  insert into audit_log(tenant_id, user_id, action, entity, entity_id, meta)
  values (i.tenant_id, v_uid, 'staff.join', 'staff_invite', i.id, jsonb_build_object('role', i.role, 'name', i.display_name, 'invited_by', i.created_by));
  return jsonb_build_object('tenant_id', i.tenant_id, 'role', i.role);
end $$;
revoke execute on function public.accept_staff_invite(text) from public, anon;
grant execute on function public.accept_staff_invite(text) to authenticated;
