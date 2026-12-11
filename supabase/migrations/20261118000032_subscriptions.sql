-- Z Trust · subscriptions: plan catalog, trial status, upgrade / downgrade requests.
-- Prices live in one table (USD cents) so they can be changed without a release. Payment is provider-agnostic:
-- a paid change is recorded as a pending request; whichever gateway is connected confirms it by calling
-- activate_subscription() with the service role (webhook). Free moves apply at once when usage fits.

create table if not exists public.plans (
  code text primary key,
  sort int not null default 0,
  name_en text not null, name_ar text not null,
  tagline_en text not null default '', tagline_ar text not null default '',
  monthly_cents int not null check (monthly_cents >= 0),
  annual_cents int not null check (annual_cents >= 0),
  max_branches int, max_users int,                 -- null = unlimited
  highlights jsonb not null default '[]',          -- [{en, ar}]
  is_public boolean not null default true,
  is_popular boolean not null default false
);
alter table public.plans enable row level security;
drop policy if exists plans_read on public.plans;
create policy plans_read on public.plans for select to anon, authenticated using (is_public);
grant select on public.plans to anon, authenticated;

insert into public.plans(code, sort, name_en, name_ar, tagline_en, tagline_ar, monthly_cents, annual_cents, max_branches, max_users, is_popular, highlights) values
 ('free', 1, 'Free', 'المجانية', 'Start selling today', 'ابدأ البيع اليوم', 0, 0, 1, 2, false,
  '[{"en":"1 branch, 2 users","ar":"فرع واحد ومستخدمان"},{"en":"All modules for your business type","ar":"كل الوحدات الخاصة بنوع نشاطك"},{"en":"Arabic and English","ar":"عربي وإنجليزي"}]'),
 ('starter', 2, 'Starter', 'البداية', 'For a single shop', 'لمحل واحد', 900, 9000, 1, 5, false,
  '[{"en":"1 branch, 5 users","ar":"فرع واحد و5 مستخدمين"},{"en":"All modules for your business type","ar":"كل الوحدات الخاصة بنوع نشاطك"},{"en":"Roles, approvals and PINs for the team","ar":"أدوار وموافقات وأرقام سرية للفريق"}]'),
 ('business', 3, 'Business', 'الأعمال', 'For growing teams', 'للفرق المتنامية', 1900, 19000, 3, 15, true,
  '[{"en":"3 branches, 15 users","ar":"3 فروع و15 مستخدماً"},{"en":"All modules for your business type","ar":"كل الوحدات الخاصة بنوع نشاطك"},{"en":"Reports per branch and stock transfers","ar":"تقارير لكل فرع وتحويلات مخزون"}]'),
 ('pro', 4, 'Pro', 'الاحترافية', 'For chains and wholesalers', 'للسلاسل وتجار الجملة', 2900, 29000, null, null, false,
  '[{"en":"Unlimited branches and users","ar":"فروع ومستخدمون بلا حدود"},{"en":"All modules for your business type","ar":"كل الوحدات الخاصة بنوع نشاطك"},{"en":"Built for chains and franchises","ar":"مصممة للسلاسل والامتيازات"}]')
on conflict (code) do update set highlights = excluded.highlights;

alter table public.tenants add column if not exists billing_cycle text check (billing_cycle in ('monthly','annual'));
alter table public.tenants add column if not exists plan_renews_at timestamptz;

create table if not exists public.subscription_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid,
  kind text not null check (kind in ('request','activated','downgraded','cancelled')),
  status text not null default 'done' check (status in ('pending_payment','done','cancelled')),
  from_plan text, to_plan text not null references public.plans(code),
  cycle text check (cycle in ('monthly','annual')),
  amount_cents int not null default 0,
  provider text, provider_ref text
);
create index if not exists subscription_events_tenant on public.subscription_events(tenant_id, created_at desc);
create unique index if not exists subscription_events_one_pending on public.subscription_events(tenant_id) where status = 'pending_payment';
alter table public.subscription_events enable row level security;
drop policy if exists subscription_events_read on public.subscription_events;
create policy subscription_events_read on public.subscription_events for select to authenticated using (public.my_role(tenant_id) = 'owner');
grant select on public.subscription_events to authenticated;

-- the guard also protects the new billing columns
create or replace function public.guard_tenant_update() returns trigger language plpgsql as $$
begin
  if current_setting('zt.trusted', true) = 'on' or current_user in ('postgres','service_role','supabase_admin') then return new; end if;
  if new.plan is distinct from old.plan or new.trial_ends_at is distinct from old.trial_ends_at
     or new.billing_cycle is distinct from old.billing_cycle or new.plan_renews_at is distinct from old.plan_renews_at
     or new.addons is distinct from old.addons or new.features is distinct from old.features
     or new.business_profile is distinct from old.business_profile or new.business_type is distinct from old.business_type
     or new.currency is distinct from old.currency or new.currency_decimals is distinct from old.currency_decimals
     or new.country_code is distinct from old.country_code then
    raise exception 'these fields cannot be changed here' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public._plan_usage(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'branches', (select count(*) from branches where tenant_id = p_tenant and is_active),
    'users', (select count(*) from memberships where tenant_id = p_tenant and is_active));
$$;

-- what the owner sees on the Subscription page
create or replace function public.subscription_status(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t tenants%rowtype; pl plans%rowtype; v_state text;
begin
  if not is_member(p_tenant) then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into t from tenants where id = p_tenant;
  select * into pl from plans where code = t.plan;
  v_state := case when t.plan = 'trial' and t.trial_ends_at >= now() then 'trial'
                  when t.plan = 'trial' then 'trial_ended'
                  when t.plan_renews_at is not null and t.plan_renews_at < now() then 'past_due'
                  else 'active' end;
  return jsonb_build_object(
    'plan', t.plan, 'state', v_state, 'cycle', t.billing_cycle, 'renews_at', t.plan_renews_at,
    'trial_ends_at', t.trial_ends_at,
    'trial_days_left', greatest(0, ceil(extract(epoch from (t.trial_ends_at - now())) / 86400.0))::int,
    'usage', _plan_usage(p_tenant),
    'limits', jsonb_build_object('branches', pl.max_branches, 'users', pl.max_users),
    'pending', (select jsonb_build_object('id', e.id, 'to_plan', e.to_plan, 'cycle', e.cycle, 'amount_cents', e.amount_cents, 'created_at', e.created_at)
                from subscription_events e where e.tenant_id = p_tenant and e.status = 'pending_payment'));
end $$;

create or replace function public._apply_plan(p_tenant uuid, p_plan text, p_cycle text, p_until timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('zt.trusted', 'on', true);
  update tenants set plan = p_plan, billing_cycle = p_cycle, plan_renews_at = p_until where id = p_tenant;
  perform set_config('zt.trusted', 'off', true);
end $$;

-- owner: ask for another plan. Free applies at once (when usage fits); paid waits for payment confirmation.
create or replace function public.request_plan_change(p_tenant uuid, p_plan text, p_cycle text default 'monthly') returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tenants%rowtype; pl plans%rowtype; u jsonb; v_amount int; v_id uuid;
begin
  if my_role(p_tenant) is distinct from 'owner' then raise exception 'only the owner can change the plan' using errcode = 'ZT403'; end if;
  select * into t from tenants where id = p_tenant for update;
  select * into pl from plans where code = p_plan and is_public;
  if not found then raise exception 'unknown plan' using errcode = 'ZT422'; end if;
  if p_cycle not in ('monthly','annual') then raise exception 'unknown billing cycle' using errcode = 'ZT422'; end if;
  if t.plan = p_plan and coalesce(t.billing_cycle, 'monthly') = p_cycle then raise exception 'you are already on this plan' using errcode = 'ZT422'; end if;
  u := _plan_usage(p_tenant);
  if pl.max_branches is not null and (u->>'branches')::int > pl.max_branches then
    raise exception 'This plan allows % branch(es); you have %', pl.max_branches, u->>'branches' using errcode = 'ZT422', hint = 'plan_limit:branches';
  end if;
  if pl.max_users is not null and (u->>'users')::int > pl.max_users then
    raise exception 'This plan allows % user(s); you have %', pl.max_users, u->>'users' using errcode = 'ZT422', hint = 'plan_limit:users';
  end if;
  update subscription_events set status = 'cancelled' where tenant_id = p_tenant and status = 'pending_payment';
  v_amount := case when p_cycle = 'annual' then pl.annual_cents else pl.monthly_cents end;
  if v_amount = 0 then
    perform _apply_plan(p_tenant, p_plan, null, null);
    insert into subscription_events(tenant_id, created_by, kind, from_plan, to_plan, amount_cents)
    values (p_tenant, auth.uid(), 'downgraded', t.plan, p_plan, 0);
    return jsonb_build_object('status', 'active', 'plan', p_plan);
  end if;
  insert into subscription_events(tenant_id, created_by, kind, status, from_plan, to_plan, cycle, amount_cents)
  values (p_tenant, auth.uid(), 'request', 'pending_payment', t.plan, p_plan, p_cycle, v_amount) returning id into v_id;
  return jsonb_build_object('status', 'pending_payment', 'request_id', v_id, 'plan', p_plan, 'cycle', p_cycle, 'amount_cents', v_amount, 'currency', 'USD');
end $$;

create or replace function public.cancel_plan_request(p_tenant uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_role(p_tenant) is distinct from 'owner' then raise exception 'only the owner can change the plan' using errcode = 'ZT403'; end if;
  update subscription_events set status = 'cancelled' where tenant_id = p_tenant and status = 'pending_payment';
end $$;

-- payment gateway webhook (service role only): confirm a pending request and start the paid period
create or replace function public.activate_subscription(p_request uuid, p_provider text, p_provider_ref text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e subscription_events%rowtype; v_until timestamptz;
begin
  select * into e from subscription_events where id = p_request for update;
  if not found then raise exception 'unknown request' using errcode = 'ZT422'; end if;
  if e.status = 'done' then return jsonb_build_object('status', 'already_active'); end if;      -- webhooks retry
  if e.status <> 'pending_payment' then raise exception 'request is %', e.status using errcode = 'ZT422'; end if;
  v_until := now() + case when e.cycle = 'annual' then interval '1 year' else interval '1 month' end;
  perform _apply_plan(e.tenant_id, e.to_plan, e.cycle, v_until);
  update subscription_events set status = 'done', kind = 'activated', provider = p_provider, provider_ref = p_provider_ref where id = p_request;
  return jsonb_build_object('status', 'active', 'plan', e.to_plan, 'renews_at', v_until);
end $$;

-- plan limits: a paid or free plan caps active branches and users; the trial is unlimited
create or replace function public.plan_limit_gate() returns trigger language plpgsql security definer set search_path = public as $$
declare pl plans%rowtype; n int;
begin
  if tg_op = 'UPDATE' and not (new.is_active and not old.is_active) then return new; end if;
  if not new.is_active then return new; end if;
  select p.* into pl from plans p join tenants t on t.plan = p.code where t.id = new.tenant_id;
  if not found then return new; end if;
  if tg_table_name = 'branches' and pl.max_branches is not null then
    select count(*) into n from branches where tenant_id = new.tenant_id and is_active and id <> new.id;
    if n >= pl.max_branches then raise exception 'Your plan allows % branch(es). Upgrade to add more.', pl.max_branches using errcode = 'ZT422', hint = 'plan_limit:branches'; end if;
  elsif tg_table_name = 'memberships' and pl.max_users is not null then
    select count(*) into n from memberships where tenant_id = new.tenant_id and is_active and user_id <> new.user_id;
    if n >= pl.max_users then raise exception 'Your plan allows % user(s). Upgrade to add more.', pl.max_users using errcode = 'ZT422', hint = 'plan_limit:users'; end if;
  end if;
  return new;
end $$;
drop trigger if exists branches_plan_limit on public.branches;
create trigger branches_plan_limit before insert or update of is_active on public.branches for each row execute function public.plan_limit_gate();
drop trigger if exists memberships_plan_limit on public.memberships;
create trigger memberships_plan_limit before insert or update of is_active on public.memberships for each row execute function public.plan_limit_gate();

revoke execute on function public._plan_usage(uuid), public._apply_plan(uuid, text, text, timestamptz), public.plan_limit_gate(),
  public.activate_subscription(uuid, text, text) from public, anon, authenticated;
grant execute on function public.subscription_status(uuid), public.request_plan_change(uuid, text, text), public.cancel_plan_request(uuid) to authenticated;
grant execute on function public.activate_subscription(uuid, text, text) to service_role;
