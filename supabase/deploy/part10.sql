-- Z Trust · migration 0041: Free sells only, Business = 3 branches and 5 users, Pro = 5 branches and 15 users, what only Pro opens (branch comparison and targets, central kitchen, QR ordering, wholesale price lists, custom roles, API), quotes above that.
-- Apply to a database that already has parts 1–9. Running it twice changes nothing more.

-- ===== 20261118000041_packages_by_size.sql =====
-- Four clear packages: Free sells only; Starter runs one shop; Business holds 3 branches and 5 users; Pro holds 5 branches and 15 users.
-- No price per extra branch any more: whoever needs more than Pro asks for a quote.
-- Pro is worth its price: comparing branches against targets, the central kitchen, QR ordering, wholesale price lists, custom roles and the API are Pro only.

-- ---------------------------------------------------------------- sizes and texts
update public.plans set tagline_en = 'Selling only', tagline_ar = 'للبيع فقط', highlights = '[
  {"en":"1 branch, 1 user, up to 30 products","ar":"فرع واحد ومستخدم واحد وحتى 30 صنفاً"},
  {"en":"Selling, receipts and shift closing","ar":"البيع والإيصالات وإغلاق الوردية"},
  {"en":"Selling carries on without internet","ar":"البيع يستمر بدون إنترنت"},
  {"en":"Receipts carry the Z Trust name","ar":"الإيصالات تحمل اسم Z Trust"},
  {"en":"All 11 languages","ar":"جميع اللغات الإحدى عشرة"}]'::jsonb where code = 'free';
update public.plans set highlights = '[
  {"en":"1 branch, 3 users, up to 3,000 products","ar":"فرع واحد و3 مستخدمين وحتى 3,000 صنف"},
  {"en":"Everything in Free","ar":"كل ما في المجانية"},
  {"en":"Dashboard and manager reports","ar":"لوحة المتابعة وتقارير المدير"},
  {"en":"Kitchen screen, tables, appointments and job cards","ar":"شاشة المطبخ والطاولات والمواعيد وبطاقات العمل"},
  {"en":"Stock, purchasing, recipes and expiry dates","ar":"المخزون والمشتريات والوصفات وتواريخ الصلاحية"},
  {"en":"Promotions, loyalty, gift cards and packages","ar":"العروض والولاء وبطاقات الهدايا والباقات"},
  {"en":"Your own name only on receipts","ar":"اسم نشاطك وحده على الإيصالات"}]'::jsonb where code = 'starter';
update public.plans set included_branches = 3, max_branches = 3, extra_branch_monthly_cents = null, extra_branch_annual_cents = null, users_per_branch = null, max_users = 5,
  highlights = '[
  {"en":"3 branches, 5 users, up to 10,000 products","ar":"3 فروع و5 مستخدمين وحتى 10,000 صنف"},
  {"en":"Everything in Starter","ar":"كل ما في باقة البداية"},
  {"en":"Full accounting: journal, statements, tax return","ar":"محاسبة كاملة: القيود والقوائم المالية والإقرار الضريبي"},
  {"en":"Payroll and attendance","ar":"الرواتب والحضور"},
  {"en":"Cost and margin reports","ar":"تقارير التكلفة وهامش الربح"},
  {"en":"Delivery apps and your own drivers","ar":"تطبيقات التوصيل وسائقوك"},
  {"en":"Stock transfers between branches","ar":"تحويل المخزون بين الفروع"}]'::jsonb where code = 'business';
update public.plans set included_branches = 5, max_branches = 5, extra_branch_monthly_cents = null, extra_branch_annual_cents = null, users_per_branch = null, max_users = 15,
  highlights = '[
  {"en":"5 branches, 15 users, up to 100,000 products","ar":"5 فروع و15 مستخدماً وحتى 100,000 صنف"},
  {"en":"Everything in Business","ar":"كل ما في باقة الأعمال"},
  {"en":"Branches side by side: sales, profit and targets","ar":"مقارنة الفروع جنباً إلى جنب: المبيعات والربح والهدف"},
  {"en":"Central kitchen and production","ar":"المطبخ المركزي والإنتاج"},
  {"en":"QR ordering at the table","ar":"الطلب من الطاولة عبر رمز QR"},
  {"en":"Price lists for wholesale customers","ar":"قوائم أسعار لعملاء الجملة"},
  {"en":"Custom roles with their own permissions","ar":"أدوار مخصصة بصلاحياتها"},
  {"en":"API and webhooks for your other systems","ar":"ربط برمجي API و Webhooks مع أنظمتك الأخرى"}]'::jsonb where code = 'pro';

-- ---------------------------------------------------------------- what Starter opens now
-- Free keeps what a sale needs: the till, shifts, invoices, refunds, customers, products with variants, add-ons and weighed items.
-- Selling on account stays too: a sale made offline would otherwise be refused when it syncs.
update public.feature_modules set min_plan = 'starter' where key in ('kitchen','tables','appointments','job_cards','customer_display');
update public.permission_catalog set min_plan = 'starter'
 where key in ('reports.all','reports.exceptions','kds.view','kds.bump','inventory.view','inventory.adjust','inventory.receive','expenses.create');

-- ---------------------------------------------------------------- what only Pro opens
update public.feature_modules set min_plan = 'pro' where key in ('production','qr_ordering','integrations');
insert into public.permission_catalog (key, module, name_en, name_ar, limit_kind, sort, min_plan) values
  ('reports.branches','reports','Compare branches and their targets','مقارنة الفروع وأهدافها',null,63,'pro'),
  -- module 'package': not given to a role, they only say from which package something starts
  ('pricing.lists','package','Price lists for wholesale customers','قوائم أسعار لعملاء الجملة',null,90,'pro'),
  ('roles.custom','package','Custom roles with their own permissions','أدوار مخصصة بصلاحياتها',null,91,'pro')
on conflict (key) do update set module = excluded.module, name_en = excluded.name_en, name_ar = excluded.name_ar, sort = excluded.sort, min_plan = excluded.min_plan;
update public.role_templates set perms = perms || '{"reports.branches":null}' where key = 'accountant' and not perms ? 'reports.branches';
insert into public.role_permissions (tenant_id, role, permission) select tenant_id, key, 'reports.branches' from public.roles where key = 'accountant' and is_system
on conflict do nothing;

-- Adding something of a higher package is refused; what was added before stays, works and can be edited or removed.
-- arguments: the permission whose package counts, and what to call it in the message
create or replace function public.plan_gate() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(_plan_rank(new.tenant_id), 0) < (select p.sort from permission_catalog c join plans p on p.code = c.min_plan where c.key = tg_argv[0]) then
    raise exception 'The % module is not part of your current package', tg_argv[1] using errcode = 'ZT422', hint = 'plan_locked:' || tg_argv[1]; end if;
  return null;
end $$;
revoke execute on function public.plan_gate() from public, anon, authenticated;
-- tasks have no module of their own; those already written stay readable
drop trigger if exists plan_gate on public.tasks;
create trigger plan_gate after insert on public.tasks for each row execute function public.plan_gate('reports.all', 'tasks');
drop trigger if exists plan_gate on public.roles;
create trigger plan_gate after insert on public.roles for each row when (not new.is_system) execute function public.plan_gate('roles.custom', 'custom_roles');
drop trigger if exists plan_gate on public.price_lists;
create trigger plan_gate after insert on public.price_lists for each row execute function public.plan_gate('pricing.lists', 'price_lists');

-- a sales target per branch and month, in minor units
alter table public.branches add column if not exists monthly_target bigint check (monthly_target > 0);
drop trigger if exists plan_gate on public.branches;
create trigger plan_gate after insert on public.branches for each row when (new.monthly_target is not null) execute function public.plan_gate('reports.branches', 'branch_compare');
drop trigger if exists plan_gate_target on public.branches;
create trigger plan_gate_target after update on public.branches for each row
  when (new.monthly_target is not null and new.monthly_target is distinct from old.monthly_target) execute function public.plan_gate('reports.branches', 'branch_compare');

-- one row per branch and day. Same rules as v_daily_sales: gift cards and packages sold are not sales; cost only for those who may see it
drop view if exists public.v_rep_branches;
create view public.v_rep_branches with (security_invoker = true) as
select s.tenant_id, s.branch_id, (s.created_at at time zone b.timezone)::date as day, b.name as branch, b.name_ar as branch_ar,
       count(*) filter (where s.doc_type = 'invoice') as invoices,
       coalesce(sum(s.total - x.voucher) filter (where s.doc_type = 'invoice'), 0)::bigint     as gross_sales,
       coalesce(sum(s.total - x.voucher) filter (where s.doc_type = 'credit_note'), 0)::bigint as refunds,
       coalesce(sum(s.discount_total) filter (where s.doc_type = 'invoice'), 0)::bigint        as discounts,
       sum(x.sg * (s.total - x.voucher))::bigint as net_sales,
       sum(x.sg * x.net)::bigint                 as net_ex_tax,
       case when public.has_perm(s.tenant_id, 'reports.costs') then round(sum(x.sg * x.cost))::bigint end as cost
  from public.branches b
  join public.sales s on s.branch_id = b.id
  cross join lateral (
    select case when s.doc_type = 'invoice' then 1 else -1 end as sg,
           coalesce(sum(l.line_total) filter (where v.is), 0)            as voucher,
           coalesce(sum(l.net_amount) filter (where not v.is), 0)        as net,
           coalesce(sum(l.qty * l.unit_cost) filter (where not v.is), 0) as cost
      from public.sale_lines l left join public.items i on i.id = l.item_id
      cross join lateral (select coalesce(i.item_type, 'standard') in ('gift_card', 'package') as is) v
     where l.sale_id = s.id) x
 where public.has_perm(b.tenant_id, 'reports.branches')
 group by 1, 2, 3, 4, 5;
grant select on public.v_rep_branches to authenticated;

-- ---------------------------------------------------------------- businesses and requests already there
do $$ begin
  perform set_config('zt.trusted', 'on', true);
  update public.tenants t set paid_branches = greatest(coalesce(t.paid_branches, 1), p.included_branches) from public.plans p where p.code = t.plan and t.plan in ('business', 'pro') and t.paid_branches is distinct from p.included_branches;
  perform set_config('zt.trusted', 'off', true);
end $$;
-- quoted with a price per branch that no longer exists
update public.subscription_events e set status = 'cancelled' from public.plans p
 where e.status = 'pending_payment' and p.code = e.to_plan
   and coalesce(e.list_cents, e.amount_cents) <> case when e.cycle = 'annual' then p.annual_cents else p.monthly_cents end;

-- ---------------------------------------------------------------- larger than Pro: a quote
create table if not exists public.quote_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  status text not null default 'new' check (status in ('new','contacted','won','lost')),
  name text not null, business text not null, phone text, email text, country text,
  branches int not null, users int not null, note text, lang text,
  tenant_id uuid references public.tenants(id) on delete set null,
  user_id uuid
);
comment on table public.quote_requests is 'Requests for a price above Pro, from the website and the app. Read here by the Z Trust team: nobody can read it through the API';
create index if not exists quote_requests_created on public.quote_requests (created_at desc);
alter table public.quote_requests enable row level security;      -- no policy on purpose
revoke all on public.quote_requests from public, anon, authenticated;

create or replace function public.request_quote(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_name text := left(trim(coalesce(p->>'name','')), 120); v_bus text := left(trim(coalesce(p->>'business','')), 160);
  v_phone text := nullif(left(regexp_replace(coalesce(p->>'phone',''), '[^0-9+]', '', 'g'), 20), ''); v_email text := nullif(lower(left(trim(coalesce(p->>'email','')), 200)), '');
  v_branches int; v_users int; v_tenant uuid;
begin
  if coalesce(p->>'website','') <> '' then return jsonb_build_object('status', 'received'); end if;      -- a field people do not see: only a robot fills it
  if v_name = '' or v_bus = '' or (v_phone is null and v_email is null) then
    raise exception 'Enter your name, your business, and a phone number or an e-mail.' using errcode = 'ZT422'; end if;
  if v_phone is not null and length(v_phone) < 7 then raise exception 'Check the phone number.' using errcode = 'ZT422'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Check the e-mail address.' using errcode = 'ZT422'; end if;
  if coalesce(p->>'branches','') !~ '^\d{1,4}$' or coalesce(p->>'users','') !~ '^\d{1,5}$' or (p->>'branches')::int < 1 or (p->>'users')::int < 1 then
    raise exception 'Enter the number of branches and users.' using errcode = 'ZT422'; end if;
  v_branches := (p->>'branches')::int; v_users := (p->>'users')::int;
  perform pg_advisory_xact_lock(hashtext('request_quote'));
  if (select count(*) from quote_requests where created_at > now() - interval '1 day' and (phone = v_phone or email = v_email)) >= 3
     or (select count(*) from quote_requests where created_at > now() - interval '1 day') >= 200 then
    raise exception 'Too many requests today. Please try again tomorrow.' using errcode = 'ZT422'; end if;
  select tenant_id into v_tenant from memberships where user_id = auth.uid() and is_active and tenant_id::text = p->>'tenant_id';
  insert into quote_requests (name, business, phone, email, country, branches, users, note, lang, tenant_id, user_id)
  values (v_name, v_bus, v_phone, v_email, nullif(left(trim(coalesce(p->>'country','')), 80), ''), v_branches, v_users,
          nullif(left(trim(coalesce(p->>'note','')), 1000), ''), left(p->>'lang', 5), v_tenant, auth.uid());
  return jsonb_build_object('status', 'received');
end $$;
revoke execute on function public.request_quote(jsonb) from public;
grant execute on function public.request_quote(jsonb) to anon, authenticated;
