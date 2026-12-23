-- Packages that mean something: each module and permission starts at a package, the Free package is small,
-- and the limits hold after the trial ends, after a move to Free and after a paid period lapses.
-- Nothing is ever deleted: a business over its limits keeps all its data and has to upgrade or trim to carry on.

alter table public.feature_modules    add column if not exists min_plan text not null default 'free' references public.plans(code);
alter table public.permission_catalog add column if not exists min_plan text not null default 'free' references public.plans(code);

update public.feature_modules set min_plan = 'starter'
 where key in ('recipes','purchasing','batches','serials','promotions','loyalty','commissions','memberships','preorders','quotations','gift_cards','reservations','attendance');
update public.feature_modules set min_plan = 'business'
 where key in ('delivery','own_delivery','transfers','production','qr_ordering','integrations');
update public.permission_catalog set min_plan = 'starter'
 where key in ('finance.view','finance.journal','finance.post','finance.manage','finance.close','payables.pay','hr.manage','payroll.run','reports.costs');

alter table public.plans add column if not exists max_items int;                 -- null = unlimited
update public.plans set max_items = 30, max_users = 1 where code = 'free';
update public.plans set max_items = 2000 where code = 'starter';

-- the package that applies right now; null = running trial, no limits
create or replace function public._effective_plan(p_tenant uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when t.plan = 'trial' and t.trial_ends_at > now() then null
              when t.plan = 'trial' then 'free'
              when t.plan <> 'free' and t.plan_renews_at is not null and t.plan_renews_at < now() - interval '7 days' then 'free'   -- a week of grace
              else t.plan end
    from tenants t where t.id = p_tenant;
$$;

create or replace function public._plan_rank(p_tenant uuid) returns int
language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from tenants where id = p_tenant) then
           coalesce((select sort from plans where code = _effective_plan(p_tenant)), 99) end;
$$;

create or replace function public.has_feature(p_tenant uuid, p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (features->>p_key)::boolean from tenants where id = p_tenant), false)
     and coalesce(_plan_rank(p_tenant), 0) >= coalesce((select p.sort from feature_modules m join plans p on p.code = m.min_plan where m.key = p_key), 0);
$$;

create or replace function public._require_feature(p_tenant uuid, p_key text) returns void
language plpgsql stable set search_path = public as $$
begin
  if not coalesce((select (features->>p_key)::boolean from tenants where id = p_tenant), false) then
    raise exception 'The % module is switched off for this business', p_key using errcode = 'ZT422', hint = 'feature_off:' || p_key;
  end if;
  if not has_feature(p_tenant, p_key) then
    raise exception 'The % module is not part of your current package', p_key using errcode = 'ZT422', hint = 'plan_locked:' || p_key;
  end if;
end $$;

create or replace function public.role_has(p_tenant uuid, p_role text, p_perm text) returns boolean
language sql stable security definer set search_path = public as $$
  select (p_role = 'owner' or exists (select 1 from role_permissions rp
            where rp.tenant_id = p_tenant and rp.role = p_role and rp.permission = p_perm))
     and coalesce(_plan_rank(p_tenant), 0) >= coalesce((select p.sort from permission_catalog c join plans p on p.code = c.min_plan where c.key = p_perm), 0);
$$;

create or replace function public._plan_usage(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'branches', (select count(*) from branches where tenant_id = p_tenant and is_active),
    'users', (select count(*) from memberships where tenant_id = p_tenant and is_active),
    'items', (select count(*) from items where tenant_id = p_tenant and is_active));
$$;

-- which limit the business is over: 'branches', 'users', 'items' or null
create or replace function public._plan_excess(p_tenant uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when p.max_branches is not null and (u->>'branches')::int > p.max_branches then 'branches'
              when p.max_users is not null and (u->>'users')::int > p.max_users then 'users'
              when p.max_items is not null and (u->>'items')::int > p.max_items then 'items' end
    from plans p, _plan_usage(p_tenant) u where p.code = _effective_plan(p_tenant);
$$;
revoke execute on function public._effective_plan(uuid), public._plan_rank(uuid), public._plan_usage(uuid), public._plan_excess(uuid) from public, anon, authenticated;

-- every member: what applies now, and what is over
create or replace function public.plan_position(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_code text;
begin
  if my_role(p_tenant) is null then raise exception 'not a member' using errcode = 'ZT403'; end if;
  v_code := _effective_plan(p_tenant);
  return jsonb_build_object('plan', v_code, 'usage', _plan_usage(p_tenant), 'over', _plan_excess(p_tenant),
    'limits', (select jsonb_build_object('branches', max_branches, 'users', max_users, 'items', max_items) from plans where code = v_code));
end $$;
revoke execute on function public.plan_position(uuid) from public, anon;
grant execute on function public.plan_position(uuid) to authenticated;

-- adding branches and users: an ended trial is held to Free as well
create or replace function public.plan_limit_gate() returns trigger language plpgsql security definer set search_path = public as $$
declare pl plans%rowtype; n int;
begin
  if tg_op = 'UPDATE' and not (new.is_active and not old.is_active) then return new; end if;
  if not new.is_active then return new; end if;
  select p.* into pl from plans p where p.code = _effective_plan(new.tenant_id);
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

create or replace function public.item_limit_gate() returns trigger language plpgsql security definer set search_path = public as $$
declare v_max int; n int;
begin
  if tg_op = 'UPDATE' and not (new.is_active and not old.is_active) then return new; end if;
  if not new.is_active then return new; end if;
  select p.max_items into v_max from plans p where p.code = _effective_plan(new.tenant_id);
  if v_max is null then return new; end if;
  select count(*) into n from items where tenant_id = new.tenant_id and is_active and id <> new.id;
  if n >= v_max then
    raise exception 'Your package allows % products. Upgrade to add more.', v_max using errcode = 'ZT422', hint = 'plan_limit:items';
  end if;
  return new;
end $$;
drop trigger if exists items_plan_limit on public.items;
create trigger items_plan_limit before insert or update of is_active on public.items for each row execute function public.item_limit_gate();
revoke execute on function public.item_limit_gate() from public, anon, authenticated;

-- selling stops while the business is over its package; the data stays
create or replace function public.sale_plan_gate() returns trigger language plpgsql security definer set search_path = public as $$
declare v_over text;
begin
  v_over := _plan_excess(new.tenant_id);
  if v_over is not null then
    raise exception 'This business is over the limits of its package (%). Upgrade, or reduce them, to carry on selling.', v_over
      using errcode = 'ZT422', hint = 'plan_over:' || v_over;
  end if;
  return new;
end $$;
drop trigger if exists sales_plan_gate on public.sales;
create trigger sales_plan_gate before insert on public.sales for each row execute function public.sale_plan_gate();
revoke execute on function public.sale_plan_gate() from public, anon, authenticated;

-- moving to a smaller package: the catalogue has to fit as well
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
  if pl.max_items is not null and (u->>'items')::int > pl.max_items then
    raise exception 'This plan allows % products; you have %', pl.max_items, u->>'items' using errcode = 'ZT422', hint = 'plan_limit:items';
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

-- package descriptions that say what is actually inside
update public.plans set highlights = '[
  {"en":"1 branch, 1 user, up to 30 products","ar":"فرع واحد ومستخدم واحد وحتى 30 صنفاً"},
  {"en":"Selling, stock, customers and daily reports","ar":"البيع والمخزون والعملاء والتقارير اليومية"},
  {"en":"Tables, kitchen screen, appointments and job cards","ar":"الطاولات وشاشة المطبخ والمواعيد وبطاقات العمل"},
  {"en":"Receipts carry the Z Trust name","ar":"الإيصالات تحمل اسم Z Trust"},
  {"en":"All 11 languages","ar":"جميع اللغات الإحدى عشرة"}]'::jsonb where code = 'free';
update public.plans set highlights = '[
  {"en":"1 branch, 5 users, up to 2,000 products","ar":"فرع واحد و5 مستخدمين وحتى 2,000 صنف"},
  {"en":"Everything in Free","ar":"كل ما في المجانية"},
  {"en":"Full accounting: journal, statements, tax return","ar":"محاسبة كاملة: القيود والقوائم المالية والإقرار الضريبي"},
  {"en":"Payroll and attendance","ar":"الرواتب والحضور"},
  {"en":"Purchasing, recipes and cost reports","ar":"المشتريات والوصفات وتقارير التكلفة"},
  {"en":"Promotions, loyalty, gift cards and packages","ar":"العروض والولاء وبطاقات الهدايا والباقات"}]'::jsonb where code = 'starter';
update public.plans set highlights = '[
  {"en":"3 branches, 15 users, unlimited products","ar":"3 فروع و15 مستخدماً وأصناف بلا حد"},
  {"en":"Everything in Starter","ar":"كل ما في باقة البداية"},
  {"en":"Delivery apps and your own drivers","ar":"تطبيقات التوصيل وسائقوك"},
  {"en":"Branch transfers and central kitchen","ar":"التحويل بين الفروع والمطبخ المركزي"},
  {"en":"QR ordering, API and webhooks","ar":"الطلب عبر QR والربط البرمجي API"}]'::jsonb where code = 'business';
update public.plans set highlights = '[
  {"en":"Unlimited branches and users","ar":"فروع ومستخدمون بلا حدود"},
  {"en":"Everything in Business","ar":"كل ما في باقة الأعمال"},
  {"en":"Built for chains and franchises","ar":"مصممة للسلاسل والامتيازات"}]'::jsonb where code = 'pro';
