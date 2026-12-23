-- Z Trust · migrations 0033–0037 in one file: countries and currencies, tasks and priorities, package limits, report views, expense accounts.
-- Apply once to a database that already has parts 1–5.

-- ===== 20261118000033_global_countries.sql =====
-- Any country: currencies with their own decimals, the local name and default rate of the sales tax, and an owner who can change both.
-- The rates are starting points for the sign-up form; every business confirms its own in Settings.

create table if not exists public.currencies (
  code char(3) primary key,
  decimals smallint not null default 2,          -- decimals used at the till
  sample_rate numeric not null default 1         -- rough units per US dollar, only to price the sample menu
);
alter table public.currencies enable row level security;
drop policy if exists currencies_read on public.currencies;
create policy currencies_read on public.currencies for select to authenticated, anon using (true);
grant select on public.currencies to authenticated, anon;
insert into public.currencies(code, decimals, sample_rate) values
  ('KWD',3,0.307),
  ('BHD',3,0.376),
  ('OMR',3,0.385),
  ('JOD',3,0.709),
  ('TND',3,3.1),
  ('LYD',3,4.9),
  ('SAR',2,3.75),
  ('AED',2,3.67),
  ('QAR',2,3.64),
  ('EGP',2,49),
  ('USD',2,1),
  ('EUR',2,0.92),
  ('GBP',2,0.79),
  ('LBP',0,89500),
  ('IQD',0,1310),
  ('YER',0,250),
  ('MAD',2,10),
  ('DZD',2,134),
  ('SDG',2,600),
  ('ILS',2,3.7),
  ('MRU',2,40),
  ('TRY',2,34),
  ('PKR',0,278),
  ('INR',2,84),
  ('BDT',2,120),
  ('LKR',2,300),
  ('NPR',2,134),
  ('MVR',2,15.4),
  ('IDR',0,15700),
  ('MYR',2,4.4),
  ('SGD',2,1.34),
  ('PHP',2,57),
  ('THB',2,35),
  ('VND',0,25000),
  ('CNY',2,7.2),
  ('HKD',2,7.8),
  ('TWD',0,32),
  ('JPY',0,150),
  ('KRW',0,1350),
  ('AUD',2,1.5),
  ('NZD',2,1.65),
  ('CAD',2,1.37),
  ('MXN',2,18),
  ('BRL',2,5.5),
  ('ARS',2,1000),
  ('CLP',0,950),
  ('COP',0,4100),
  ('PEN',2,3.75),
  ('CHF',2,0.88),
  ('SEK',2,10.5),
  ('NOK',2,10.8),
  ('DKK',2,6.9),
  ('PLN',2,4),
  ('CZK',2,23),
  ('HUF',0,365),
  ('RON',2,4.6),
  ('RUB',2,92),
  ('UAH',2,41),
  ('KZT',2,480),
  ('UZS',0,12700),
  ('AZN',2,1.7),
  ('ZAR',2,18),
  ('NGN',2,1550),
  ('KES',2,129),
  ('GHS',2,15),
  ('ETB',2,115),
  ('TZS',0,2650),
  ('UGX',0,3700),
  ('XOF',0,605),
  ('XAF',0,605)
on conflict (code) do update set decimals = excluded.decimals, sample_rate = excluded.sample_rate;

alter table public.countries add column if not exists tax_name text not null default 'VAT';
update public.countries set tax_name = 'Sales tax' where code in ('US','JO');
update public.countries set tax_name = 'Tax' where code = 'XX';

insert into public.countries(code, name_en, name_ar, currency, currency_decimals, vat_rate, prices_include_tax, tax_name, default_language, timezone) values
  ('LB','Lebanon','لبنان','LBP',0,11,true,'VAT','ar','Asia/Beirut'),
  ('IQ','Iraq','العراق','IQD',0,0,true,'Sales tax','ar','Asia/Baghdad'),
  ('YE','Yemen','اليمن','YER',0,5,true,'Sales tax','ar','Asia/Aden'),
  ('MA','Morocco','المغرب','MAD',2,20,true,'TVA','ar','Africa/Casablanca'),
  ('DZ','Algeria','الجزائر','DZD',2,19,true,'TVA','ar','Africa/Algiers'),
  ('TN','Tunisia','تونس','TND',3,19,true,'TVA','ar','Africa/Tunis'),
  ('LY','Libya','ليبيا','LYD',3,0,true,'Tax','ar','Africa/Tripoli'),
  ('SD','Sudan','السودان','SDG',2,17,true,'VAT','ar','Africa/Khartoum'),
  ('PS','Palestine','فلسطين','ILS',2,16,true,'VAT','ar','Asia/Hebron'),
  ('MR','Mauritania','موريتانيا','MRU',2,16,true,'TVA','ar','Africa/Nouakchott'),
  ('TR','Türkiye','تركيا','TRY',2,20,true,'KDV','tr','Europe/Istanbul'),
  ('PK','Pakistan','باكستان','PKR',0,18,true,'Sales tax','ur','Asia/Karachi'),
  ('IN','India','الهند','INR',2,18,true,'GST','en','Asia/Kolkata'),
  ('BD','Bangladesh','بنغلاديش','BDT',2,15,true,'VAT','en','Asia/Dhaka'),
  ('LK','Sri Lanka','سريلانكا','LKR',2,18,true,'VAT','en','Asia/Colombo'),
  ('NP','Nepal','نيبال','NPR',2,13,true,'VAT','en','Asia/Kathmandu'),
  ('MV','Maldives','المالديف','MVR',2,8,true,'GST','en','Indian/Maldives'),
  ('ID','Indonesia','إندونيسيا','IDR',0,11,true,'PPN','id','Asia/Jakarta'),
  ('MY','Malaysia','ماليزيا','MYR',2,8,true,'SST','en','Asia/Kuala_Lumpur'),
  ('SG','Singapore','سنغافورة','SGD',2,9,true,'GST','en','Asia/Singapore'),
  ('PH','Philippines','الفلبين','PHP',2,12,true,'VAT','en','Asia/Manila'),
  ('TH','Thailand','تايلاند','THB',2,7,true,'VAT','en','Asia/Bangkok'),
  ('VN','Vietnam','فيتنام','VND',0,10,true,'VAT','en','Asia/Ho_Chi_Minh'),
  ('CN','China','الصين','CNY',2,13,true,'VAT','zh','Asia/Shanghai'),
  ('HK','Hong Kong','هونغ كونغ','HKD',2,0,true,'Tax','zh','Asia/Hong_Kong'),
  ('TW','Taiwan','تايوان','TWD',0,5,true,'VAT','zh','Asia/Taipei'),
  ('JP','Japan','اليابان','JPY',0,10,true,'Consumption tax','en','Asia/Tokyo'),
  ('KR','South Korea','كوريا الجنوبية','KRW',0,10,true,'VAT','en','Asia/Seoul'),
  ('AU','Australia','أستراليا','AUD',2,10,true,'GST','en','Australia/Sydney'),
  ('NZ','New Zealand','نيوزيلندا','NZD',2,15,true,'GST','en','Pacific/Auckland'),
  ('CA','Canada','كندا','CAD',2,5,false,'GST','en','America/Toronto'),
  ('MX','Mexico','المكسيك','MXN',2,16,true,'IVA','es','America/Mexico_City'),
  ('BR','Brazil','البرازيل','BRL',2,0,true,'Tax','pt','America/Sao_Paulo'),
  ('AR','Argentina','الأرجنتين','ARS',2,21,true,'IVA','es','America/Argentina/Buenos_Aires'),
  ('CL','Chile','تشيلي','CLP',0,19,true,'IVA','es','America/Santiago'),
  ('CO','Colombia','كولومبيا','COP',0,19,true,'IVA','es','America/Bogota'),
  ('PE','Peru','بيرو','PEN',2,18,true,'IGV','es','America/Lima'),
  ('EC','Ecuador','الإكوادور','USD',2,15,true,'IVA','es','America/Guayaquil'),
  ('ES','Spain','إسبانيا','EUR',2,21,true,'IVA','es','Europe/Madrid'),
  ('PT','Portugal','البرتغال','EUR',2,23,true,'IVA','pt','Europe/Lisbon'),
  ('FR','France','فرنسا','EUR',2,20,true,'TVA','fr','Europe/Paris'),
  ('DE','Germany','ألمانيا','EUR',2,19,true,'MwSt','de','Europe/Berlin'),
  ('AT','Austria','النمسا','EUR',2,20,true,'USt','de','Europe/Vienna'),
  ('CH','Switzerland','سويسرا','CHF',2,8.1,true,'MWST','de','Europe/Zurich'),
  ('IT','Italy','إيطاليا','EUR',2,22,true,'IVA','en','Europe/Rome'),
  ('NL','Netherlands','هولندا','EUR',2,21,true,'BTW','en','Europe/Amsterdam'),
  ('BE','Belgium','بلجيكا','EUR',2,21,true,'BTW','fr','Europe/Brussels'),
  ('IE','Ireland','أيرلندا','EUR',2,23,true,'VAT','en','Europe/Dublin'),
  ('SE','Sweden','السويد','SEK',2,25,true,'Moms','en','Europe/Stockholm'),
  ('NO','Norway','النرويج','NOK',2,25,true,'MVA','en','Europe/Oslo'),
  ('DK','Denmark','الدنمارك','DKK',2,25,true,'Moms','en','Europe/Copenhagen'),
  ('FI','Finland','فنلندا','EUR',2,25.5,true,'ALV','en','Europe/Helsinki'),
  ('PL','Poland','بولندا','PLN',2,23,true,'VAT','en','Europe/Warsaw'),
  ('CZ','Czechia','التشيك','CZK',2,21,true,'DPH','en','Europe/Prague'),
  ('HU','Hungary','المجر','HUF',0,27,true,'ÁFA','en','Europe/Budapest'),
  ('RO','Romania','رومانيا','RON',2,21,true,'TVA','en','Europe/Bucharest'),
  ('GR','Greece','اليونان','EUR',2,24,true,'VAT','en','Europe/Athens'),
  ('RU','Russia','روسيا','RUB',2,22,true,'НДС','ru','Europe/Moscow'),
  ('UA','Ukraine','أوكرانيا','UAH',2,20,true,'ПДВ','en','Europe/Kyiv'),
  ('KZ','Kazakhstan','كازاخستان','KZT',2,16,true,'НДС','ru','Asia/Almaty'),
  ('UZ','Uzbekistan','أوزبكستان','UZS',0,12,true,'НДС','ru','Asia/Tashkent'),
  ('AZ','Azerbaijan','أذربيجان','AZN',2,18,true,'VAT','en','Asia/Baku'),
  ('ZA','South Africa','جنوب أفريقيا','ZAR',2,15,true,'VAT','en','Africa/Johannesburg'),
  ('NG','Nigeria','نيجيريا','NGN',2,7.5,true,'VAT','en','Africa/Lagos'),
  ('KE','Kenya','كينيا','KES',2,16,true,'VAT','en','Africa/Nairobi'),
  ('GH','Ghana','غانا','GHS',2,15,true,'VAT','en','Africa/Accra'),
  ('ET','Ethiopia','إثيوبيا','ETB',2,15,true,'VAT','en','Africa/Addis_Ababa'),
  ('TZ','Tanzania','تنزانيا','TZS',0,18,true,'VAT','en','Africa/Dar_es_Salaam'),
  ('UG','Uganda','أوغندا','UGX',0,18,true,'VAT','en','Africa/Kampala'),
  ('SN','Senegal','السنغال','XOF',0,18,true,'TVA','fr','Africa/Dakar'),
  ('CI','Côte d''Ivoire','ساحل العاج','XOF',0,18,true,'TVA','fr','Africa/Abidjan'),
  ('CM','Cameroon','الكاميرون','XAF',0,19.25,true,'TVA','fr','Africa/Douala')
on conflict (code) do nothing;

alter table public.tenants drop constraint if exists tenants_vat_rate_range;
alter table public.tenants add constraint tenants_vat_rate_range check (vat_rate >= 0 and vat_rate <= 100);

-- the sample menu is priced from the currency table instead of a fixed list
create or replace function public._demo_amount(p_usd numeric, p_currency text, p_decimals int) returns bigint
language sql stable set search_path = public as $$
  with r as (select p_usd * coalesce((select sample_rate from currencies where code = p_currency), 1) as v),
       s as (select v, case when v < 2 then 0.05 when v < 20 then 0.25 when v < 200 then 1
                            else 5 * power(10, floor(log(v / 200)))::numeric end as step from r)
  select (greatest(round(v / step), 1) * step * power(10, p_decimals))::bigint from s;
$$;
revoke execute on function public._demo_amount(numeric, text, int) from public, anon, authenticated;

-- sign-up: the owner may pick another currency, tax rate, tax name and whether prices include tax
create or replace function public.create_tenant(p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  c countries%rowtype;
  v_tenant uuid;
  v_profile text;
  v_fam text;
  v_features jsonb;
  v_cur text;
  v_dec smallint;
  v_rate numeric;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select * into c from countries where code = upper(coalesce(p->>'country_code',''));
  if not found then raise exception 'unknown country %', p->>'country_code'; end if;
  v_cur := upper(coalesce(nullif(p->>'currency',''), c.currency));
  select decimals into v_dec from currencies where code = v_cur;
  if v_dec is null then raise exception 'unknown currency %', v_cur using errcode = 'ZT422'; end if;
  v_rate := coalesce(nullif(p->>'vat_rate','')::numeric, c.vat_rate);
  if v_rate < 0 or v_rate > 100 then raise exception 'the tax rate must be between 0 and 100' using errcode = 'ZT422'; end if;
  v_profile := coalesce(nullif(p->>'business_profile',''),
                 case coalesce(nullif(p->>'business_type',''),'retail') when 'food' then 'restaurant' when 'mixed' then 'restaurant'
                                                                        when 'services' then 'salon' else 'grocery' end);
  select family into v_fam from business_profiles where key = v_profile;
  if v_fam is null then raise exception 'unknown business type %', v_profile using errcode = 'ZT422'; end if;
  -- callers that send only business_type (older apps) keep the five modules that existed before business types
  v_features := _profile_features(v_profile) || case when nullif(p->>'business_profile','') is null
                     then '{"kitchen":true,"recipes":true,"delivery":true,"credit":true,"purchasing":true}'::jsonb else '{}'::jsonb end;

  insert into tenants(name, name_ar, country_code, currency, currency_decimals, default_language, business_type, business_profile, features,
                      tax_number, vat_rate, prices_include_tax, brand_color, settings)
  values (p->>'name', p->>'name_ar', c.code, v_cur, v_dec,
          coalesce(nullif(p->>'language',''), c.default_language),
          case when p->>'business_type' = 'mixed' then 'mixed' when v_fam = 'food' then 'food' when v_fam = 'services' then 'services' else 'retail' end::business_type,
          v_profile, v_features,
          nullif(p->>'tax_number',''), v_rate,
          coalesce((p->>'prices_include_tax')::boolean, c.prices_include_tax),
          coalesce(nullif(p->>'brand_color',''), '#2346D8'),
          jsonb_build_object('tax_label', coalesce(nullif(trim(p->>'tax_label'),''), c.tax_name)))
  returning id into v_tenant;

  insert into branches(tenant_id, code, name, name_ar, address, timezone)
  values (v_tenant, 'B01', coalesce(nullif(p->>'branch_name',''), 'Main branch'), p->>'branch_name_ar',
          p->>'branch_address', c.timezone);

  perform _seed_roles(v_tenant);

  insert into memberships(tenant_id, user_id, role, display_name, pin_hash)
  values (v_tenant, v_uid, 'owner', coalesce(nullif(p->>'display_name',''), 'Owner'),
          case when length(coalesce(p->>'pin','')) >= 4 then crypt(p->>'pin', gen_salt('bf')) end);

  insert into accounts(tenant_id, code, name_en, name_ar, type, system_key)
  select v_tenant, code, name_en, name_ar, type, system_key from coa_template;

  if (v_features->>'kitchen')::boolean then
    insert into kitchen_stations(tenant_id, branch_id, name, name_ar, is_default)
    select v_tenant, id, 'Kitchen', 'المطبخ', true from branches where tenant_id = v_tenant;
  end if;
  return v_tenant;
end $$;

-- ===== 20261118000034_tasks_priority.sql =====
-- Scheduling with priorities: appointments, job cards and a simple task list for the team. Expenses can be voided.

alter table public.appointments add column if not exists priority text not null default 'normal' check (priority in ('low','normal','high','urgent'));
alter table public.work_orders  add column if not exists priority text not null default 'normal' check (priority in ('low','normal','high','urgent'));

-- p = { id?, branch_id, staff_id, starts_at, service_ids:[...], customer_id? | customer:{name, phone}, note?, priority? }
create or replace function public.save_appointment(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_branch uuid := (p->>'branch_id')::uuid; v_tenant uuid; v_id uuid := nullif(p->>'id','')::uuid; v_cust uuid := nullif(p->>'customer_id','')::uuid;
  v_start timestamptz := (p->>'starts_at')::timestamptz; v_min int; v_pri text := coalesce(nullif(p->>'priority',''), 'normal');
  -- only book_online may create 'online' bookings (it sets this flag); everyone else books as staff
  v_src text := case when current_setting('zt.online_booking', true) = 'on' then 'online' else 'staff' end;
begin
  select tenant_id into v_tenant from branches where id = v_branch;
  if v_src = 'staff' then
    if v_tenant is null or not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
    perform _require(v_tenant, 'sale.create', null, null);
  else
    v_pri := 'normal';
  end if;
  perform _require_feature(v_tenant, 'appointments');
  if v_pri not in ('low','normal','high','urgent') then raise exception 'unknown priority' using errcode = 'ZT422'; end if;
  if not exists (select 1 from memberships where tenant_id = v_tenant and user_id = (p->>'staff_id')::uuid and is_active and bookable) then
    raise exception 'choose a staff member who takes bookings' using errcode = 'ZT422'; end if;
  select sum(duration_min) into v_min from items where tenant_id = v_tenant and item_type = 'service' and id in (select jsonb_array_elements_text(p->'service_ids')::uuid);
  if v_min is null then raise exception 'choose at least one service' using errcode = 'ZT422'; end if;
  if v_cust is null and coalesce(p->'customer'->>'name','') <> '' then
    select id into v_cust from customers where tenant_id = v_tenant and phone = nullif(p->'customer'->>'phone','');
    if v_cust is null then
      insert into customers(tenant_id, name, phone) values (v_tenant, p->'customer'->>'name', nullif(p->'customer'->>'phone','')) returning id into v_cust;
    end if;
  end if;
  begin
    if v_id is null then
      insert into appointments(tenant_id, branch_id, customer_id, staff_id, starts_at, ends_at, note, source, created_by, priority)
      values (v_tenant, v_branch, v_cust, (p->>'staff_id')::uuid, v_start, v_start + make_interval(mins => v_min), nullif(p->>'note',''), v_src, auth.uid(), v_pri)
      returning id into v_id;
    else
      update appointments set customer_id = coalesce(v_cust, customer_id), staff_id = (p->>'staff_id')::uuid, starts_at = v_start, ends_at = v_start + make_interval(mins => v_min),
             note = nullif(p->>'note',''), priority = v_pri, updated_at = now()
       where id = v_id and tenant_id = v_tenant and status in ('booked','confirmed');
      if not found then raise exception 'this appointment can no longer be changed' using errcode = 'ZT422'; end if;
      delete from appointment_services where appointment_id = v_id;
    end if;
  exception when exclusion_violation then
    raise exception 'This staff member is already booked at that time' using errcode = 'ZT422', hint = 'slot_taken';
  end;
  insert into appointment_services(tenant_id, appointment_id, item_id, name, duration_min, price)
  select v_tenant, v_id, i.id, i.name, i.duration_min, i.price from items i
   where i.tenant_id = v_tenant and i.id in (select jsonb_array_elements_text(p->'service_ids')::uuid);
  return v_id;
end $$;

create or replace function public.set_work_order_priority(p_id uuid, p_priority text) returns void
language plpgsql security definer set search_path = public as $$
declare w work_orders%rowtype;
begin
  select * into w from work_orders where id = p_id;
  if not found or not can_see_branch(w.tenant_id, w.branch_id) then raise exception 'order not found' using errcode = 'ZT422'; end if;
  perform _require(w.tenant_id, 'sale.create', null, null);
  if p_priority not in ('low','normal','high','urgent') then raise exception 'unknown priority' using errcode = 'ZT422'; end if;
  update work_orders set priority = p_priority where id = p_id;
end $$;
revoke execute on function public.set_work_order_priority(uuid, text) from public, anon;
grant execute on function public.set_work_order_priority(uuid, text) to authenticated;

-- ---------------------------------------------------------------- team tasks
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id),            -- null = every branch
  title text not null check (length(trim(title)) > 0),
  note text,
  due_at timestamptz,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status text not null default 'open' check (status in ('open','in_progress','done')),
  assignee uuid,                                            -- null = anyone
  customer_id uuid references public.customers(id) on delete set null,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  done_at timestamptz, done_by uuid
);
create index if not exists tasks_open_idx on public.tasks(tenant_id, status, due_at);
alter table public.tasks enable row level security;
drop policy if exists tasks_read on public.tasks;
drop policy if exists tasks_insert on public.tasks;
drop policy if exists tasks_update on public.tasks;
drop policy if exists tasks_delete on public.tasks;
create policy tasks_read on public.tasks for select to authenticated
  using (public.is_member(tenant_id) and (branch_id is null or public.can_see_branch(tenant_id, branch_id)));
create policy tasks_insert on public.tasks for insert to authenticated
  with check (public.is_member(tenant_id) and created_by = auth.uid() and (branch_id is null or public.can_see_branch(tenant_id, branch_id)));
-- anyone on the team may tick a task off; only its author or a manager may delete it
create policy tasks_update on public.tasks for update to authenticated
  using (public.is_member(tenant_id) and (branch_id is null or public.can_see_branch(tenant_id, branch_id))) with check (public.is_member(tenant_id));
create policy tasks_delete on public.tasks for delete to authenticated
  using (public.is_member(tenant_id) and (created_by = auth.uid() or public.has_perm(tenant_id, 'staff.manage')));
grant select, insert, update, delete on public.tasks to authenticated;

create or replace function public._task_stamp() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    new.tenant_id := old.tenant_id; new.created_by := old.created_by; new.created_at := old.created_at;
  end if;
  if new.assignee is not null and not exists (select 1 from memberships where tenant_id = new.tenant_id and user_id = new.assignee and is_active) then
    raise exception 'choose someone on the team' using errcode = 'ZT422'; end if;
  if new.branch_id is not null and not exists (select 1 from branches where id = new.branch_id and tenant_id = new.tenant_id) then
    raise exception 'unknown branch' using errcode = 'ZT422'; end if;
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then new.done_at := now(); new.done_by := auth.uid(); end if;
  if new.status <> 'done' then new.done_at := null; new.done_by := null; end if;
  return new;
end $$;
drop trigger if exists tasks_stamp on public.tasks;
create trigger tasks_stamp before insert or update on public.tasks for each row execute function public._task_stamp();
revoke execute on function public._task_stamp() from public, anon, authenticated;

-- ---------------------------------------------------------------- void an expense (a mirror entry; nothing is erased)
alter table public.expenses add column if not exists voided_at timestamptz;
alter table public.expenses add column if not exists voided_by uuid;
alter table public.expenses add column if not exists void_reason text;
alter table public.expenses add column if not exists void_entry_id bigint;

create or replace function public.void_expense(p_id uuid, p_reason text) returns bigint
language plpgsql security definer set search_path = public as $$
declare x expenses%rowtype; v_new bigint;
begin
  select * into x from expenses where id = p_id for update;
  if not found or not can_see_branch(x.tenant_id, x.branch_id) then raise exception 'expense not found' using errcode = 'ZT422'; end if;
  perform _require(x.tenant_id, 'finance.post', null, null);
  if x.voided_at is not null then raise exception 'this expense is already voided' using errcode = 'ZT422'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  v_new := _post_ex(x.tenant_id, x.branch_id, 'expense_void', x.id, 'Void expense: ' || x.description || ' — ' || trim(p_reason),
    (select jsonb_agg(jsonb_build_object('account_id', l.account_id, 'debit', l.credit, 'credit', l.debit, 'branch_id', l.branch_id,
                                         'customer_id', l.customer_id, 'supplier_id', l.supplier_id, 'cost_center_id', l.cost_center_id) order by l.id)
       from journal_lines l where l.entry_id = x.entry_id),
    _today(x.tenant_id, x.branch_id), x.reference, auth.uid(), x.entry_id);
  update expenses set voided_at = now(), voided_by = auth.uid(), void_reason = trim(p_reason), void_entry_id = v_new where id = p_id;
  perform _audit(x.tenant_id, x.branch_id, 'expense.void', 'expense', x.id, x.total, trim(p_reason), null);
  return v_new;
end $$;
revoke execute on function public.void_expense(uuid, text) from public, anon;
grant execute on function public.void_expense(uuid, text) to authenticated;

-- ===== 20261118000035_plan_gates.sql =====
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

-- ===== 20261118000036_report_views.sql =====
-- Report views: more ways to read the same sales, plus stock, shifts, expenses and prepaid balances.
-- Views only; safe to apply more than once.
--  * every view runs with the caller's rights, so the row security of the tables below it applies
--  * days are the branch's calendar days, as in v_daily_sales
--  * gift card and package sales are money held for the customer: they stay out of sales and are shown
--    as "prepaid_sold", exactly as v_daily_sales does, so every sales view adds up to the daily report
--  * tax follows v_daily_sales too: all tax charged on the documents, package sales included
--  * cost and stock value are null unless the caller holds reports.costs

-- ================================================================ sales by hour, weekday and cashier
drop view if exists public.v_rep_sales;
create view public.v_rep_sales with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date                      as day,
       extract(hour from s.created_at at time zone b.timezone)::int      as hour,
       extract(isodow from s.created_at at time zone b.timezone)::int    as weekday,   -- 1 = Monday … 7 = Sunday
       s.created_by, coalesce(mb.display_name, '')                       as cashier,
       count(*) filter (where s.doc_type = 'invoice')                    as invoices,
       count(*) filter (where s.doc_type = 'credit_note')                as credit_notes,
       count(*) filter (where s.doc_type = 'invoice' and s.discount_total > 0) as discounted,
       coalesce(sum(s.total - v.amount) filter (where s.doc_type = 'invoice'), 0)::bigint     as gross_sales,
       coalesce(sum(s.total - v.amount) filter (where s.doc_type = 'credit_note'), 0)::bigint as refunds,
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * (s.total - v.amount)), 0)::bigint as net_sales,
       coalesce(sum(case when s.doc_type = 'invoice' then s.tax_total else -s.tax_total end), 0)::bigint    as tax,
       coalesce(sum(s.discount_total) filter (where s.doc_type = 'invoice'), 0)::bigint       as discounts,
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * v.amount), 0)::bigint as prepaid_sold
  from public.sales s
  join public.branches b on b.id = s.branch_id
  left join public.memberships mb on mb.tenant_id = s.tenant_id and mb.user_id = s.created_by
  cross join lateral (select public._voucher_total(s.id) as amount offset 0) v
 group by 1, 2, 3, 4, 5, 6, 7;

-- ================================================================ sales by category (line by line)
drop view if exists public.v_rep_category_sales;
create view public.v_rep_category_sales with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       i.category_id, c.name as category, c.name_ar as category_ar,
       coalesce(sum(x.sg * l.qty) filter (where not x.voucher), 0)                               as qty,
       coalesce(sum(l.line_total) filter (where s.doc_type = 'invoice' and not x.voucher), 0)::bigint     as gross_sales,
       coalesce(sum(l.line_total) filter (where s.doc_type = 'credit_note' and not x.voucher), 0)::bigint as refunds,
       coalesce(sum(x.sg * l.line_total) filter (where not x.voucher), 0)::bigint                as net_sales,
       coalesce(sum(x.sg * l.net_amount) filter (where not x.voucher), 0)::bigint                as net_ex_tax,
       coalesce(sum(x.sg * l.tax_amount), 0)::bigint                                             as tax,
       -- what the line was marked down by; a package session priced at its share of the package is not a discount
       coalesce(sum(case when l.customer_package_id is null then l.discount else 0 end + l.promo_discount)
                filter (where s.doc_type = 'invoice' and not x.voucher), 0)::bigint              as discounts,
       coalesce(sum(x.sg * l.line_total) filter (where x.voucher), 0)::bigint                    as prepaid_sold,
       case when public.has_perm(s.tenant_id, 'reports.costs')
            then coalesce(sum(x.sg * l.qty * l.unit_cost) filter (where not x.voucher), 0)::bigint end as cost
  from public.sale_lines l
  join public.sales s on s.id = l.sale_id
  join public.branches b on b.id = s.branch_id
  left join public.items i on i.id = l.item_id
  left join public.categories c on c.id = i.category_id
  cross join lateral (select case when s.doc_type = 'invoice' then 1 else -1 end as sg,
                             coalesce(i.item_type, 'standard') in ('gift_card', 'package') as voucher) x
 group by 1, 2, 3, 4, 5, 6;

-- ================================================================ sales by customer, with what is still unpaid on these documents
drop view if exists public.v_rep_customer_sales;
create view public.v_rep_customer_sales with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       s.customer_id, cu.name as customer, cu.phone,
       count(*) filter (where s.doc_type = 'invoice')     as invoices,
       count(*) filter (where s.doc_type = 'credit_note') as credit_notes,
       coalesce(sum(s.total - v.amount) filter (where s.doc_type = 'invoice'), 0)::bigint     as gross_sales,
       coalesce(sum(s.total - v.amount) filter (where s.doc_type = 'credit_note'), 0)::bigint as refunds,
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * (s.total - v.amount)), 0)::bigint as net_sales,
       coalesce(sum(case when s.doc_type = 'invoice' then s.tax_total else -s.tax_total end), 0)::bigint    as tax,
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * v.amount), 0)::bigint as prepaid_sold,
       -- invoices not yet paid in full, less refunds given back to the account (a cash refund is paid on the spot)
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * (s.total - s.paid_total)), 0)::bigint as unpaid
  from public.sales s
  join public.branches b on b.id = s.branch_id
  left join public.customers cu on cu.id = s.customer_id
  cross join lateral (select public._voucher_total(s.id) as amount offset 0) v
 group by 1, 2, 3, 4, 5, 6;

-- ================================================================ payment methods (tender and card network), by who took the payment
drop view if exists public.v_rep_payments;
create view public.v_rep_payments with (security_invoker = true) as
select p.tenant_id, coalesce(s.branch_id, w.branch_id, d.branch_id) as branch_id,
       (p.created_at at time zone b.timezone)::date as day,
       p.tender::text as tender, p.method, p.status, p.created_by, coalesce(mb.display_name, '') as cashier,
       count(*) filter (where p.amount > 0)                          as payments,
       coalesce(sum(p.amount) filter (where p.amount > 0), 0)::bigint  as received,
       count(*) filter (where p.amount < 0)                          as refund_count,
       coalesce(-sum(p.amount) filter (where p.amount < 0), 0)::bigint as refunded,
       sum(p.amount)::bigint                                         as amount
  from public.payments p
  left join public.sales s on s.id = p.sale_id
  left join public.work_orders w on w.id = p.work_order_id
  left join public.deliveries d on d.id = p.delivery_id
  join public.branches b on b.id = coalesce(s.branch_id, w.branch_id, d.branch_id)
  left join public.memberships mb on mb.tenant_id = p.tenant_id and mb.user_id = p.created_by
 group by 1, 2, 3, 4, 5, 6, 7, 8;

-- ================================================================ discounts and refunds by item
drop view if exists public.v_rep_item_discounts;
create view public.v_rep_item_discounts with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       l.item_id, coalesce(i.name, l.name) as name, i.name_ar, i.category_id,
       coalesce(sum(l.qty) filter (where s.doc_type = 'invoice'), 0)                 as qty_sold,
       coalesce(sum(l.line_total) filter (where s.doc_type = 'invoice'), 0)::bigint  as sales,
       coalesce(sum(case when l.customer_package_id is null then l.discount else 0 end)
                filter (where s.doc_type = 'invoice'), 0)::bigint                    as discount,
       coalesce(sum(l.promo_discount) filter (where s.doc_type = 'invoice'), 0)::bigint as promo_discount,
       coalesce(sum(l.qty) filter (where s.doc_type = 'credit_note'), 0)             as refund_qty,
       coalesce(sum(l.line_total) filter (where s.doc_type = 'credit_note'), 0)::bigint as refunds
  from public.sale_lines l
  join public.sales s on s.id = l.sale_id
  join public.branches b on b.id = s.branch_id
  left join public.items i on i.id = l.item_id
 where coalesce(i.item_type, 'standard') not in ('gift_card', 'package')
 group by 1, 2, 3, 4, 5, 6, 7;

-- ================================================================ stock movements summary
drop view if exists public.v_rep_stock_moves;
create view public.v_rep_stock_moves with (security_invoker = true) as
select m.tenant_id, m.branch_id,
       (m.created_at at time zone b.timezone)::date as day,
       m.item_id, i.name, i.name_ar, i.unit, i.category_id, m.reason,
       count(*)                                              as moves,
       coalesce(sum(m.qty) filter (where m.qty > 0), 0)      as qty_in,
       coalesce(-sum(m.qty) filter (where m.qty < 0), 0)     as qty_out,
       sum(m.qty)                                            as qty_net,
       case when public.has_perm(m.tenant_id, 'reports.costs') then round(sum(m.qty * m.unit_cost))::bigint end as value
  from public.stock_movements m
  join public.branches b on b.id = m.branch_id
  join public.items i on i.id = m.item_id
 group by 1, 2, 3, 4, 5, 6, 7, 8, 9;

-- ================================================================ slow-moving stock: on the shelf now, nothing sold for 30 days
drop view if exists public.v_rep_slow_stock;
create view public.v_rep_slow_stock with (security_invoker = true) as
select i.tenant_id, b.id as branch_id, i.id as item_id, i.name, i.name_ar, i.sku, i.unit, i.category_id,
       sum(m.qty) as on_hand,
       (max(m.created_at) filter (where m.reason = 'sale') at time zone b.timezone)::date as last_sold,
       (max(m.created_at) filter (where m.qty > 0 and m.reason in ('receipt', 'transfer_in', 'production')) at time zone b.timezone)::date as last_received,
       case when public.has_perm(i.tenant_id, 'reports.costs') then round(sum(m.qty) * i.cost)::bigint end as value
  from public.items i
  join public.branches b on b.tenant_id = i.tenant_id
  join public.stock_movements m on m.item_id = i.id and m.branch_id = b.id
 where i.track_stock and i.is_active and not i.is_template and i.item_type not in ('recipe', 'service', 'package')
 group by i.id, b.id
having sum(m.qty) > 0
   and coalesce(max(m.created_at) filter (where m.reason = 'sale'), '-infinity'::timestamptz) < now() - interval '30 days';

-- ================================================================ shift history (the figures of the Z report, one row per shift)
drop view if exists public.v_rep_shifts;
create view public.v_rep_shifts with (security_invoker = true) as
select sh.tenant_id, sh.branch_id, sh.id,
       (sh.opened_at at time zone b.timezone)::date as day,
       sh.opened_at, sh.closed_at, sh.opened_by,
       coalesce(o.display_name, '') as opened_name, coalesce(c.display_name, '') as closed_name,
       sh.opening_float, sh.expected_cash, sh.counted_cash, sh.variance,
       coalesce(x.invoices, 0) as invoices, coalesce(x.credit_notes, 0) as credit_notes,
       coalesce(x.sales, 0)::bigint as sales, coalesce(x.refunds, 0)::bigint as refunds,
       coalesce(pc.cash, 0)::bigint as cash_sales
  from public.shifts sh
  join public.branches b on b.id = sh.branch_id
  left join public.memberships o on o.tenant_id = sh.tenant_id and o.user_id = sh.opened_by
  left join public.memberships c on c.tenant_id = sh.tenant_id and c.user_id = sh.closed_by
  left join lateral (select count(*) filter (where s.doc_type = 'invoice') as invoices,
                            count(*) filter (where s.doc_type = 'credit_note') as credit_notes,
                            sum(s.total) filter (where s.doc_type = 'invoice') as sales,
                            sum(s.total) filter (where s.doc_type = 'credit_note') as refunds
                       from public.sales s where s.shift_id = sh.id) x on true
  left join lateral (select sum(p.amount) as cash from public.payments p
                      where p.shift_id = sh.id and p.tender = 'cash' and p.status = 'captured') pc on true;

-- ================================================================ appointments by staff
drop view if exists public.v_rep_appointments;
create view public.v_rep_appointments with (security_invoker = true) as
select a.tenant_id, a.branch_id,
       (a.starts_at at time zone b.timezone)::date as day,
       a.staff_id, coalesce(m.display_name, '') as staff,
       count(*)                                           as booked,
       count(*) filter (where a.status = 'completed')     as completed,
       count(*) filter (where a.status = 'cancelled')     as cancelled,
       count(*) filter (where a.status = 'no_show')       as no_show,
       count(*) filter (where a.status in ('booked', 'confirmed', 'arrived', 'in_service')) as waiting,
       coalesce(sum(extract(epoch from a.ends_at - a.starts_at) / 60) filter (where a.status not in ('cancelled', 'no_show')), 0)::int as minutes,
       coalesce(sum(s.total) filter (where a.status = 'completed'), 0)::bigint as billed
  from public.appointments a
  join public.branches b on b.id = a.branch_id
  left join public.memberships m on m.tenant_id = a.tenant_id and m.user_id = a.staff_id
  left join public.sales s on s.id = a.sale_id
 group by 1, 2, 3, 4, 5;

-- ================================================================ tax by rate
-- kind: 'sale' ordinary lines; 'prepaid' a package sold (its tax is due when it is sold);
--       'redeemed' a session taken from a package (no tax again). Gift cards carry no tax and are left out.
drop view if exists public.v_rep_tax;
create view public.v_rep_tax with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       l.tax_rate,
       case when i.item_type = 'package' then 'prepaid'
            when coalesce(l.customer_package_id, o.customer_package_id) is not null then 'redeemed'
            else 'sale' end as kind,
       sum(case when s.doc_type = 'invoice' then l.net_amount else -l.net_amount end)::bigint as taxable,
       sum(case when s.doc_type = 'invoice' then l.tax_amount else -l.tax_amount end)::bigint as tax,
       sum(case when s.doc_type = 'invoice' then l.line_total else -l.line_total end)::bigint as total
  from public.sale_lines l
  join public.sales s on s.id = l.sale_id
  join public.branches b on b.id = s.branch_id
  left join public.items i on i.id = l.item_id
  left join public.sale_lines o on o.id = l.original_line_id
 where coalesce(i.item_type, 'standard') <> 'gift_card'
 group by 1, 2, 3, 4, 5;

-- ================================================================ expenses by account, supplier and cost centre (voided ones left out)
drop view if exists public.v_rep_expenses;
create view public.v_rep_expenses with (security_invoker = true) as
select e.tenant_id, e.branch_id, e.entry_date as day,
       e.account_id, a.code as account_code, a.name_en as account_en, a.name_ar as account_ar,
       e.supplier_id, sp.name as supplier, sp.name_ar as supplier_ar,
       cc.id as cost_center_id, cc.code as cost_center_code, cc.name as cost_center, cc.name_ar as cost_center_ar,
       count(*) as count, sum(e.amount)::bigint as amount, sum(e.vat)::bigint as vat, sum(e.total)::bigint as total
  from public.expenses e
  left join public.accounts a on a.id = e.account_id
  left join public.suppliers sp on sp.id = e.supplier_id
  -- the cost centre is kept on the expense's own line in the journal
  left join lateral (select jl.cost_center_id from public.journal_lines jl
                      where jl.entry_id = e.entry_id and jl.account_id = e.account_id and jl.debit > 0
                      order by jl.id limit 1) j on true
  left join public.cost_centers cc on cc.id = j.cost_center_id
 where e.voided_at is null
 group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14;

-- ================================================================ gift cards and packages still owed to customers
-- only the last four characters of a gift card code leave the database here: the full code is as good as cash
drop view if exists public.v_rep_prepaid;
create view public.v_rep_prepaid with (security_invoker = true) as
select g.tenant_id, s.branch_id, 'gift_card'::text as kind, g.id,
       '…' || right(g.code, 4) as ref, g.customer_id, cu.name as customer,
       (g.created_at at time zone coalesce(b.timezone, (select b2.timezone from public.branches b2 where b2.tenant_id = g.tenant_id order by b2.code limit 1), 'UTC'))::date as issued,
       g.expires_on, g.initial as sold, g.initial - g.balance as used, g.balance,
       null::int as sessions_left
  from public.gift_cards g
  left join public.sales s on s.id = g.sale_id
  left join public.branches b on b.id = s.branch_id
  left join public.customers cu on cu.id = g.customer_id
 where g.status = 'active' and g.balance > 0
union all
select p.tenant_id, s.branch_id, 'package'::text, p.id,
       p.name, p.customer_id, cu.name,
       p.starts_on, p.expires_on, p.price_paid, p.released, p.price_paid - p.released,
       case when p.kind = 'sessions' then p.sessions_total - p.sessions_used end
  from public.customer_packages p
  left join public.sales s on s.id = p.sale_id
  left join public.customers cu on cu.id = p.customer_id
 where p.status in ('active', 'frozen') and p.price_paid - p.released > 0;

-- ================================================================ refund list (one row per credit note)
drop view if exists public.v_rep_refunds;
create view public.v_rep_refunds with (security_invoker = true) as
select s.tenant_id, s.branch_id, s.id,
       (s.created_at at time zone b.timezone)::date as day, s.created_at,
       s.number, o.number as original_number, (o.created_at at time zone b.timezone)::date as original_day,
       s.customer_id, cu.name as customer,
       s.created_by, coalesce(mb.display_name, '') as cashier, coalesce(ap.display_name, '') as approved_by_name,
       s.reason,
       (select p.tender::text from public.payments p where p.sale_id = s.id order by p.created_at, p.id limit 1) as tender,
       s.total, s.tax_total as tax, public._voucher_total(s.id) as prepaid
  from public.sales s
  join public.branches b on b.id = s.branch_id
  left join public.sales o on o.id = s.original_sale_id
  left join public.customers cu on cu.id = s.customer_id
  left join public.memberships mb on mb.tenant_id = s.tenant_id and mb.user_id = s.created_by
  left join public.memberships ap on ap.tenant_id = s.tenant_id and ap.user_id = s.approved_by
 where s.doc_type = 'credit_note';

-- ================================================================ commissions per staff member and day (v_commissions is one row per line)
drop view if exists public.v_rep_commissions;
create view public.v_rep_commissions with (security_invoker = true) as
select c.tenant_id, c.branch_id, c.day, c.staff_id, c.staff_name,
       count(*) as lines, sum(c.net)::bigint as net, sum(c.commission)::bigint as commission
  from public.v_commissions c
 group by 1, 2, 3, 4, 5;

-- read only, signed-in members only (the default grants on new views are wider than a report needs)
revoke all on public.v_rep_sales, public.v_rep_category_sales, public.v_rep_customer_sales, public.v_rep_payments,
  public.v_rep_item_discounts, public.v_rep_stock_moves, public.v_rep_slow_stock, public.v_rep_shifts,
  public.v_rep_appointments, public.v_rep_tax, public.v_rep_expenses, public.v_rep_prepaid, public.v_rep_refunds,
  public.v_rep_commissions from anon, authenticated;
grant select on public.v_rep_sales, public.v_rep_category_sales, public.v_rep_customer_sales, public.v_rep_payments,
  public.v_rep_item_discounts, public.v_rep_stock_moves, public.v_rep_slow_stock, public.v_rep_shifts,
  public.v_rep_appointments, public.v_rep_tax, public.v_rep_expenses, public.v_rep_prepaid, public.v_rep_refunds,
  public.v_rep_commissions to authenticated;

-- ===== 20261118000037_expense_accounts_read.sql =====
-- Recording an expense is open to roles (and packages) that cannot see the books.
-- They still need the names of the expense accounts to choose one; balances and every other account stay hidden.
drop policy if exists accounts_read on public.accounts;
create policy accounts_read on public.accounts for select to authenticated
  using (public.has_perm(tenant_id, 'finance.view')
      or (type = 'expense' and public.has_perm(tenant_id, 'expenses.create')));
