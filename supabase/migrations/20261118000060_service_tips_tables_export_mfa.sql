-- Service charge and tips at the till, moving and merging table orders, one download of all the business's data,
-- and two-step sign-in that the database itself insists on.
-- Safe to run twice. Functions other work also changes (complete_sale, cash_move, the kitchen ticket maker, the membership
-- checks) are patched in place, whatever version is installed, and the migration stops if a patch does not fit.

-- Two-step sign-in asks the sign-in service's list of second steps on every request. Without the right to read it every
-- screen of every business would answer "not allowed", so this stops before anything is changed.
do $$ begin
  if to_regclass('auth.mfa_factors') is null
     or not has_table_privilege(current_user, 'auth.mfa_factors', 'select')
     or not has_table_privilege(current_user, 'auth.mfa_factors', 'delete') then
    raise exception 'cannot apply: % needs to read and delete auth.mfa_factors', current_user;
  end if;
end $$;

-- ============================== 1. all the data of a business, in one download
-- The owner asks for the list of tables; the app then reads each one through the normal row rules and zips them.
create or replace function public.data_export_plan(p_tenant uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if my_role(p_tenant) is distinct from 'owner' then
    raise exception 'only the owner can download all the data' using errcode = '42501';
  end if;
  select jsonb_agg(jsonb_build_object('table', c.relname, 'key', k.cols) order by c.relname) into v
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    cross join lateral (
      select coalesce(jsonb_agg(a.attname order by x.ord), '[]'::jsonb) as cols
        from pg_index i cross join lateral unnest(i.indkey) with ordinality x(attnum, ord)
        join pg_attribute a on a.attrelid = c.oid and a.attnum = x.attnum
       where i.indrelid = c.oid and i.indisprimary) k
   where c.relkind = 'r'
     and (c.relname = 'tenants' or exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped))
     -- keys and secrets, device and screen preferences, and the operator's own lists are not the business's records
     and c.relname not in ('api_keys','webhook_endpoints','member_pins','client_errors','event_outbox','hubs','user_prefs',
                           'dashboard_layouts','quote_requests','mfa_recovery_codes','mfa_recovery_tries')
     and has_table_privilege('authenticated', c.oid, 'select');
  perform _audit(p_tenant, null, 'data.export', 'tenant', p_tenant, null, null, null, jsonb_build_object('tables', jsonb_array_length(v)));
  return v;
end $$;
revoke execute on function public.data_export_plan(uuid) from public, anon;
grant execute on function public.data_export_plan(uuid) to authenticated;

-- ============================== 2. table orders: move to another table, merge two into one
create or replace function public.move_open_order(p_order uuid, p_table uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o open_orders%rowtype; tb dining_tables%rowtype; v_old text;
begin
  select * into o from open_orders where id = p_order for update;
  if not found or not can_see_branch(o.tenant_id, o.branch_id) then raise exception 'order not found' using errcode = '42501'; end if;
  perform _require(o.tenant_id, 'sale.create', null, null);
  perform _require_feature(o.tenant_id, 'tables');
  if o.status <> 'open' then raise exception 'this order is closed' using errcode = 'ZT422'; end if;
  select * into tb from dining_tables where id = p_table and tenant_id = o.tenant_id and branch_id = o.branch_id and is_active;
  if not found then raise exception 'unknown table' using errcode = 'ZT422'; end if;
  if tb.id is not distinct from o.table_id then return to_jsonb(o); end if;
  if exists (select 1 from open_orders x where x.table_id = tb.id and x.status = 'open' and x.id <> o.id) then
    raise exception 'This table already has an open order' using errcode = 'ZT422';
  end if;
  select name into v_old from dining_tables where id = o.table_id;
  update open_orders set table_id = tb.id, label = case when label is null or label = v_old or label = 'Tab' then tb.name else label end, updated_at = now()
   where id = o.id returning * into o;
  -- what the kitchen is still making follows the guests
  update kitchen_tickets set table_no = tb.name, order_ref = o.label where open_order_id = o.id and served_at is null;
  perform _audit(o.tenant_id, o.branch_id, 'order.move', 'open_order', o.id, null, coalesce(v_old, '—') || ' → ' || tb.name, null,
                 jsonb_build_object('from', v_old, 'to', tb.name));
  return to_jsonb(o);
end $$;

create or replace function public.merge_open_orders(p_from uuid, p_into uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a open_orders%rowtype; b open_orders%rowtype; x jsonb; v_lines jsonb; v_key text; v_n int := 0; v_table text;
begin
  if p_from = p_into then raise exception 'choose another order' using errcode = 'ZT422'; end if;
  -- always in the same order, so two tills merging the same pair cannot block each other
  perform 1 from open_orders where id in (p_from, p_into) order by id for update;
  select * into a from open_orders where id = p_from;
  select * into b from open_orders where id = p_into;
  if a.id is null or b.id is null or a.tenant_id <> b.tenant_id or not can_see_branch(b.tenant_id, b.branch_id) then
    raise exception 'order not found' using errcode = '42501'; end if;
  perform _require(b.tenant_id, 'sale.create', null, null);
  perform _require_feature(b.tenant_id, 'tables');
  if a.branch_id <> b.branch_id then raise exception 'the two orders are in different branches' using errcode = 'ZT422'; end if;
  if a.status <> 'open' or b.status <> 'open' then raise exception 'this order is closed' using errcode = 'ZT422'; end if;
  v_lines := b.lines;
  for x in select * from jsonb_array_elements(a.lines) loop
    v_key := x->>'key'; v_n := v_n + 1;
    -- two carts can use the same line key: the one coming in gets a new one, and keeps "sent to the kitchen"
    if v_key is null or exists (select 1 from jsonb_array_elements(v_lines) y where y->>'key' = v_key) then
      x := x || jsonb_build_object('key', coalesce(v_key, 'l') || '-' || left(replace(gen_random_uuid()::text, '-', ''), 8));
    end if;
    v_lines := v_lines || jsonb_build_array(x);
  end loop;
  update open_orders set lines = v_lines, guests = nullif(coalesce(guests, 0) + coalesce(a.guests, 0), 0),
         customer_id = coalesce(customer_id, a.customer_id), sale_ids = sale_ids || a.sale_ids, updated_at = now()
   where id = b.id returning * into b;
  update open_orders set lines = '[]', status = 'closed', closed_at = now(), updated_at = now() where id = a.id;
  select name into v_table from dining_tables where id = b.table_id;
  update kitchen_tickets set open_order_id = b.id, order_ref = b.label, table_no = coalesce(v_table, table_no)
   where open_order_id = a.id and served_at is null;
  perform _audit(b.tenant_id, b.branch_id, 'order.merge', 'open_order', b.id, null, a.label || ' + ' || b.label, null,
                 jsonb_build_object('from', a.label, 'into', b.label, 'lines', v_n, 'from_id', a.id));
  return to_jsonb(b);
end $$;
revoke execute on function public.move_open_order(uuid, uuid), public.merge_open_orders(uuid, uuid) from public, anon;
grant execute on function public.move_open_order(uuid, uuid), public.merge_open_orders(uuid, uuid) to authenticated;

-- ============================== 3. service charge and tips
-- A tip is the staff's money, not a sale: it is owed to them until paid out, and carries no tax.
insert into public.coa_template(system_key, code, name_en, name_ar, type, section)
values ('tips_payable', '2280', 'Tips owed to staff', 'إكراميات مستحقة للموظفين', 'liability', 'current_liability')
on conflict (system_key) do nothing;
do $$ declare r record; v_code text; n int;
begin
  for r in select id from tenants t where not exists (select 1 from accounts a where a.tenant_id = t.id and a.system_key = 'tips_payable') loop
    n := 2280;
    loop
      v_code := n::text;
      exit when not exists (select 1 from accounts a where a.tenant_id = r.id and a.code = v_code);
      n := n + 1;
    end loop;
    insert into accounts(tenant_id, code, name_en, name_ar, type, system_key)
    values (r.id, v_code, 'Tips owed to staff', 'إكراميات مستحقة للموظفين', 'liability', 'tips_payable');
  end loop;
end $$;

create table if not exists public.sale_tips (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  branch_id  uuid not null references public.branches(id),
  shift_id   uuid references public.shifts(id),
  sale_id    uuid not null unique references public.sales(id),
  tender     text not null check (tender in ('cash','card')),
  amount     bigint not null check (amount > 0),
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists sale_tips_tenant_day on public.sale_tips(tenant_id, created_at);
create index if not exists sale_tips_shift on public.sale_tips(shift_id);
alter table public.sale_tips enable row level security;
drop policy if exists sale_tips_read on public.sale_tips;
create policy sale_tips_read on public.sale_tips for select to authenticated using (is_member(tenant_id) and can_see_branch(tenant_id, branch_id));
revoke all on public.sale_tips from anon, authenticated;
grant select on public.sale_tips to authenticated;

-- cash tips sit in the drawer until they are handed to the staff: the drawer count knows them as "tips"
alter table public.cash_moves drop constraint if exists cash_moves_counter_check;
alter table public.cash_moves add constraint cash_moves_counter_check
  check (counter = any (array['safe','bank','expense','owner','exchange','supplier','tips']));

-- What a finished sale carries besides its items: the service charge is checked against the setting, the tip is written down.
create or replace function public._sale_extras(p_sale uuid, p jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare s sales%rowtype; t tenants%rowtype; v_pct numeric; v_n int; v_price bigint; v_disc bigint; v_qty numeric; v_base bigint;
        v_tip bigint; v_tender text; v_tip_id uuid;
        -- a sale made without internet has already happened: it is written down as it was, and what differs goes on the exceptions list
        v_offline boolean := coalesce((p->>'offline')::boolean, false);
begin
  select * into s from sales where id = p_sale;
  select * into t from tenants where id = s.tenant_id;
  v_pct := coalesce(nullif(t.settings->>'service_charge_pct', '')::numeric, 0);
  select count(*), max(unit_price), max(discount), max(qty) into v_n, v_price, v_disc, v_qty
    from sale_lines where sale_id = s.id and item_id is null and name = 'Service charge';
  -- what the charge is counted on: the items after their discounts; not the delivery fee, vouchers or prepaid sessions
  select coalesce(sum(case when t.prices_include_tax then l.line_total else l.net_amount end), 0) into v_base
    from sale_lines l left join items i on i.id = l.item_id
   where l.sale_id = s.id and not (l.item_id is null and (l.name = 'Service charge' or l.name like 'Delivery fee%'))
     and coalesce(i.item_type::text, '') not in ('gift_card', 'package') and l.customer_package_id is null;
  if v_n > 1 then raise exception 'one service charge per invoice' using errcode = 'ZT422'; end if;
  if v_n = 1 and v_offline and v_qty = 1 and v_disc = 0 and v_price <= v_base
     and (v_pct <= 0 or v_pct > 100 or abs(v_price - round(v_base * v_pct / 100)) > 1) then
    perform _audit(s.tenant_id, s.branch_id, 'sale.service_charge_differs', 'sale', s.id, v_price, null, null,
                   jsonb_build_object('percent_now', v_pct, 'expected', round(v_base * greatest(v_pct, 0) / 100)));
  elsif v_n = 1 then
    if v_pct <= 0 or v_pct > 100 then raise exception 'the service charge is switched off in Settings' using errcode = 'ZT422'; end if;
    if v_qty <> 1 or v_disc <> 0 or abs(v_price - round(v_base * v_pct / 100)) > 1 then
      raise exception 'the service charge must be % percent of the items (%)', v_pct, round(v_base * v_pct / 100) using errcode = 'ZT422';
    end if;
  elsif v_pct > 0 and v_base > 0
        and (coalesce(t.settings->>'service_charge_on', 'tables') = 'all' or nullif(p->>'open_order_id', '') is not null
             or coalesce((p->>'no_service_charge')::boolean, false) or p->'kitchen'->>'order_type' = 'dine_in') then
    -- left off on purpose or by an old till: the sale stands, and the owner sees it among the exceptions
    perform _audit(s.tenant_id, s.branch_id, 'sale.no_service_charge', 'sale', s.id, round(v_base * v_pct / 100)::bigint, nullif(p->>'note', ''), null,
                   jsonb_build_object('percent', v_pct));
  end if;

  if jsonb_typeof(p->'tip') = 'object' and coalesce((p->'tip'->>'amount')::bigint, 0) <> 0 then
    v_tip := (p->'tip'->>'amount')::bigint; v_tender := p->'tip'->>'tender';
    if not v_offline and not coalesce((t.settings->>'tips_enabled')::boolean, false) then raise exception 'tips are switched off in Settings' using errcode = 'ZT422'; end if;
    if v_tip < 0 then raise exception 'the tip cannot be negative' using errcode = 'ZT422'; end if;
    if v_tender is null or v_tender not in ('cash', 'card') then raise exception 'a tip is taken in cash or by card' using errcode = 'ZT422'; end if;
    if v_tender = 'cash' and s.shift_id is null and not v_offline then raise exception 'open a shift to take a cash tip' using errcode = 'ZT422'; end if;
    insert into sale_tips(tenant_id, branch_id, shift_id, sale_id, tender, amount, created_by, created_at)
    values (s.tenant_id, s.branch_id, s.shift_id, s.id, v_tender, v_tip, auth.uid(), s.created_at) returning id into v_tip_id;
    if v_tender = 'cash' and s.shift_id is not null then
      insert into cash_moves(id, tenant_id, branch_id, shift_id, kind, amount, counter, reason, sale_id, created_by)
      values (gen_random_uuid(), s.tenant_id, s.branch_id, s.shift_id, 'in', v_tip, 'tips', 'Tip · ' || s.number, s.id, auth.uid());
    end if;
    perform _post(s.tenant_id, s.branch_id, 'tip', v_tip_id, 'Tip · ' || s.number, jsonb_build_array(
      jsonb_build_object('key', _tender_account(v_tender::tender_type), 'debit', v_tip),
      jsonb_build_object('key', 'tips_payable', 'credit', v_tip)));
  end if;
end $$;
revoke execute on function public._sale_extras(uuid, jsonb) from public, anon, authenticated;

do $$ declare d text; n text;
begin
  -- the sale: a service-charge line is not an "open item" needing approval, and the extras are settled before the sale returns
  d := pg_get_functiondef('public.complete_sale(jsonb)'::regprocedure);
  if d not like '%_sale_extras(%' then
    n := replace(d, $q$z.fee = (l->>'unit_price')::bigint)) then v_open := true; end if;$q$,
                    $q$z.fee = (l->>'unit_price')::bigint))
       and not (v_qty = 1 and coalesce(l->>'kind', '') = 'service_charge' and coalesce(l->>'name', '') = 'Service charge') then v_open := true; end if;$q$);
    if n = d then raise exception 'could not fit the service charge into complete_sale'; end if;
    d := n;
    n := replace(d, $q$perform _punch_apply(t.id, v_sale, v_customer, v_lines, v_punch);$q$,
                    $q$perform _sale_extras(v_sale, p);
  perform _punch_apply(t.id, v_sale, v_customer, v_lines, v_punch);$q$);
    if n = d then raise exception 'could not fit the sale extras into complete_sale'; end if;
    execute n;
  end if;

  -- the kitchen does not cook the service charge
  d := pg_get_functiondef('public._kitchen_from_sale(uuid,jsonb)'::regprocedure);
  if d not like '%Service charge%' then
    n := replace(d, $q$l.name like 'Delivery fee%')$q$, $q$(l.name like 'Delivery fee%' or l.name = 'Service charge'))$q$);
    if n = d then raise exception 'could not keep the service charge out of the kitchen'; end if;
    execute n;
  end if;

  -- tips handed to the staff leave the drawer against what is owed to them
  d := pg_get_functiondef('public.cash_move(jsonb)'::regprocedure);
  if d not like '%tips_payable%' then
    n := replace(d, $q$v_counter not in ('safe','bank','expense','owner')$q$, $q$v_counter not in ('safe','bank','expense','owner','tips')$q$);
    if n = d then raise exception 'could not add tips to cash_move (destinations)'; end if;
    d := n;
    n := replace(d, $q$case v_counter when 'safe' then 'cash_safe'$q$, $q$case v_counter when 'tips' then 'tips_payable' when 'safe' then 'cash_safe'$q$);
    if n = d then raise exception 'could not add tips to cash_move (account)'; end if;
    execute n;
  end if;

  -- the shift report shows the tips by how they were paid (card tips are in the card machine's total, not in card sales)
  d := pg_get_functiondef('public.shift_summary(uuid)'::regprocedure);
  if d not like '%sale_tips%' then
    n := replace(d, $q$'expected_cash', case when v_show$q$,
      $q$'tips', (select coalesce(jsonb_object_agg(tender, amt), '{}') from (select st.tender, sum(st.amount) amt from sale_tips st where st.shift_id = s.id group by st.tender) x),
    'expected_cash', case when v_show$q$);
    if n = d then raise exception 'could not add tips to shift_summary'; end if;
    execute n;
  end if;
end $$;

-- tips by day, branch, way of paying and who took the sale
create or replace view public.v_rep_tips with (security_invoker = true) as
  select st.tenant_id, st.branch_id, (st.created_at at time zone b.timezone)::date as day,
         st.tender, st.created_by as staff_id, m.display_name as staff_name, count(*)::int as tips, sum(st.amount)::bigint as amount
    from sale_tips st join branches b on b.id = st.branch_id
    left join memberships m on m.tenant_id = st.tenant_id and m.user_id = st.created_by
   group by 1, 2, 3, 4, 5, 6;
revoke all on public.v_rep_tips from anon;
grant select on public.v_rep_tips to authenticated;

-- ============================== 4. two-step sign-in
-- Someone who has switched it on is a member only once the second step is done. A password alone opens nothing.
create or replace function public._mfa_ok() returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_c text;
begin
  if v_uid is null or coalesce(auth.jwt()->>'aal', 'aal1') = 'aal2' then return true; end if;
  -- asked for every row a query touches: looked up once per request and remembered
  v_c := current_setting('zt.mfa', true);
  if v_c is not null and left(v_c, 37) = v_uid::text || ':' then return right(v_c, 1) = '1'; end if;
  v_c := case when exists (select 1 from auth.mfa_factors f where f.user_id = v_uid and f.status::text = 'verified') then '0' else '1' end;
  perform set_config('zt.mfa', v_uid::text || ':' || v_c, true);
  return v_c = '1';
end $$;
revoke execute on function public._mfa_ok() from public, anon;
grant execute on function public._mfa_ok() to authenticated;

do $$ declare r record; d text; n text;
begin
  for r in select * from (values
      ('public.is_member(uuid)'::regprocedure,           'and m.is_active);',  'and m.is_active) and public._mfa_ok();'),
      ('public.my_role(uuid)'::regprocedure,             'and m.is_active;',   'and m.is_active and public._mfa_ok();'),
      ('public.can_see_branch(uuid,uuid)'::regprocedure, 'p_branch = any(m.branch_ids)));', 'p_branch = any(m.branch_ids))) and public._mfa_ok();')) x(f, old, new) loop
    d := pg_get_functiondef(r.f);
    if d like '%_mfa_ok()%' then continue; end if;
    n := replace(d, r.old, r.new);
    if n = d then raise exception 'could not add the second step to %', r.f; end if;
    execute n;
  end loop;
end $$;

-- Two places let someone read their own rows without asking whether they are (still) a member: their attendance and the
-- deliveries they drive. Both now ask, so a password alone (and a switched-off member) reads neither.
do $$ declare r record; v text;
begin
  for r in select * from (values
      ('at_read', 'attendance', 'user_id = auth.uid()',   '(user_id = auth.uid() and public.is_member(tenant_id))'),
      ('dl_read', 'deliveries', 'driver_id = auth.uid()', '(driver_id = auth.uid() and public.is_member(tenant_id))')) x(pol, tbl, old, new) loop
    select qual into v from pg_policies where schemaname = 'public' and tablename = r.tbl and policyname = r.pol;
    if v is null then raise exception 'policy % on % not found', r.pol, r.tbl; end if;
    if v like '%' || r.old || ') AND is_member(tenant_id)%' then continue; end if;
    if position(r.old in v) = 0 then raise exception 'policy % on % no longer reads as expected: %', r.pol, r.tbl, v; end if;
    execute format('alter policy %I on public.%I using (%s)', r.pol, r.tbl, replace(v, r.old, r.new));
  end loop;
end $$;

-- Setting one's approval PIN and opening a new business also wait for the second step.
do $$ declare r record; d text; n text;
begin
  for r in select * from (values
      ('public.set_my_pin(uuid,text)'::regprocedure, 'update memberships set pin_hash',
       'if not public._mfa_ok() then raise exception ''not a member'' using errcode = ''42501''; end if;' || chr(10) || '  update memberships set pin_hash'),
      ('public.create_tenant(jsonb)'::regprocedure, 'select * into c from countries',
       'if not public._mfa_ok() then raise exception ''finish signing in first'' using errcode = ''42501''; end if;' || chr(10) || '  select * into c from countries')) x(f, old, new) loop
    d := pg_get_functiondef(r.f);
    if d like '%_mfa_ok()%' then continue; end if;
    n := replace(d, r.old, r.new);
    if n = d or length(n) - length(d) <> length(r.new) - length(r.old) then raise exception 'could not add the second step to %', r.f; end if;
    execute n;
  end loop;
end $$;

-- Recovery codes: shown once when two-step sign-in is switched on; one of them switches it off for a lost phone.
create table if not exists public.mfa_recovery_codes (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid not null,
  code_hash text not null,
  created_at timestamptz not null default now(),
  used_at   timestamptz
);
create index if not exists mfa_recovery_codes_user on public.mfa_recovery_codes(user_id);
create table if not exists public.mfa_recovery_tries (user_id uuid not null, tried_at timestamptz not null default now());
create index if not exists mfa_recovery_tries_user on public.mfa_recovery_tries(user_id, tried_at);
alter table public.mfa_recovery_codes enable row level security;
alter table public.mfa_recovery_tries enable row level security;
revoke all on public.mfa_recovery_codes, public.mfa_recovery_tries from anon, authenticated;

create or replace function public.mfa_new_recovery_codes() returns text[]
language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid := auth.uid(); v_codes text[] := '{}'; v_code text;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  if coalesce(auth.jwt()->>'aal', 'aal1') <> 'aal2'
     or not exists (select 1 from auth.mfa_factors f where f.user_id = v_uid and f.status::text = 'verified') then
    raise exception 'switch on two-step sign-in first' using errcode = 'ZT422';
  end if;
  delete from mfa_recovery_codes where user_id = v_uid;
  for i in 1..8 loop
    -- ten letters and digits without the look-alikes (0 O 1 I L)
    select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + (get_byte(gen_random_bytes(1), 0) % 31), 1), '') into v_code from generate_series(1, 10);
    v_code := left(v_code, 5) || '-' || right(v_code, 5);
    insert into mfa_recovery_codes(user_id, code_hash) values (v_uid, crypt(replace(v_code, '-', ''), gen_salt('bf', 8)));
    v_codes := v_codes || v_code;
  end loop;
  return v_codes;
end $$;

-- Answers yes or no and never raises, so that a wrong try stays counted: five in fifteen minutes, then a wait.
create or replace function public.mfa_recover(p_code text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid := auth.uid(); v_id uuid; v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')); r record;
begin
  if v_uid is null then return false; end if;
  delete from mfa_recovery_tries where tried_at < now() - interval '1 day';
  if (select count(*) from mfa_recovery_tries where user_id = v_uid and tried_at > now() - interval '15 minutes') >= 5 then return false; end if;
  if length(v_code) = 10 then
    select id into v_id from mfa_recovery_codes where user_id = v_uid and used_at is null and code_hash = crypt(v_code, code_hash) limit 1;
  end if;
  if v_id is null then
    insert into mfa_recovery_tries(user_id) values (v_uid);
    return false;
  end if;
  delete from auth.mfa_factors where user_id = v_uid;
  delete from mfa_recovery_codes where user_id = v_uid;
  delete from mfa_recovery_tries where user_id = v_uid;
  perform set_config('zt.mfa', '', true);
  for r in select tenant_id from memberships where user_id = v_uid loop
    perform _audit(r.tenant_id, null, 'staff.mfa_off', 'membership', v_uid, null, 'recovery code used', null, '{}'::jsonb);
  end loop;
  return true;
end $$;

-- Who in the business has two-step sign-in on (for the staff list).
create or replace function public.members_mfa(p_tenant uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select m.user_id from memberships m
   where m.tenant_id = p_tenant and (my_role(p_tenant) = 'owner' or has_perm(p_tenant, 'staff.manage') or m.user_id = auth.uid())
     and exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status::text = 'verified');
$$;

-- A manager switches it off for someone who lost their phone and their codes. Only for people who belong to this business alone:
-- a person in several businesses uses a recovery code, so that no one business can weaken another's sign-in.
create or replace function public.reset_member_mfa(p_tenant uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m memberships%rowtype;
begin
  select * into m from memberships where tenant_id = p_tenant and user_id = p_user;
  if not found or not is_member(p_tenant) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'switch it off yourself from Settings, or use a recovery code' using errcode = 'ZT422'; end if;
  if not (my_role(p_tenant) = 'owner' or (m.role <> 'owner' and can_grant_role(p_tenant, m.role))) then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if exists (select 1 from memberships x where x.user_id = p_user and x.tenant_id <> p_tenant) then
    raise exception 'this person also belongs to another business: they need one of their recovery codes' using errcode = 'ZT422'; end if;
  delete from auth.mfa_factors where user_id = p_user;
  delete from mfa_recovery_codes where user_id = p_user;
  perform _audit(p_tenant, null, 'staff.mfa_off', 'membership', p_user, null, 'switched off by a manager', null, jsonb_build_object('name', m.display_name));
end $$;

revoke execute on function public.mfa_new_recovery_codes(), public.mfa_recover(text), public.members_mfa(uuid), public.reset_member_mfa(uuid, uuid) from public, anon;
grant execute on function public.mfa_new_recovery_codes(), public.mfa_recover(text), public.members_mfa(uuid), public.reset_member_mfa(uuid, uuid) to authenticated;
