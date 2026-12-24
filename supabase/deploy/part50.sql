-- Z Trust: deploy part 50 = migration 20261118000050_monitoring_hardening.sql
-- (numbered 50 on purpose: it does not depend on the package migrations numbered 39 to 41 and does not get in their way)
-- Errors from people's browsers kept for the operator; approval PINs moved out of reach of staff; nobody raises their own
-- access; a limit on wrong PIN tries; credit limits; three helpers that answered for any business; webhook addresses; fixed search path on every function.
-- Run it once, as one statement batch, on a database that has parts 1 to 9. It is safe to run again.
-- Errors seen in people's browsers are kept for the operator, and trigger functions get a fixed search path.

-- ============================== errors from the app
-- One row per distinct error per day; the same error again only raises the count. No customer data: the message, where in the
-- code it happened, the screen, the app version and the browser. Rows are read from the database dashboard only.
create table if not exists public.client_errors (
  id          bigint generated always as identity primary key,
  day         date not null default current_date,
  fingerprint text not null,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  hits        integer not null default 1,
  tenant_id   uuid references public.tenants(id) on delete set null,
  user_id     uuid,
  kind        text not null default 'error',
  message     text not null,
  stack       text,
  route       text,
  app_version text,
  lang        text,
  user_agent  text,
  unique (day, fingerprint)
);
alter table public.client_errors enable row level security;   -- no policy on purpose: nobody reads or writes it through the API
revoke all on public.client_errors from anon, authenticated;
create index if not exists client_errors_last_seen on public.client_errors(last_seen desc);

create or replace function public.log_client_error(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_msg text := left(btrim(coalesce(p->>'message', '')), 500); v_route text := left(coalesce(p->>'route', ''), 120);
        v_kind text := case when p->>'kind' in ('error', 'promise', 'render') then p->>'kind' else 'error' end;
        v_fp text; v_tenant uuid; v_today integer;
begin
  if v_msg = '' then return; end if;
  v_fp := md5(v_kind || '|' || v_msg || '|' || split_part(coalesce(p->>'stack', ''), E'\n', 2) || '|' || v_route);
  -- a known error today: count it and stop
  update client_errors set hits = hits + 1, last_seen = now() where day = current_date and fingerprint = v_fp;
  if found then return; end if;
  -- a flood (a broken release, or somebody calling this in a loop) cannot fill the database: in a day, 100 distinct errors
  -- from signed-out callers and 300 from signed-in ones, counted apart so one cannot crowd out the other
  select count(*) into v_today from client_errors where day = current_date and (user_id is null) = (auth.uid() is null);
  if (auth.uid() is null and v_today >= 100) or v_today >= 300 then return; end if;
  -- the business is recorded only when the caller really belongs to it
  begin v_tenant := nullif(p->>'tenant', '')::uuid; exception when others then v_tenant := null; end;
  if v_tenant is not null and not is_member(v_tenant) then v_tenant := null; end if;
  insert into client_errors(fingerprint, tenant_id, user_id, kind, message, stack, route, app_version, lang, user_agent)
  values (v_fp, v_tenant, auth.uid(), v_kind, v_msg, left(p->>'stack', 4000), v_route, left(p->>'version', 40), left(p->>'lang', 8), left(p->>'ua', 300))
  on conflict (day, fingerprint) do update set hits = client_errors.hits + 1, last_seen = now();
  -- kept for 60 days
  delete from client_errors where day < current_date - 60;
end $$;
revoke execute on function public.log_client_error(jsonb) from public;
grant execute on function public.log_client_error(jsonb) to anon, authenticated;

-- ============================== fixed search path on trigger and helper functions
-- They ran with the caller's search path. Nothing in them is schema-qualified by the caller today, but a fixed path closes the door.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
              and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')   -- leave extension functions alone
  loop
    execute format('alter function %s set search_path = public, extensions', f.sig);
  end loop;
end $$;

-- ============================== approval PINs are no longer readable by staff
-- Every member could read memberships.pin_hash of every colleague (the read policy covers the whole row), and a 4 to 6 digit PIN
-- is found from its hash in seconds. The hash now lives in a table the API cannot reach; memberships.pin_hash only says whether
-- a PIN is set ('set' or null), so screens and older copies of the app keep working unchanged.
create table if not exists public.member_pins (
  tenant_id  uuid not null,
  user_id    uuid not null,
  pin_hash   text not null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id),
  foreign key (tenant_id, user_id) references public.memberships(tenant_id, user_id) on delete cascade
);
alter table public.member_pins enable row level security;   -- no policy on purpose
revoke all on public.member_pins from anon, authenticated;
comment on column public.memberships.pin_hash is 'Only says whether an approval PIN is set: ''set'' or null. The hash is in member_pins, which the API cannot read.';

-- whoever writes a hash here (sign-up, "set my PIN", seeders): it is moved away at once; clearing the column removes the PIN
create or replace function public.member_pin_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.pin_hash is null then
    delete from member_pins where tenant_id = new.tenant_id and user_id = new.user_id;
  elsif new.pin_hash like '$2%' then
    insert into member_pins(tenant_id, user_id, pin_hash) values (new.tenant_id, new.user_id, new.pin_hash)
    on conflict (tenant_id, user_id) do update set pin_hash = excluded.pin_hash, updated_at = now();
    update memberships set pin_hash = 'set' where tenant_id = new.tenant_id and user_id = new.user_id;
  end if;
  return null;
end $$;
revoke execute on function public.member_pin_sync() from public, anon, authenticated;
drop trigger if exists member_pin_sync on public.memberships;
create trigger member_pin_sync after insert or update of pin_hash on public.memberships for each row execute function public.member_pin_sync();

-- the hashes that are there today
insert into public.member_pins(tenant_id, user_id, pin_hash)
select tenant_id, user_id, pin_hash from public.memberships where pin_hash like '$2%' on conflict (tenant_id, user_id) do nothing;
update public.memberships set pin_hash = 'set' where pin_hash like '$2%';

-- Wrong tries are limited: 8 in 10 minutes for whoever is asking, then a stop of 10 minutes from the eighth. This slows guessing
-- (about 1,100 tries a day at most for one account); it does not make a 4-digit PIN safe against a patient insider. A refused call is rolled back, so the
-- count cannot be kept in a table; sequences are the one thing a rolled-back call still leaves behind. 256 pairs of them
-- (window start, wrong tries), picked by business and caller.
create schema if not exists zt_guard;
revoke all on schema zt_guard from public, anon, authenticated;
do $$ begin
  for i in 0..255 loop
    execute format('create sequence if not exists zt_guard.t_%s minvalue 0 start 0', lpad(i::text, 3, '0'));
    execute format('create sequence if not exists zt_guard.c_%s minvalue 1 start 1', lpad(i::text, 3, '0'));
  end loop;
end $$;

-- who, among the people allowed to approve this, has this PIN (p_not: someone who may not approve their own work)
create or replace function public._pin_match(p_tenant uuid, p_pin text, p_perm text, p_value numeric, p_not uuid default null) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare v uuid; b text := lpad((hashtext(p_tenant::text || coalesce(auth.uid()::text, ''))::bigint & 255)::text, 3, '0');
        v_now bigint := extract(epoch from clock_timestamp())::bigint; v_start bigint; v_n bigint; v_called boolean;
begin
  execute format('select last_value from zt_guard.t_%s', b) into v_start;
  if v_now - v_start >= 600 then
    perform setval(format('zt_guard.t_%s', b)::regclass, v_now);
    perform setval(format('zt_guard.c_%s', b)::regclass, 1, false);
  else
    execute format('select last_value, is_called from zt_guard.c_%s', b) into v_n, v_called;
    if v_called and v_n >= 8 then
      raise log 'approval PIN stopped after wrong tries: business % caller %', p_tenant, auth.uid();
      raise exception 'too many wrong PINs. Wait 10 minutes and try again.' using errcode = 'ZT429';
    end if;
  end if;
  select m.user_id into v from memberships m
   where m.tenant_id = p_tenant and m.is_active and (p_not is null or m.user_id <> p_not)
     and exists (select 1 from member_pins mp where mp.tenant_id = m.tenant_id and mp.user_id = m.user_id and mp.pin_hash = crypt(p_pin, mp.pin_hash))
     and role_has(p_tenant, m.role, p_perm)
     and (role_limit(p_tenant, m.role, p_perm) is null or p_value is null or p_value <= role_limit(p_tenant, m.role, p_perm))
   limit 1;
  if v is null and nextval(format('zt_guard.c_%s', b)::regclass) >= 8 then
    perform setval(format('zt_guard.t_%s', b)::regclass, v_now);   -- the wait starts at the eighth wrong try
  end if;
  return v;
end $$;
revoke execute on function public._pin_match(uuid, text, text, numeric, uuid) from public, anon, authenticated;

create or replace function public._require(p_tenant uuid, p_perm text, p_value numeric, p_pin text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_role text := my_role(p_tenant);
  v_lim numeric;
  v_approver uuid;
begin
  if v_role is null then raise exception 'not a member of this business' using errcode = '42501'; end if;
  if role_has(p_tenant, v_role, p_perm) then
    v_lim := role_limit(p_tenant, v_role, p_perm);
    if v_lim is null or p_value is null or p_value <= v_lim then return null; end if;
  end if;
  if p_pin is null or length(p_pin) < 4 then
    raise exception 'APPROVAL_REQUIRED:%', p_perm using errcode = 'ZT401';
  end if;
  v_approver := _pin_match(p_tenant, p_pin, p_perm, p_value);
  if v_approver is null then
    raise exception 'APPROVAL_DENIED:%', p_perm using errcode = 'ZT403';
  end if;
  return v_approver;
end $$;

-- the two "someone else must approve" checks use the same PIN check (patched in place, whatever version is installed)
do $$ declare r record; d text; n text;
begin
  for r in select * from (values
      ('public.approve_po(uuid,text)'::regprocedure,         $q$v_appr := _pin_match(o.tenant_id, p_pin, 'purchase.approve', o.total, o.created_by);$q$),
      ('public.post_journal_draft(uuid,text)'::regprocedure, $q$v_appr := _pin_match(d.tenant_id, p_pin, 'finance.post', d.total, d.created_by);$q$)) x(f, call) loop
    d := pg_get_functiondef(r.f);
    n := regexp_replace(d, 'select m\.user_id into v_appr from memberships m.*?limit 1;', r.call);
    if n = d then
      if d like '%_pin_match(%' then continue; end if;   -- already done
      raise exception 'could not move the PIN check of %', r.f;
    end if;
    execute n;
  end loop;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc ~ 'crypt\(p_pin, m\.pin_hash\)') then
    raise exception 'a function still checks the PIN against memberships.pin_hash';
  end if;
end $$;

-- a new PIN is hashed with more work than before
create or replace function public.set_my_pin(p_tenant uuid, p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN must be 4 to 6 digits'; end if;
  update memberships set pin_hash = crypt(p_pin, gen_salt('bf', 10))
   where tenant_id = p_tenant and user_id = auth.uid();
  if not found then raise exception 'not a member' using errcode = '42501'; end if;
end $$;

-- ============================== staff: nobody raises their own access or hands out authority they do not hold
-- A member with "manage staff" could change their own role (a manager or HR became an accountant), write a colleague's PIN,
-- or give anyone a role with authority over the books. Roles that carry authority over money, payroll, staff or settings
-- can be given only by the owner or by someone who holds that same authority.
create or replace function public.can_grant_role(p_tenant uuid, p_role text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(my_role(p_tenant) = 'owner', false)
      or (p_role <> 'owner' and has_perm(p_tenant, 'staff.manage') and not exists (
            select 1 from role_permissions rp
             where rp.tenant_id = p_tenant and rp.role = p_role
               and ((rp.permission like 'finance.%' and rp.permission <> 'finance.view')
                    or rp.permission in ('payroll.run', 'payables.pay', 'staff.manage', 'settings.manage', 'hr.manage'))
               and not exists (select 1 from role_permissions mine
                                where mine.tenant_id = p_tenant and mine.role = my_role(p_tenant) and mine.permission = rp.permission)));
$$;
revoke execute on function public.can_grant_role(uuid, text) from public, anon;
grant execute on function public.can_grant_role(uuid, text) to authenticated;

create or replace function public.guard_membership() returns trigger
language plpgsql set search_path = public as $$
begin
  -- the server's own functions and the dashboard are trusted; these rules are for what arrives straight from the app
  if current_setting('zt.trusted', true) = 'on' or current_user in ('postgres', 'service_role', 'supabase_admin') then return new; end if;
  if tg_op = 'INSERT' then
    if new.pin_hash is not null then raise exception 'a PIN is set only by its owner' using errcode = '42501'; end if;
    if not can_grant_role(new.tenant_id, new.role) then
      raise exception 'only the owner, or someone who holds the same authority, can give this role' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.tenant_id <> old.tenant_id or new.user_id <> old.user_id then raise exception 'a staff record cannot be moved' using errcode = '42501'; end if;
  if new.pin_hash is distinct from old.pin_hash and new.pin_hash is not null then
    raise exception 'a PIN is set only by its owner' using errcode = '42501';
  end if;
  if old.user_id = auth.uid() and (new.role <> old.role or new.branch_ids is distinct from old.branch_ids or new.is_active <> old.is_active) then
    raise exception 'you cannot change your own role or access' using errcode = '42501';
  end if;
  if new.role <> old.role and not (can_grant_role(new.tenant_id, new.role) and can_grant_role(new.tenant_id, old.role)) then
    raise exception 'only the owner, or someone who holds the same authority, can give this role' using errcode = '42501';
  end if;
  -- stopping someone's access is always open to whoever manages staff (and is written to the audit log); giving access back,
  -- changing branches or clearing the PIN of someone who holds more authority is not
  if (new.pin_hash is distinct from old.pin_hash or new.branch_ids is distinct from old.branch_ids or (new.is_active and not old.is_active))
     and not can_grant_role(new.tenant_id, old.role) then
    raise exception 'only the owner, or someone who holds the same authority, can change this person''s access' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists guard_membership on public.memberships;
create trigger guard_membership before insert or update on public.memberships for each row execute function public.guard_membership();

create or replace function public.guard_membership_delete() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_setting('zt.trusted', true) = 'on' or current_user in ('postgres', 'service_role', 'supabase_admin') then return old; end if;
  if not can_grant_role(old.tenant_id, old.role) then
    raise exception 'only the owner, or someone who holds the same authority, can change this person''s access' using errcode = '42501';
  end if;
  return old;
end $$;
drop trigger if exists guard_membership_delete on public.memberships;
create trigger guard_membership_delete before delete on public.memberships for each row execute function public.guard_membership_delete();

-- every member added or removed and every change of role or access is written to the audit log: the owner sees who did what to whom
create or replace function public.audit_membership() returns trigger
language plpgsql security definer set search_path = public as $$
declare m memberships%rowtype; v_what text;
begin
  if tg_op = 'DELETE' then m := old; v_what := 'removed (' || old.role || ')';
  elsif tg_op = 'INSERT' then
    if new.role = 'owner' then return null; end if;   -- a new business: nothing to tell
    m := new; v_what := 'added as ' || new.role;
  else
    m := new;
    v_what := case when new.role <> old.role then old.role || ' → ' || new.role
                   when new.is_active <> old.is_active then case when new.is_active then 'access restored' else 'access stopped' end
                   when old.pin_hash is not null and new.pin_hash is null then 'PIN cleared'
                   when new.branch_ids is distinct from old.branch_ids then 'branches changed' end;
    if v_what is null then return null; end if;
  end if;
  if not exists (select 1 from tenants where id = m.tenant_id) then return null; end if;   -- the whole business is being removed
  perform _audit(m.tenant_id, null, 'staff.access', 'membership', m.user_id, null, v_what, null,
                 jsonb_build_object('name', m.display_name, 'role', m.role, 'active', m.is_active)
                 || case when tg_op = 'UPDATE' then jsonb_build_object('was', old.role) else '{}'::jsonb end);
  return null;
end $$;
revoke execute on function public.audit_membership() from public, anon, authenticated;
drop trigger if exists audit_membership on public.memberships;
create trigger audit_membership after insert or update or delete on public.memberships for each row execute function public.audit_membership();

-- ============================== customers: a credit limit or a price list is set only by someone who manages customers
-- Anyone who sells may add a customer; they could add one with any credit limit and then sell on account with no approval.
create or replace function public.guard_customer_insert() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_setting('zt.trusted', true) = 'on' or current_user in ('postgres', 'service_role', 'supabase_admin') then return new; end if;
  if (coalesce(new.credit_limit, 0) <> 0 or new.price_list_id is not null) and not has_perm(new.tenant_id, 'customers.manage') then
    raise exception 'only someone who manages customers can set a credit limit or a price list' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists guard_customer_insert on public.customers;
create trigger guard_customer_insert before insert on public.customers for each row execute function public.guard_customer_insert();

-- ============================== three helpers answered for any business
-- customer_points, recipe_cost and package_session_value took an id and answered whoever asked. They now run with the caller's own access, so the
-- row rules decide; called from inside a sale they behave as before.
alter function public.customer_points(uuid) security invoker;
alter function public.recipe_cost(uuid) security invoker;
alter function public.package_session_value(uuid, integer) security invoker;

-- ============================== webhooks go to public https addresses only
-- The address was accepted as long as it started with http: a server-side request could be pointed at an internal address.
do $$ declare d text := pg_get_functiondef('public.save_webhook(uuid,jsonb)'::regprocedure); n text;
begin
  n := replace(d, $q$if coalesce(p->>'url','') !~ '^https?://[^\s]+$' then$q$,
                  $q$if coalesce(p->>'url','') !~* '^https://([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(:[0-9]{1,5})?([/?#][^\s]*)?$'
     or p->>'url' ~* '^https://[^/?#]*\.(local|localhost|internal|intranet|lan|home|corp)(:[0-9]+)?([/?#]|$)' then$q$);
  if n = d then
    if d like '%intranet|lan|home%' then return; end if;
    raise exception 'could not tighten the webhook address check';
  end if;
  execute n;
end $$;
