-- Service charge and tips, moving and merging table orders, the full data download, two-step sign-in.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

create temp table mx(k text primary key, v text);
grant all on mx to authenticated, anon, service_role;
insert into mx values ('O', 'b2000000-0000-0000-0000-000000000001'), ('M', 'b2000000-0000-0000-0000-000000000002'),
                      ('C', 'b2000000-0000-0000-0000-000000000003'), ('X', 'b2000000-0000-0000-0000-000000000009');
create or replace function pg_temp.v(k text) returns text language sql as $$ select v from mx where mx.k = $1 $$;
create or replace function pg_temp.t() returns uuid language sql as $$ select v::uuid from mx where k = 't' $$;
create or replace function pg_temp.as_user(k text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', (select v from mx where mx.k = $1), false), set_config('request.jwt.claims', '', false) $$;
create or replace function pg_temp.fails(q text) returns text language plpgsql as $$
begin execute q; return ''; exception when others then return sqlstate || ':' || sqlerrm; end $$;
create or replace function pg_temp.sell(p_lines jsonb, p_pay jsonb, p_extra jsonb default '{}') returns jsonb language sql as $$
  select public.complete_sale(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'shift_id', public.open_shift(pg_temp.v('b')::uuid, 0), 'client_id', gen_random_uuid(),
    'lines', p_lines, 'payments', p_pay) || p_extra) $$;
create or replace function pg_temp.svc(p_amount bigint) returns jsonb language sql as $$
  select jsonb_build_object('name', 'Service charge', 'kind', 'service_charge', 'qty', 1, 'unit_price', p_amount) $$;
create or replace function pg_temp.bal(p_key text) returns bigint language sql as $$
  select coalesce(sum(jl.credit - jl.debit), 0)::bigint from journal_lines jl join accounts a on a.id = jl.account_id
   where a.system_key = p_key and jl.tenant_id = pg_temp.t() $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;

set role authenticated;
select pg_temp.as_user('O');
insert into mx values ('t', public.create_tenant('{"name":"Tip Top Grill","country_code":"SA","business_profile":"restaurant","pin":"9999"}')::text);
reset role;
update tenants set features = (select jsonb_object_agg(key, true) from feature_modules where built), vat_rate = 15, prices_include_tax = true,
       settings = settings || '{"service_charge_pct": 10, "service_charge_on": "tables", "tips_enabled": true}'
 where id = pg_temp.t();
insert into mx select 'b', id::text from branches where tenant_id = pg_temp.t();
insert into memberships(tenant_id, user_id, role, display_name, pin_hash) values
  (pg_temp.t(), pg_temp.v('M')::uuid, 'manager', 'Mona', null),
  (pg_temp.t(), pg_temp.v('C')::uuid, 'cashier', 'Ali', null);
-- in this business the cashier may not type in items of their own
delete from role_permissions where tenant_id = pg_temp.t() and role = 'cashier' and permission = 'sale.open_item';
insert into items(tenant_id, name, price) values (pg_temp.t(), 'Mixed grill', 10000), (pg_temp.t(), 'Lemonade', 2000);
insert into mx select case name when 'Mixed grill' then 'grill' else 'lemon' end, id::text from items where tenant_id = pg_temp.t() and name in ('Mixed grill', 'Lemonade');
insert into dining_tables(tenant_id, branch_id, name, seats) values (pg_temp.t(), pg_temp.v('b')::uuid, 'T1', 4), (pg_temp.t(), pg_temp.v('b')::uuid, 'T2', 4), (pg_temp.t(), pg_temp.v('b')::uuid, 'T3', 2);
insert into mx select lower(name), id::text from dining_tables where tenant_id = pg_temp.t();

do $$ begin
  assert (select count(*) from accounts where tenant_id = pg_temp.t() and system_key = 'tips_payable') = 1, 'a new business has the account for tips owed to staff';
  assert not exists (select 1 from tenants t where not exists (select 1 from accounts a where a.tenant_id = t.id and a.system_key = 'tips_payable')), 'and so has every business that was already there';
end $$;

-- ================================================================ service charge (prices include tax)
set role authenticated;
select pg_temp.as_user('C');
-- 10% of 12.000 = 1.200, tax inside; the cashier needs no "open item" approval for it
insert into mx select 's1', pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('grill'), 'qty', 1), jsonb_build_object('item_id', pg_temp.v('lemon'), 'qty', 1), pg_temp.svc(1200)),
  '[{"tender":"card","amount":13200}]')->>'id';
do $$ begin
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1), pg_temp.svc(5000)), '[{"tender":"card","amount":15000}]')$q$, pg_temp.v('grill')))
         like 'ZT422:the service charge must be 10 percent%', 'a service charge of another size is refused';
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1), pg_temp.svc(1000), pg_temp.svc(1000)), '[{"tender":"card","amount":12000}]')$q$, pg_temp.v('grill')))
         like 'ZT422:%', 'two service charges are refused';
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1), jsonb_build_object('name', 'Service charge', 'qty', 1, 'unit_price', 1000)), '[{"tender":"card","amount":11000}]')$q$, pg_temp.v('grill')))
         like 'ZT401%', 'a typed line that only borrows the name is an open item and needs approval';
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1), jsonb_build_object('name', 'Corkage', 'kind', 'service_charge', 'qty', 1, 'unit_price', 1000)), '[{"tender":"card","amount":11000}]')$q$, pg_temp.v('grill')))
         like 'ZT401%', 'and so is any other line that only claims to be one';
end $$;
reset role;
do $$ declare l sale_lines%rowtype; begin
  select * into l from sale_lines where sale_id = pg_temp.v('s1')::uuid and item_id is null;
  assert l.name = 'Service charge' and l.line_total = 1200 and l.tax_amount = 157 and l.net_amount = 1043, 'the charge is a line of its own with its tax inside: ' || l.line_total || '/' || l.tax_amount;
  assert (select total || '/' || tax_total from sales where id = pg_temp.v('s1')::uuid) = '13200/1722', 'the invoice total and tax include it';
  assert not exists (select 1 from audit_log where tenant_id = pg_temp.t() and action in ('sale.open_item', 'sale.no_service_charge')), 'nothing to explain on this sale';
  assert not exists (select 1 from kitchen_ticket_items ki join kitchen_tickets k on k.id = ki.ticket_id where k.sale_id = pg_temp.v('s1')::uuid and ki.name = 'Service charge'), 'the kitchen is not asked to cook it';
end $$;

-- a table order paid without the charge still goes through, and is listed for the owner
set role authenticated;
select pg_temp.as_user('C');
insert into mx select 'oo1', (public.save_open_order(jsonb_build_object('branch_id', pg_temp.v('b'), 'table_id', pg_temp.v('t1'), 'guests', 2, 'fire', true,
  'lines', jsonb_build_array(jsonb_build_object('key', 'a', 'item_id', pg_temp.v('grill'), 'qty', 1)))))->>'id';
select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('grill'), 'qty', 1)), '[{"tender":"card","amount":10000}]', jsonb_build_object('open_order_id', pg_temp.v('oo1')));
-- a counter sale is outside "table orders only": no charge expected
select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('lemon'), 'qty', 1)), '[{"tender":"card","amount":2000}]');
reset role;
do $$ begin
  assert (select count(*) || '/' || max(amount) from audit_log where tenant_id = pg_temp.t() and action = 'sale.no_service_charge') = '1/1000', 'the table sale without its charge is on the exceptions list, with the amount left off';
end $$;
-- a table paid straight away (never saved as an open order), with the charge taken off at the till: listed too
set role authenticated;
select pg_temp.as_user('C');
select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('lemon'), 'qty', 1)), '[{"tender":"card","amount":2000}]', '{"no_service_charge": true}');
reset role;
do $$ begin
  assert (select count(*) || '/' || min(amount) from audit_log where tenant_id = pg_temp.t() and action = 'sale.no_service_charge') = '2/200', 'the charge taken off at the till is listed';
end $$;

-- prices before tax: the charge is counted on the net, and tax is added on top of it
update tenants set prices_include_tax = false where id = pg_temp.t();
set role authenticated;
select pg_temp.as_user('C');
insert into mx select 's2', pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('grill'), 'qty', 2, 'discount', 2000), pg_temp.svc(1800)),
  '[{"tender":"card","amount":22770}]', '{"approver_pin": "9999"}')->>'id';
reset role;
do $$ begin
  assert (select net_amount || '/' || tax_amount || '/' || line_total from sale_lines where sale_id = pg_temp.v('s2')::uuid and item_id is null) = '1800/270/2070', 'ten percent of the items after their discount, plus tax';
end $$;
update tenants set prices_include_tax = true where id = pg_temp.t();

-- switched off: the line is refused
update tenants set settings = settings || '{"service_charge_pct": 0}' where id = pg_temp.t();
set role authenticated;
select pg_temp.as_user('C');
do $$ begin
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1), pg_temp.svc(1000)), '[{"tender":"card","amount":11000}]')$q$, pg_temp.v('grill')))
         like 'ZT422:the service charge is switched off%', 'no service charge when the business has none';
end $$;
reset role;
update tenants set settings = settings || '{"service_charge_pct": 10}' where id = pg_temp.t();

-- ================================================================ tips
set role authenticated;
select pg_temp.as_user('C');
insert into mx select 's3', pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('lemon'), 'qty', 1)), '[{"tender":"card","amount":2000}]', '{"tip": {"amount": 500, "tender": "card"}}')->>'id';
insert into mx select 's4', pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('lemon'), 'qty', 1)), '[{"tender":"cash","amount":2000}]', '{"tip": {"amount": 300, "tender": "cash"}}')->>'id';
do $$ begin
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1)), '[{"tender":"card","amount":2000}]', '{"tip": {"amount": 500, "tender": "on_account"}}')$q$, pg_temp.v('lemon')))
         like 'ZT422:a tip is taken in cash or by card%', 'a tip cannot be put on account';
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1)), '[{"tender":"card","amount":2000}]', '{"tip": {"amount": -5, "tender": "card"}}')$q$, pg_temp.v('lemon')))
         like 'ZT422:%', 'nor be negative';
  assert pg_temp.fails($q$insert into public.sale_tips(tenant_id, branch_id, sale_id, tender, amount) select tenant_id, branch_id, id, 'card', 99999 from sales limit 1$q$) like '42501%', 'nobody writes a tip by hand';
  assert (select count(*) from sale_tips) = 2, 'the cashier sees the tips of the branch';
end $$;
reset role;
do $$ declare sh uuid; begin
  assert (select total || '/' || paid_total || '/' || tax_total from sales where id = pg_temp.v('s3')::uuid) = '2000/2000/261', 'the invoice, its tax and what was paid for it do not change with a tip';
  assert pg_temp.bal('tips_payable') = 800, 'both tips are owed to the staff: ' || pg_temp.bal('tips_payable');
  assert (select sum(jl.debit - jl.credit) from journal_lines jl join journal_entries je on je.id = jl.entry_id join accounts a on a.id = jl.account_id
           where je.tenant_id = pg_temp.t() and je.source_type = 'tip' and a.system_key = 'card_clearing') = 500, 'the card tip is expected from the card company';
  select shift_id into sh from sales where id = pg_temp.v('s4')::uuid;
  assert (select kind || '/' || counter || '/' || amount from cash_moves where sale_id = pg_temp.v('s4')::uuid) = 'in/tips/300', 'the cash tip is in the drawer as tips';
  assert public._expected_cash(sh) = 2300, 'and the drawer is expected to hold it: ' || public._expected_cash(sh);
  assert (public.shift_summary(sh)->'tips') = '{"cash": 300, "card": 500}'::jsonb, 'the shift report shows the tips of this shift by how they were paid: ' || (public.shift_summary(sh)->'tips')::text;
  assert (select count(*) from loyalty_ledger where sale_id in (pg_temp.v('s3')::uuid, pg_temp.v('s4')::uuid)) = 0, 'no points for a tip';
end $$;
-- the manager hands the tips to the staff from the drawer
set role authenticated;
select pg_temp.as_user('O');
do $$ begin
  assert (select sum(amount) || '/' || sum(tips) || '/' || min(staff_name) from v_rep_tips) = '800/2/Ali', 'the tips report, read by the owner, adds them up by who took them';
end $$;
select public.cash_move(jsonb_build_object('shift_id', (select shift_id from sales where id = pg_temp.v('s4')::uuid), 'kind', 'out', 'amount', 300, 'counter', 'tips', 'reason', 'Tips to the team'));
reset role;
do $$ begin
  assert pg_temp.bal('tips_payable') = 500, 'what was handed over is no longer owed';
  assert public._expected_cash((select shift_id from sales where id = pg_temp.v('s4')::uuid)) = 2000, 'and has left the drawer';
end $$;
-- tips switched off: refused; a replayed sale does not take the tip twice
update tenants set settings = settings || '{"tips_enabled": false}' where id = pg_temp.t();
set role authenticated;
select pg_temp.as_user('C');
do $$ begin
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1)), '[{"tender":"card","amount":2000}]', '{"tip": {"amount": 500, "tender": "card"}}')$q$, pg_temp.v('lemon')))
         like 'ZT422:tips are switched off%', 'no tips when the business takes none';
end $$;
reset role;
update tenants set settings = settings || '{"tips_enabled": true}' where id = pg_temp.t();
set role authenticated;
select pg_temp.as_user('C');
do $$ declare v_client uuid := gen_random_uuid(); p jsonb; begin
  p := jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'shift_id', public.open_shift(pg_temp.v('b')::uuid, 0), 'client_id', v_client,
       'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('lemon'), 'qty', 1)), 'payments', '[{"tender":"card","amount":2000}]'::jsonb, 'tip', '{"amount": 100, "tender": "card"}'::jsonb);
  perform public.complete_sale(p); perform public.complete_sale(p);
  assert (select count(*) from sale_tips st join sales s on s.id = st.sale_id where s.client_id = v_client) = 1, 'a sale sent twice carries its tip once';
end $$;
reset role;

-- a sale made without internet, sent after the owner changed the percentage and switched tips off: it stands, and is listed
update tenants set settings = settings || '{"service_charge_pct": 12, "tips_enabled": false}' where id = pg_temp.t();
set role authenticated;
select pg_temp.as_user('C');
insert into mx select 's5', pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('grill'), 'qty', 1), pg_temp.svc(1000)), '[{"tender":"card","amount":11000}]',
  jsonb_build_object('offline', true, 'device_created_at', now() - interval '2 hours', 'tip', '{"amount": 200, "tender": "card"}'::jsonb))->>'id';
do $$ begin
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1), pg_temp.svc(99000)), '[{"tender":"card","amount":109000}]', '{"offline": true}')$q$, pg_temp.v('grill')))
         like 'ZT422:%', 'even without internet a "service charge" larger than the bill is not one';
end $$;
reset role;
do $$ begin
  assert (select amount || '/' || (meta->>'expected') from audit_log where tenant_id = pg_temp.t() and action = 'sale.service_charge_differs' and entity_id = pg_temp.v('s5')::uuid) = '1000/1200', 'the old percentage is accepted and listed with what it would be now';
  assert (select amount from sale_tips where sale_id = pg_temp.v('s5')::uuid) = 200, 'and the tip the guest already gave is kept';
end $$;
update tenants set settings = settings || '{"service_charge_pct": 10, "tips_enabled": true}' where id = pg_temp.t();

-- ================================================================ tables: move, merge
set role authenticated;
select pg_temp.as_user('C');
insert into mx select 'oa', (public.save_open_order(jsonb_build_object('branch_id', pg_temp.v('b'), 'table_id', pg_temp.v('t1'), 'guests', 2, 'fire', true,
  'lines', jsonb_build_array(jsonb_build_object('key', 'a', 'item_id', pg_temp.v('grill'), 'qty', 1)))))->>'id';
insert into mx select 'ob', (public.save_open_order(jsonb_build_object('branch_id', pg_temp.v('b'), 'table_id', pg_temp.v('t2'), 'guests', 3,
  'lines', jsonb_build_array(jsonb_build_object('key', 'a', 'item_id', pg_temp.v('lemon'), 'qty', 2), jsonb_build_object('key', 'z', 'item_id', pg_temp.v('grill'), 'qty', 1)))))->>'id';
do $$ begin
  assert pg_temp.fails(format('select public.move_open_order(%L, %L)', pg_temp.v('oa'), pg_temp.v('t2'))) like 'ZT422:This table already has an open order%', 'a taken table is not moved onto';
  assert (public.move_open_order(pg_temp.v('oa')::uuid, pg_temp.v('t3')::uuid))->>'label' = 'T3', 'the order moves to the free table and takes its name';
  assert pg_temp.fails(format('select public.merge_open_orders(%L, %L)', pg_temp.v('oa'), pg_temp.v('oa'))) like 'ZT422:%', 'an order is not merged into itself';
end $$;
reset role;
do $$ begin
  assert (select string_agg(distinct table_no || '/' || order_ref, ',') from kitchen_tickets where open_order_id = pg_temp.v('oa')::uuid) = 'T3/T3', 'the kitchen screen shows the new table';
  assert (select reason from audit_log where tenant_id = pg_temp.t() and action = 'order.move') = 'T1 → T3', 'the move is on record';
end $$;
set role authenticated;
select pg_temp.as_user('C');
select public.merge_open_orders(pg_temp.v('oa')::uuid, pg_temp.v('ob')::uuid);
reset role;
do $$ declare o open_orders%rowtype; begin
  select * into o from open_orders where id = pg_temp.v('ob')::uuid;
  assert jsonb_array_length(o.lines) = 3 and o.guests = 5, 'the lines and the guests of both tables are on one order';
  assert (select count(distinct x->>'key') from jsonb_array_elements(o.lines) x) = 3, 'no two lines share a key after the merge';
  assert (select count(*) from jsonb_array_elements(o.lines) x where (x->>'fired')::boolean) = 1, 'what was already sent to the kitchen stays sent';
  assert (select status || '/' || jsonb_array_length(lines) from open_orders where id = pg_temp.v('oa')::uuid) = 'closed/0', 'the order that was merged away is closed and empty';
  assert (select string_agg(distinct table_no, ',') from kitchen_tickets where open_order_id = o.id) = 'T2', 'its kitchen tickets follow to the other table';
  assert exists (select 1 from audit_log where tenant_id = pg_temp.t() and action = 'order.merge' and reason = 'T3 + T2'), 'the merge is on record';
end $$;
-- the merged order is paid as one, with its service charge: 10.000 + 4.000 + 10.000 = 24.000, charge 2.400
set role authenticated;
select pg_temp.as_user('C');
select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('grill'), 'qty', 2), jsonb_build_object('item_id', pg_temp.v('lemon'), 'qty', 2), pg_temp.svc(2400)),
  '[{"tender":"card","amount":26400}]', jsonb_build_object('open_order_id', pg_temp.v('ob')));
-- somebody from another business cannot touch the orders
select pg_temp.as_user('X');
do $$ begin
  assert pg_temp.fails(format('select public.move_open_order(%L, %L)', pg_temp.v('ob'), pg_temp.v('t1'))) like '42501%', 'an outsider cannot move an order';
end $$;
reset role;
do $$ begin assert (select status from open_orders where id = pg_temp.v('ob')::uuid) = 'closed', 'the merged table is paid and closed'; end $$;

-- ================================================================ all the data in one download
set role authenticated;
select pg_temp.as_user('M');
do $$ begin
  assert pg_temp.fails('select public.data_export_plan(pg_temp.t())') like '42501:only the owner%', 'a manager cannot ask for everything';
end $$;
select pg_temp.as_user('O');
do $$ declare v jsonb := public.data_export_plan(pg_temp.t()); begin
  assert (select count(*) from jsonb_array_elements(v) x where x->>'table' in ('sales', 'sale_lines', 'items', 'customers', 'journal_lines', 'audit_log', 'tenants', 'sale_tips')) = 8, 'the list has the records of the business';
  assert not exists (select 1 from jsonb_array_elements(v) x where x->>'table' in ('api_keys', 'webhook_endpoints', 'member_pins', 'client_errors', 'mfa_recovery_codes')), 'and no keys, secrets or operator lists';
  assert not exists (select 1 from jsonb_array_elements(v) x where jsonb_array_length(x->'key') = 0), 'every table has a key to read it in order: ' || coalesce((select string_agg(x->>'table', ',') from jsonb_array_elements(v) x where jsonb_array_length(x->'key') = 0), '');
end $$;
reset role;
do $$ begin
  assert (select count(*) from audit_log where tenant_id = pg_temp.t() and action = 'data.export' and user_id = pg_temp.v('O')::uuid) = 1, 'the download is on record, with who asked';
end $$;

-- ================================================================ two-step sign-in
-- the manager switches it on: from then on a password alone (aal1) opens nothing
insert into auth.mfa_factors(user_id, status) values (pg_temp.v('M')::uuid, 'verified');
-- rows that are the manager's own: attendance, and a delivery to drive
insert into attendance(tenant_id, branch_id, user_id) select pg_temp.t(), (select id from branches where tenant_id = pg_temp.t() order by code limit 1), pg_temp.v('M')::uuid;
insert into deliveries(tenant_id, branch_id, sale_id, driver_id, address)
  select tenant_id, branch_id, id, pg_temp.v('M')::uuid, 'Block 4' from sales where tenant_id = pg_temp.t() order by created_at limit 1;
set role authenticated;
select pg_temp.as_user('M');
do $$ declare r record; n bigint; seen text := '';
begin
  -- every table of the business, one by one: nothing comes back
  for r in select c.relname as table_name from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and has_table_privilege('authenticated', c.oid, 'select') loop
    execute format('select count(*) from public.%I', r.table_name) into n;
    if n > 0 then seen := seen || r.table_name || ' '; end if;
  end loop;
  assert seen = '', 'with only the password no table of the business answers: ' || seen;
  assert pg_temp.fails(format('select public.set_my_pin(%L, %L)', pg_temp.t(), '4321')) like '42501%', 'the approval PIN cannot be changed';
  assert pg_temp.fails($q$select public.create_tenant('{"name":"X","country_code":"KW"}')$q$) like '42501%', 'and no business can be opened';
end $$;
do $$ begin
  assert not public.is_member(pg_temp.t()) and public.my_role(pg_temp.t()) is null, 'with only the password, the manager is not a member yet';
  assert (select count(*) from sales) = 0 and (select count(*) from memberships) = 0 and (select count(*) from tenants) = 0, 'and reads nothing';
  assert pg_temp.fails(format($q$select pg_temp.sell(jsonb_build_array(jsonb_build_object('item_id', %L, 'qty', 1)), '[{"tender":"card","amount":2000}]')$q$, pg_temp.v('lemon'))) like '42501%', 'and sells nothing';
  assert pg_temp.fails('select public.mfa_new_recovery_codes()') like 'ZT422%', 'recovery codes are made only after the second step';
end $$;
-- after the second step (aal2) everything is back
select set_config('request.jwt.claims', '{"aal":"aal2"}', false);
do $$ begin
  assert (select count(*) from attendance) = 1 and (select count(*) from deliveries where driver_id = auth.uid()) = 1, 'own attendance and own deliveries are back';
  perform public.set_my_pin(pg_temp.t(), '4321');
end $$;
do $$ declare v text[]; begin
  assert public.is_member(pg_temp.t()) and public.my_role(pg_temp.t()) = 'manager', 'after the second step the manager is a member again';
  assert (select count(*) from sales) > 0, 'and reads the sales';
  v := public.mfa_new_recovery_codes();
  assert array_length(v, 1) = 8 and v[1] ~ '^[A-Z2-9]{5}-[A-Z2-9]{5}$', 'eight recovery codes, shown once';
  insert into mx values ('code', v[3]);
end $$;
-- others are not touched by it
select pg_temp.as_user('C');
do $$ begin
  assert public.is_member(pg_temp.t()), 'someone without two-step sign-in works as before';
  assert pg_temp.fails('select public.reset_member_mfa(pg_temp.t(), ''' || pg_temp.v('M') || ''')') like '42501%', 'a cashier cannot switch it off for the manager';
  assert (select count(*) from public.members_mfa(pg_temp.t())) = 0, 'and does not see who has it';
end $$;
select pg_temp.as_user('O');
do $$ begin
  assert (select array_agg(x) from public.members_mfa(pg_temp.t()) x) = array[pg_temp.v('M')::uuid], 'the owner sees who has it on';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from mfa_recovery_codes where code_hash !~ '^\$2'), 'the codes are kept hashed';
end $$;
-- lost phone: wrong codes are counted, the right one switches two-step sign-in off, once
set role authenticated;
select pg_temp.as_user('M');
do $$ begin
  assert not public.mfa_recover('AAAAA-AAAAA'), 'a wrong code does nothing';
  assert public.mfa_recover(lower(pg_temp.v('code'))), 'a recovery code, typed in any case, switches it off';
  assert public.is_member(pg_temp.t()), 'and the password opens the business again';
  assert not public.mfa_recover(pg_temp.v('code')), 'the code does not work twice';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from auth.mfa_factors where user_id = pg_temp.v('M')::uuid), 'the second step is gone for that person';
  assert not exists (select 1 from mfa_recovery_codes where user_id = pg_temp.v('M')::uuid), 'with the other codes';
  assert exists (select 1 from audit_log where tenant_id = pg_temp.t() and action = 'staff.mfa_off' and reason = 'recovery code used'), 'and it is on record';
end $$;
-- five wrong tries, then even the right code waits
insert into auth.mfa_factors(user_id, status) values (pg_temp.v('C')::uuid, 'verified');
insert into mfa_recovery_codes(user_id, code_hash) values (pg_temp.v('C')::uuid, extensions.crypt('ABCDE23456', extensions.gen_salt('bf', 4)));
set role authenticated;
select pg_temp.as_user('C');
do $$ begin
  for i in 1..5 loop assert not public.mfa_recover('ZZZZZ-ZZZZ' || i), 'wrong try ' || i; end loop;
  assert not public.mfa_recover('ABCDE-23456'), 'after five wrong tries the right code waits too';
end $$;
reset role;
delete from mfa_recovery_tries where user_id = pg_temp.v('C')::uuid;
-- the owner switches it off for the cashier who lost everything; not for someone who also belongs elsewhere
set role authenticated;
select pg_temp.as_user('O');
select public.reset_member_mfa(pg_temp.t(), pg_temp.v('C')::uuid);
reset role;
do $$ begin
  assert not exists (select 1 from auth.mfa_factors where user_id = pg_temp.v('C')::uuid), 'the owner switched it off for the cashier';
  assert exists (select 1 from audit_log where tenant_id = pg_temp.t() and action = 'staff.mfa_off' and reason = 'switched off by a manager' and user_id = pg_temp.v('O')::uuid), 'on record, with who did it';
end $$;
set role authenticated;
select pg_temp.as_user('X');
insert into mx values ('other', public.create_tenant('{"name":"Elsewhere","country_code":"KW","business_profile":"cafe","pin":"1234"}')::text);
reset role;
insert into memberships(tenant_id, user_id, role, display_name) values (pg_temp.v('other')::uuid, pg_temp.v('C')::uuid, 'cashier', 'Ali');
insert into auth.mfa_factors(user_id, status) values (pg_temp.v('C')::uuid, 'verified');
set role authenticated;
select pg_temp.as_user('X');
do $$ begin
  assert pg_temp.fails('select public.reset_member_mfa(''' || pg_temp.v('other') || ''', ''' || pg_temp.v('C') || ''')') like 'ZT422:this person also belongs to another business%',
         'one business cannot weaken the sign-in of someone who also works in another';
end $$;
reset role;

\o
\echo SERVICE CHARGE, TIPS, TABLES, DATA DOWNLOAD AND TWO-STEP SIGN-IN: ALL PASSED
