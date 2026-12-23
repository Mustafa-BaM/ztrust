-- Z Trust · migration 0039: packages priced by branch, new limits, credit for unused paid time.
-- Apply to a database that already has parts 1–7. Running it twice changes nothing more.

-- ===== 20261118000039_branch_pricing.sql =====
-- Packages priced by branch. No package gives unlimited branches: a package includes some, and each further branch has a price.
-- Upgrades are fair: unused paid time is credited, and a business already paying keeps everything it had.

alter table public.plans add column if not exists included_branches int not null default 1 check (included_branches >= 1);
alter table public.plans add column if not exists extra_branch_monthly_cents int check (extra_branch_monthly_cents > 0);   -- null = no extra branches
alter table public.plans add column if not exists extra_branch_annual_cents int check (extra_branch_annual_cents > 0);
alter table public.plans add column if not exists users_per_branch int check (users_per_branch > 0);                        -- null = max_users applies as it is
comment on column public.plans.max_branches is 'Most branches the package can hold, paid extras included; null = as many as are paid for';
comment on column public.plans.is_popular is 'The package we recommend. Not a claim about how many customers chose it';

alter table public.tenants add column if not exists paid_branches int check (paid_branches >= 1);
alter table public.tenants add column if not exists paid_list_cents int;             -- full price of the running period, the base of the credit on a change
alter table public.subscription_events add column if not exists branches int;
alter table public.subscription_events add column if not exists list_cents int;      -- full price of the period; amount_cents is what is left to pay after the credit

-- ---------------------------------------------------------------- prices and limits
-- An extra branch on Business costs the same as a Starter, so separate accounts save little and lose the shared books, payroll and stock.
update public.plans set included_branches = 1, max_branches = 1, max_users = 1, max_items = 30 where code = 'free';
update public.plans set monthly_cents = 1500, annual_cents = 15000, included_branches = 1, max_branches = 1, max_users = 3, max_items = 3000 where code = 'starter';
update public.plans set monthly_cents = 2900, annual_cents = 29000, included_branches = 1, max_branches = 3, extra_branch_monthly_cents = 1500, extra_branch_annual_cents = 15000,
  users_per_branch = 15, max_users = 15, max_items = 10000,
  tagline_en = 'Sales, books and payroll together', tagline_ar = 'المبيعات والمحاسبة والرواتب معاً' where code = 'business';
update public.plans set monthly_cents = 6900, annual_cents = 69000, included_branches = 3, max_branches = 20, extra_branch_monthly_cents = 1200, extra_branch_annual_cents = 12000,
  users_per_branch = 25, max_users = 75, max_items = 100000 where code = 'pro';

-- ---------------------------------------------------------------- what each package opens
-- Starter runs one shop. Business adds the books, payroll, margins, delivery and working across branches. Pro adds the link to other systems.
update public.feature_modules set min_plan = 'business' where key in ('attendance','delivery','own_delivery','qr_ordering','transfers','production');
update public.feature_modules set min_plan = 'pro'      where key = 'integrations';
update public.permission_catalog set min_plan = 'business'
 where key in ('finance.view','finance.journal','finance.post','finance.manage','finance.close','hr.manage','payroll.run','reports.costs');
-- payables.pay stays in Starter: whoever can buy from a supplier can pay that supplier

update public.plans set highlights = '[
  {"en":"1 branch, 3 users, up to 3,000 products","ar":"فرع واحد و3 مستخدمين وحتى 3,000 صنف"},
  {"en":"Everything in Free","ar":"كل ما في المجانية"},
  {"en":"Your own name only on receipts","ar":"اسم نشاطك وحده على الإيصالات"},
  {"en":"Purchasing, recipes and expiry dates","ar":"المشتريات والوصفات وتواريخ الصلاحية"},
  {"en":"Promotions, loyalty, gift cards and packages","ar":"العروض والولاء وبطاقات الهدايا والباقات"}]'::jsonb where code = 'starter';
update public.plans set highlights = '[
  {"en":"1 branch included, up to 3, with 15 users each","ar":"فرع واحد مشمول وحتى 3 فروع، و15 مستخدماً لكل فرع"},
  {"en":"Everything in Starter","ar":"كل ما في باقة البداية"},
  {"en":"Full accounting: journal, statements, tax return","ar":"محاسبة كاملة: القيود والقوائم المالية والإقرار الضريبي"},
  {"en":"Payroll and attendance","ar":"الرواتب والحضور"},
  {"en":"Cost and margin reports","ar":"تقارير التكلفة وهامش الربح"},
  {"en":"Delivery apps and your own drivers","ar":"تطبيقات التوصيل وسائقوك"},
  {"en":"Branch transfers and central kitchen","ar":"التحويل بين الفروع والمطبخ المركزي"}]'::jsonb where code = 'business';
update public.plans set highlights = '[
  {"en":"3 branches included, up to 20, with 25 users each","ar":"3 فروع مشمولة وحتى 20 فرعاً، و25 مستخدماً لكل فرع"},
  {"en":"Everything in Business","ar":"كل ما في باقة الأعمال"},
  {"en":"The lowest price for each extra branch","ar":"أقل سعر لكل فرع إضافي"},
  {"en":"Up to 100,000 products","ar":"حتى 100,000 صنف"},
  {"en":"API and webhooks for your other systems","ar":"ربط برمجي API و Webhooks مع أنظمتك الأخرى"}]'::jsonb where code = 'pro';

-- ---------------------------------------------------------------- prices and limits as functions
create or replace function public._plan_price(p_plan text, p_cycle text, p_branches int) returns int
language sql stable security definer set search_path = public as $$
  select case when p_cycle = 'annual' then annual_cents else monthly_cents end
       + greatest(p_branches - included_branches, 0) * coalesce(case when p_cycle = 'annual' then extra_branch_annual_cents else extra_branch_monthly_cents end, 0)
    from plans where code = p_plan;
$$;

-- limits of a package for a number of paid branches
create or replace function public._limits_for(p_plan text, p_branches int) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('branches', b, 'users', coalesce(users_per_branch * b, max_users), 'items', max_items)
    from (select *, case when extra_branch_monthly_cents is null then included_branches
                         else least(greatest(included_branches, coalesce(p_branches, included_branches)), coalesce(max_branches, 100000)) end as b
            from plans where code = p_plan) p;
$$;

-- limits that apply to a business right now; null = running trial, no limits
create or replace function public._plan_limits(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select _limits_for(_effective_plan(p_tenant), t.paid_branches) from tenants t where t.id = p_tenant;
$$;

create or replace function public._plan_excess(p_tenant uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when (u->>'branches')::int > (l->>'branches')::int then 'branches'
              when (u->>'users')::int > (l->>'users')::int then 'users'
              when (u->>'items')::int > (l->>'items')::int then 'items' end
    from _plan_limits(p_tenant) l, _plan_usage(p_tenant) u;
$$;

create or replace function public.plan_position(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if my_role(p_tenant) is null then raise exception 'not a member' using errcode = 'ZT403'; end if;
  return jsonb_build_object('plan', _effective_plan(p_tenant), 'usage', _plan_usage(p_tenant), 'over', _plan_excess(p_tenant), 'limits', _plan_limits(p_tenant));
end $$;

create or replace function public.plan_limit_gate() returns trigger language plpgsql security definer set search_path = public as $$
declare l jsonb; n int;
begin
  if tg_op = 'UPDATE' and not (new.is_active and not old.is_active) then return new; end if;
  if not new.is_active then return new; end if;
  l := _plan_limits(new.tenant_id);
  if l is null then return new; end if;
  if tg_table_name = 'branches' then
    select count(*) into n from branches where tenant_id = new.tenant_id and is_active and id <> new.id;
    if n >= (l->>'branches')::int then raise exception 'Your plan allows % branch(es). Upgrade to add more.', l->>'branches' using errcode = 'ZT422', hint = 'plan_limit:branches'; end if;
  elsif tg_table_name = 'memberships' then
    select count(*) into n from memberships where tenant_id = new.tenant_id and is_active and user_id <> new.user_id;
    if n >= (l->>'users')::int then raise exception 'Your plan allows % user(s). Upgrade to add more.', l->>'users' using errcode = 'ZT422', hint = 'plan_limit:users'; end if;
  end if;
  return new;
end $$;

-- the guard also protects the number of paid branches
create or replace function public.guard_tenant_update() returns trigger language plpgsql as $$
begin
  if current_setting('zt.trusted', true) = 'on' or current_user in ('postgres','service_role','supabase_admin') then return new; end if;
  if new.plan is distinct from old.plan or new.trial_ends_at is distinct from old.trial_ends_at
     or new.billing_cycle is distinct from old.billing_cycle or new.plan_renews_at is distinct from old.plan_renews_at
     or new.paid_branches is distinct from old.paid_branches or new.paid_list_cents is distinct from old.paid_list_cents
     or new.addons is distinct from old.addons or new.features is distinct from old.features
     or new.business_profile is distinct from old.business_profile or new.business_type is distinct from old.business_type
     or new.currency is distinct from old.currency or new.currency_decimals is distinct from old.currency_decimals
     or new.country_code is distinct from old.country_code then
    raise exception 'these fields cannot be changed here' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.subscription_status(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t tenants%rowtype; v_state text;
begin
  if not is_member(p_tenant) then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into t from tenants where id = p_tenant;
  v_state := case when t.plan = 'trial' and t.trial_ends_at >= now() then 'trial'
                  when t.plan = 'trial' then 'trial_ended'
                  when t.plan_renews_at is not null and t.plan_renews_at < now() then 'past_due'
                  else 'active' end;
  return jsonb_build_object(
    'plan', t.plan, 'state', v_state, 'cycle', t.billing_cycle, 'renews_at', t.plan_renews_at,
    'trial_ends_at', t.trial_ends_at,
    'trial_days_left', greatest(0, ceil(extract(epoch from (t.trial_ends_at - now())) / 86400.0))::int,
    'usage', _plan_usage(p_tenant),
    'limits', coalesce(_limits_for(t.plan, t.paid_branches), jsonb_build_object('branches', null, 'users', null)),
    'pending', (select jsonb_build_object('id', e.id, 'to_plan', e.to_plan, 'cycle', e.cycle, 'branches', e.branches, 'amount_cents', e.amount_cents,
                         'credit_cents', greatest(coalesce(e.list_cents, e.amount_cents) - e.amount_cents, 0), 'created_at', e.created_at)
                from subscription_events e where e.tenant_id = p_tenant and e.status = 'pending_payment'));
end $$;

-- ---------------------------------------------------------------- changing package
drop function if exists public._apply_plan(uuid, text, text, timestamptz);
create or replace function public._apply_plan(p_tenant uuid, p_plan text, p_cycle text, p_until timestamptz, p_branches int, p_list int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('zt.trusted', 'on', true);
  update tenants set plan = p_plan, billing_cycle = p_cycle, plan_renews_at = p_until, paid_branches = p_branches, paid_list_cents = p_list where id = p_tenant;
  perform set_config('zt.trusted', 'off', true);
end $$;

-- money value of the paid time a business has not used yet
create or replace function public._plan_credit(p_tenant uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce((
    select floor(t.paid_list_cents * extract(epoch from (t.plan_renews_at - now()))
                 / extract(epoch from (now() + (case when t.billing_cycle = 'annual' then interval '1 year' else interval '1 month' end) - now())))::int
      from tenants t where t.id = p_tenant and t.plan not in ('trial', 'free') and t.plan_renews_at > now()), 0);
$$;

-- owner: ask for another package, another number of branches, or a renewal. Free applies at once (when usage fits); paid waits for the payment.
drop function if exists public.request_plan_change(uuid, text, text);
create or replace function public.request_plan_change(p_tenant uuid, p_plan text, p_cycle text default 'monthly', p_branches int default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tenants%rowtype; pl plans%rowtype; u jsonb; l jsonb; v_branches int; v_price int; v_credit int; v_due int; v_until timestamptz; v_id uuid;
begin
  if my_role(p_tenant) is distinct from 'owner' then raise exception 'only the owner can change the plan' using errcode = 'ZT403'; end if;
  select * into t from tenants where id = p_tenant for update;
  select * into pl from plans where code = p_plan and is_public;
  if not found then raise exception 'unknown plan' using errcode = 'ZT422'; end if;
  if p_cycle not in ('monthly','annual') then raise exception 'unknown billing cycle' using errcode = 'ZT422'; end if;
  if p_branches is not null and p_branches not between 1 and 1000 then raise exception 'unknown number of branches' using errcode = 'ZT422'; end if;
  u := _plan_usage(p_tenant);
  v_branches := greatest(pl.included_branches, coalesce(p_branches, (u->>'branches')::int));
  if v_branches > coalesce(pl.max_branches, v_branches) then
    raise exception 'This plan allows % branch(es); you have %', pl.max_branches, v_branches using errcode = 'ZT422', hint = 'plan_limit:branches';
  end if;
  if t.plan = p_plan and coalesce(t.billing_cycle, 'monthly') = p_cycle and coalesce(t.paid_branches, pl.included_branches) = v_branches
     and (t.plan_renews_at is null or t.plan_renews_at > now() + interval '14 days') then
    raise exception 'you are already on this plan' using errcode = 'ZT422';
  end if;
  l := _limits_for(p_plan, v_branches);
  if (u->>'branches')::int > (l->>'branches')::int then
    raise exception 'This plan allows % branch(es); you have %', l->>'branches', u->>'branches' using errcode = 'ZT422', hint = 'plan_limit:branches';
  end if;
  if (u->>'users')::int > (l->>'users')::int then
    raise exception 'This plan allows % user(s); you have %', l->>'users', u->>'users' using errcode = 'ZT422', hint = 'plan_limit:users';
  end if;
  if (u->>'items')::int > (l->>'items')::int then
    raise exception 'This plan allows % products; you have %', l->>'items', u->>'items' using errcode = 'ZT422', hint = 'plan_limit:items';
  end if;
  update subscription_events set status = 'cancelled' where tenant_id = p_tenant and status = 'pending_payment';
  v_price := _plan_price(p_plan, p_cycle, v_branches);
  if v_price = 0 then
    perform _apply_plan(p_tenant, p_plan, null, null, null, null);
    insert into subscription_events(tenant_id, created_by, kind, from_plan, to_plan, amount_cents)
    values (p_tenant, auth.uid(), 'downgraded', t.plan, p_plan, 0);
    return jsonb_build_object('status', 'active', 'plan', p_plan);
  end if;
  v_credit := _plan_credit(p_tenant);
  if v_credit >= v_price then      -- already paid for: the credit becomes time on the new package
    v_until := now() + make_interval(secs => (v_credit::numeric / v_price * extract(epoch from (now() + (case when p_cycle = 'annual' then interval '1 year' else interval '1 month' end) - now())))::float8);
    perform _apply_plan(p_tenant, p_plan, p_cycle, v_until, v_branches, v_price);
    insert into subscription_events(tenant_id, created_by, kind, from_plan, to_plan, cycle, branches, list_cents, amount_cents)
    values (p_tenant, auth.uid(), 'activated', t.plan, p_plan, p_cycle, v_branches, v_price, 0);
    return jsonb_build_object('status', 'active', 'plan', p_plan, 'renews_at', v_until);
  end if;
  v_due := v_price - v_credit;
  if v_due >= 100 then v_due := v_due / 100 * 100; end if;      -- whole dollars, rounded in the customer's favour
  insert into subscription_events(tenant_id, created_by, kind, status, from_plan, to_plan, cycle, branches, list_cents, amount_cents)
  values (p_tenant, auth.uid(), 'request', 'pending_payment', t.plan, p_plan, p_cycle, v_branches, v_price, v_due) returning id into v_id;
  return jsonb_build_object('status', 'pending_payment', 'request_id', v_id, 'plan', p_plan, 'cycle', p_cycle, 'branches', v_branches,
    'amount_cents', v_due, 'credit_cents', v_price - v_due, 'currency', 'USD');
end $$;

create or replace function public.activate_subscription(p_request uuid, p_provider text, p_provider_ref text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e subscription_events%rowtype; v_until timestamptz;
begin
  select * into e from subscription_events where id = p_request for update;
  if not found then raise exception 'unknown request' using errcode = 'ZT422'; end if;
  if e.status = 'done' then return jsonb_build_object('status', 'already_active'); end if;      -- webhooks retry
  if e.status <> 'pending_payment' then raise exception 'request is %', e.status using errcode = 'ZT422'; end if;
  v_until := now() + case when e.cycle = 'annual' then interval '1 year' else interval '1 month' end;
  perform _apply_plan(e.tenant_id, e.to_plan, e.cycle, v_until, e.branches, coalesce(e.list_cents, e.amount_cents));
  update subscription_events set status = 'done', kind = 'activated', provider = p_provider, provider_ref = p_provider_ref where id = p_request;
  return jsonb_build_object('status', 'active', 'plan', e.to_plan, 'renews_at', v_until);
end $$;

-- ---------------------------------------------------------------- unpaid businesses per owner
-- Without this, one person could open a Free business per branch, or a new trial every week. Paid businesses are not counted.
create or replace function public.unpaid_business_gate() returns trigger language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if new.role <> 'owner' or not new.is_active then return new; end if;
  select count(*) into n from memberships m join tenants t on t.id = m.tenant_id
   where m.user_id = new.user_id and m.role = 'owner' and m.is_active and m.tenant_id <> new.tenant_id
     and (t.plan = 'trial' or coalesce(_effective_plan(t.id), 'free') = 'free');
  if n >= 2 then raise exception 'You already have two businesses on trial or on the Free package. Upgrade one of them to open another.' using errcode = 'ZT422', hint = 'plan_limit:businesses'; end if;
  return new;
end $$;
drop trigger if exists unpaid_business_gate on public.memberships;
create trigger unpaid_business_gate before insert on public.memberships for each row execute function public.unpaid_business_gate();
revoke execute on function public.unpaid_business_gate() from public, anon, authenticated;

-- ---------------------------------------------------------------- businesses already paying keep what they had until they renew
do $$
declare t record; v_to text;
begin
  perform set_config('zt.trusted', 'on', true);
  update subscription_events set status = 'cancelled' where status = 'pending_payment' and branches is null;      -- quoted at the old prices
  for t in select id, plan from tenants where plan in ('starter', 'business', 'pro') and paid_branches is null loop      -- null = bought before branches were priced, so a second run changes nothing
    v_to := case t.plan when 'starter' then 'business' else 'pro' end;                        -- the package that now holds all they had
    update tenants set plan = v_to,
      paid_list_cents = (select e.amount_cents from subscription_events e where e.tenant_id = t.id and e.kind = 'activated' and e.status = 'done' order by e.created_at desc limit 1),   -- what they really paid
      paid_branches = (select greatest(p.included_branches, (u->>'branches')::int, ceil((u->>'users')::numeric / p.users_per_branch)::int)
                         from plans p, _plan_usage(t.id) u where p.code = v_to)
     where id = t.id;
  end loop;
  perform set_config('zt.trusted', 'off', true);
end $$;

revoke execute on function public._plan_price(text, text, int), public._limits_for(text, int), public._plan_limits(uuid), public._plan_credit(uuid),
  public._apply_plan(uuid, text, text, timestamptz, int, int), public.request_plan_change(uuid, text, text, int) from public, anon, authenticated;
grant execute on function public.request_plan_change(uuid, text, text, int) to authenticated;
