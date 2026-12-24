-- Ways to lose money that must stay closed: cash outside a shift, credit from nothing, refunds in small pieces, unpaid links,
-- items outside the catalogue, a colleague's purchase order, the drawer and the ledger drifting apart, and offline sales.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null
create temp table c(k text primary key, v text);
grant all on c to authenticated, anon, service_role;
insert into c values ('O','ac000000-0000-0000-0000-00000000000a'),('M','ac000000-0000-0000-0000-00000000000b'),('C','ac000000-0000-0000-0000-00000000000c'),('D','ac000000-0000-0000-0000-00000000000d'),
                     ('A','ac000000-0000-0000-0000-00000000000e'),('P','ac000000-0000-0000-0000-00000000000f');
create or replace function pg_temp.v(k text) returns uuid language sql as $$ select v::uuid from c where c.k = $1 $$;
create or replace function pg_temp.as_user(k text) returns void language sql as $$ select set_config('request.jwt.claim.sub', (select v from c where c.k = $1), false) $$;
create or replace function pg_temp.fails(q text) returns text language plpgsql as $$
begin execute q; return 'passed'; exception when others then return sqlstate || ':' || sqlerrm; end $$;
-- a sale with the caller's shift; extra keys win
create or replace function pg_temp.sell(p jsonb) returns jsonb language sql as $$
  select public.complete_sale(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'client_id', gen_random_uuid()) || p) $$;
create or replace function pg_temp.li(i text, q numeric, p bigint default null) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('item_id', pg_temp.v(i), 'qty', q, 'unit_price', p))) $$;
create or replace function pg_temp.pay(t text, a bigint) returns jsonb language sql as $$ select jsonb_build_array(jsonb_build_object('tender', t, 'amount', a)) $$;
create or replace function pg_temp.back(s jsonb, q numeric, p_shift uuid, p jsonb default '{}') returns jsonb language sql as $$
  select public.refund_sale(jsonb_build_object('sale_id', s->>'id', 'client_id', gen_random_uuid(), 'tender', 'cash', 'reason', 'Changed mind', 'shift_id', p_shift,
    'lines', jsonb_build_array(jsonb_build_object('line_id', s->'lines'->0->>'id', 'qty', q))) || p) $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;

set role authenticated;
select pg_temp.as_user('O');
insert into c values ('t', public.create_tenant('{"name":"Rules","country_code":"SA","business_profile":"cafe","pin":"9999"}')::text);
reset role;
insert into c select 'b', id::text from branches where tenant_id = pg_temp.v('t');
update tenants set features = (select jsonb_object_agg(key, true) from feature_modules where built) where id = pg_temp.v('t');
insert into memberships(tenant_id, user_id, role, display_name) values (pg_temp.v('t'), pg_temp.v('M'), 'manager', 'M'), (pg_temp.v('t'), pg_temp.v('C'), 'cashier', 'C'),
  (pg_temp.v('t'), pg_temp.v('D'), 'cashier', 'D'), (pg_temp.v('t'), pg_temp.v('A'), 'accountant', 'A'), (pg_temp.v('t'), pg_temp.v('P'), 'purchasing', 'P');
insert into items(tenant_id, name, price, cost) values (pg_temp.v('t'), 'Latte', 1150, 400), (pg_temp.v('t'), 'Cake', 3450, 1000), (pg_temp.v('t'), 'Cookie', 500, 100);
insert into c select lower(name), id::text from items where tenant_id = pg_temp.v('t');
insert into customers(tenant_id, name, credit_limit) values (pg_temp.v('t'), 'Office', 100000), (pg_temp.v('t'), 'Walkin', 0);
insert into c select lower(name), id::text from customers where tenant_id = pg_temp.v('t');
insert into suppliers(tenant_id, name) values (pg_temp.v('t'), 'Beans');
insert into c select 'sup', id::text from suppliers where tenant_id = pg_temp.v('t');
insert into c select 'acc_' || system_key, id::text from accounts where tenant_id = pg_temp.v('t') and system_key is not null;
insert into delivery_zones(tenant_id, name, fee, min_order) values (pg_temp.v('t'), 'Near', 500, 0);
insert into c select 'zone', id::text from delivery_zones where tenant_id = pg_temp.v('t');

-- ================================================================ 1. cash moves only inside the caller's own open shift
set role authenticated;
select pg_temp.as_user('D');
insert into c values ('shD', public.open_shift(pg_temp.v('b'), 0)::text);
select pg_temp.as_user('C');
do $$ declare s jsonb; begin
  assert pg_temp.fails($q$select pg_temp.sell(jsonb_build_object('lines', pg_temp.li('latte',1), 'payments', pg_temp.pay('cash',1150)))$q$) = 'ZT428:SHIFT_REQUIRED', 'a cash sale needs a shift';
  assert pg_temp.fails($q$select pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('shD'), 'lines', pg_temp.li('latte',1), 'payments', pg_temp.pay('cash',1150)))$q$) = 'ZT428:SHIFT_REQUIRED', 'and not a colleague''s';
  s := pg_temp.sell(jsonb_build_object('lines', pg_temp.li('cookie',1), 'payments', pg_temp.pay('card',500)));
  assert pg_temp.fails(format('select pg_temp.back(%L, 1, null)', s)) = 'ZT428:SHIFT_REQUIRED', 'a cash refund needs a shift';
  s := pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('office'), 'lines', pg_temp.li('latte',1), 'payments', pg_temp.pay('on_account',1150)));
  assert pg_temp.fails(format($q$select public.receive_payment(%L, 'cash', 1150)$q$, s->>'id')) = 'ZT428:SHIFT_REQUIRED', 'a cash collection needs a shift';
  assert pg_temp.fails($q$select public.settle_driver_cash(pg_temp.v('b'), pg_temp.v('D'), null)$q$) = 'ZT428:SHIFT_REQUIRED', 'driver cash needs a shift';
end $$;
insert into c values ('sh', public.open_shift(pg_temp.v('b'), 0)::text);

-- ================================================================ 3. credit must exist
do $$ declare s jsonb; r jsonb; begin
  s := pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('office'), 'lines', pg_temp.li('cake',2), 'payments', pg_temp.pay('on_account',6900)));
  assert pg_temp.fails(format($q$select public.receive_payment(%L, 'store_credit', 6900)$q$, s->>'id')) = 'ZT422:not enough store credit', 'store credit from nothing';
  assert pg_temp.fails(format($q$select public.receive_payment(%L, 'gift_card', 6900)$q$, s->>'id')) like 'ZT422:%', 'a gift card is not taken without its code';
  -- real credit: a cake returned to store credit pays 3.450 once
  r := pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('office'), 'shift_id', pg_temp.v('sh'), 'lines', pg_temp.li('cookie',2), 'payments', pg_temp.pay('cash',1000)));
  perform pg_temp.back(r, 2, null, '{"tender":"store_credit"}');
  assert public.customer_store_credit(pg_temp.v('office')) = 1000, 'credit on file';
  perform public.receive_payment((s->>'id')::uuid, 'store_credit', 1000);
  assert public.customer_store_credit(pg_temp.v('office')) = 0, 'and used up';
  assert pg_temp.fails(format($q$select public.receive_payment(%L, 'store_credit', 1)$q$, s->>'id')) = 'ZT422:not enough store credit', 'not twice';
  -- an exchange credit only inside an exchange
  assert pg_temp.fails($q$select pg_temp.sell(jsonb_build_object('lines', pg_temp.li('cake',1), 'payments', pg_temp.pay('exchange',3450)))$q$) = 'ZT422:an exchange credit needs the returned items', 'goods on an exchange that never was';
end $$;
-- an exchange pays its difference once, however often it is sent
do $$ declare s jsonb; x jsonb; r1 jsonb; r2 jsonb; begin
  s := pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('sh'), 'lines', pg_temp.li('latte',1), 'payments', pg_temp.pay('cash',1150)));
  x := jsonb_build_object(
    'refund', jsonb_build_object('approver_pin', '9999', 'sale_id', s->>'id', 'client_id', gen_random_uuid(), 'reason', 'Exchange', 'shift_id', pg_temp.v('sh'), 'lines', jsonb_build_array(jsonb_build_object('line_id', s->'lines'->0->>'id', 'qty', 1))),
    'sale', jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'client_id', gen_random_uuid(), 'shift_id', pg_temp.v('sh'), 'lines', pg_temp.li('cookie',1), 'payments', pg_temp.pay('exchange',500)));
  r1 := public.exchange_sale(x); r2 := public.exchange_sale(x);
  assert (r1->>'cash_back')::bigint = 650 and r2 = r1, 'the same exchange again returns the same answer: ' || r2::text;
  assert (select count(*) from cash_moves where counter = 'exchange' and tenant_id = pg_temp.v('t')) = 1, 'paid out once';
  assert pg_temp.fails(format('select public.exchange_sale(%L)', x || jsonb_build_object('sale', (x->'sale') || jsonb_build_object('client_id', gen_random_uuid())))) = 'ZT422:this return was already used', 'one return, one exchange';
  assert pg_temp.fails($q$select pg_temp.sell(jsonb_build_object('lines', pg_temp.li('cookie',1), 'payments', pg_temp.pay('exchange',500)))$q$) like 'ZT422:an exchange credit%', 'nothing is left over';
end $$;

-- ================================================================ 4. refunds of one invoice add up (cashier limit 10.00)
do $$ declare s jsonb; begin
  s := pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('sh'), 'lines', pg_temp.li('cookie',10), 'payments', pg_temp.pay('cash',5000)));
  perform pg_temp.back(s, 1, pg_temp.v('sh')); perform pg_temp.back(s, 1, pg_temp.v('sh'));
  assert pg_temp.fails(format('select pg_temp.back(%L, 1, pg_temp.v(''sh''))', s)) = 'ZT401:APPROVAL_REQUIRED:sale.refund', 'the third 5.00 needs approval';
  perform pg_temp.back(s, 1, pg_temp.v('sh'), '{"approver_pin":"9999"}');
end $$;

-- ================================================================ 5. payment links
do $$ declare s jsonb; tok text; begin
  assert pg_temp.fails($q$select pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('walkin'), 'lines', pg_temp.li('cake',1), 'payments', pg_temp.pay('payment_link',3450)))$q$) = 'ZT401:APPROVAL_REQUIRED:sale.over_credit', 'goods on an unpaid link are credit';
  s := pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('walkin'), 'approver_pin', '9999', 'lines', pg_temp.li('cake',1), 'payments', pg_temp.pay('payment_link',3450)));
  perform pg_temp.back(s, 1, null, '{"tender":"on_account","cancel":true,"approver_pin":"9999"}');
  select token into tok from payment_links where sale_id = (s->>'id')::uuid;
  assert (select status from payment_links where token = tok) = 'cancelled', 'the link goes with its invoice';
  insert into c values ('late', tok);
  -- 2 cakes on a link; one collected in cash: a link for both would take the money twice
  s := pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('walkin'), 'approver_pin', '9999', 'lines', pg_temp.li('cake',2), 'payments', pg_temp.pay('payment_link',6900)));
  perform public.receive_payment((s->>'id')::uuid, 'cash', 3450, null, pg_temp.v('sh'));
  assert (select status from payment_links where sale_id = (s->>'id')::uuid) = 'cancelled', 'a link never asks for more than is owed';
  perform public.create_payment_link((s->>'id')::uuid, 3450);
end $$;
reset role;
set role service_role;
do $$ declare r jsonb; begin
  r := public.mark_payment_link_paid((select v from c where k = 'late'), 'GW-1');
  assert (r->>'late')::boolean, 'money on a withdrawn link is flagged';
  perform public.mark_payment_link_paid((select v from c where k = 'late'), 'GW-1');
end $$;
reset role;
do $$ begin
  assert (select count(*) from audit_log where action = 'payment_link.late' and tenant_id = pg_temp.v('t')) = 1, 'and on the exceptions report, once';
end $$;

-- ================================================================ 6. outside the catalogue
set role authenticated;
select pg_temp.as_user('C');
do $$ declare s jsonb; begin
  assert pg_temp.fails($q$select pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('sh'), 'lines', '[{"name":"Latte","qty":1,"unit_price":1}]'::jsonb, 'payments', pg_temp.pay('cash',1)))$q$) = 'ZT401:APPROVAL_REQUIRED:sale.open_item', 'a typed item needs approval';
  s := pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('sh'), 'lines', pg_temp.li('latte',1) || '[]'::jsonb, 'payments', pg_temp.pay('cash',1150)));
  s := pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('sh'), 'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('latte'), 'name', 'Cake', 'qty', 1)), 'payments', pg_temp.pay('cash',1150)));
  assert s->'lines'->0->>'name' = 'Latte', 'the invoice says what was sold';
  -- the delivery fee of the chosen zone is not an open item; another amount is
  perform pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('sh'), 'delivery', jsonb_build_object('address', 'Block 1', 'zone_id', pg_temp.v('zone')),
    'lines', pg_temp.li('latte',1) || '[{"name":"Delivery fee","qty":1,"unit_price":500}]'::jsonb, 'payments', pg_temp.pay('cash',1650)));
  assert pg_temp.fails($q$select pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('sh'), 'delivery', jsonb_build_object('address', 'Block 1', 'zone_id', pg_temp.v('zone')),
    'lines', pg_temp.li('latte',1) || '[{"name":"Delivery fee","qty":1,"unit_price":100}]'::jsonb, 'payments', pg_temp.pay('cash',1250)))$q$) like 'ZT401:%open_item', 'not any amount';
end $$;

-- ================================================================ 7. purchase orders
select pg_temp.as_user('P');
insert into c select 'po', public.save_po(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'supplier_id', pg_temp.v('sup'), 'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('latte'), 'qty', 1, 'unit_cost', 400))))::text;
select pg_temp.as_user('M');
do $$ begin
  assert pg_temp.fails($q$select public.save_po(jsonb_build_object('id', pg_temp.v('po'), 'tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'supplier_id', pg_temp.v('sup'), 'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('latte'), 'qty', 100, 'unit_cost', 400))))$q$)
    like 'ZT422:only the person who prepared%', 'an approver does not rewrite the order';
end $$;

-- ================================================================ 2. the drawer and the ledger stay together
insert into c values ('shM', public.open_shift(pg_temp.v('b'), 10000)::text);
do $$ declare x uuid; a bigint; begin
  assert pg_temp.fails($q$select public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_general'), 'description', 'Too much', 'amount', 10001, 'paid_from', 'cash'))$q$)
    = 'ZT422:there is not that much cash in the drawer', 'no more than the drawer holds';
  assert pg_temp.fails($q$select public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_general'), 'description', 'Old', 'amount', 1, 'paid_from', 'cash', 'entry_date', current_date - 3))$q$)
    like 'ZT422:the drawer pays today%', 'the drawer has no yesterday';
  x := public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_general'), 'description', 'Cleaning', 'amount', 2000, 'vat', 300, 'paid_from', 'cash'));
  a := (public.shift_summary(pg_temp.v('shM'))->>'expected_cash')::bigint;
  assert a = 7700, 'the drawer should hold 23.00 less, got ' || a;
  perform public.void_expense(x, 'Entered twice');
  assert (public.shift_summary(pg_temp.v('shM'))->>'expected_cash')::bigint = 10000, 'and has it back after the void';
end $$;
select pg_temp.as_user('A');
do $$ begin
  assert pg_temp.fails($q$select public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_general'), 'description', 'X', 'amount', 100, 'paid_from', 'cash'))$q$)
    like 'ZT428:to pay from the drawer%', 'without a shift there is no drawer';
  perform public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_general'), 'description', 'Paper', 'amount', 100, 'paid_from', 'cash_safe', 'entry_date', current_date - 3));
  perform public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_general'), 'description', 'Bill', 'amount', 5000, 'paid_from', 'ap', 'supplier_id', pg_temp.v('sup')));
  perform public.pay_supplier(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'supplier_id', pg_temp.v('sup'), 'amount', 2000, 'paid_from', 'cash_safe'));
end $$;
select pg_temp.as_user('O');
insert into c values ('shO', public.open_shift(pg_temp.v('b'), 5000)::text);
do $$ begin
  perform public.pay_supplier(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'supplier_id', pg_temp.v('sup'), 'amount', 3000, 'paid_from', 'cash'));
  assert (public.shift_summary(pg_temp.v('shO'))->>'expected_cash')::bigint = 2000, 'a supplier paid from the drawer lowers it';
end $$;

-- ================================================================ 8. sales made without internet
reset role;
-- the latte went from 11.50 to 12.65 while the device was offline
update items set price = 1265 where id = pg_temp.v('latte');
set role authenticated;
select pg_temp.as_user('C');
do $$ declare s jsonb; off jsonb := jsonb_build_object('offline', true, 'shift_id', pg_temp.v('sh'), 'device_created_at', now() - interval '30 hours', 'catalog_at', now() - interval '31 hours'); begin
  s := pg_temp.sell(off || jsonb_build_object('client_id', 'acacacac-0000-0000-0000-000000000001', 'lines', pg_temp.li('latte',1,1150), 'payments', pg_temp.pay('cash',1150)));
  assert (s->>'total')::bigint = 1150 and (s->>'discount_total')::bigint = 0, 'the old price is not a discount';
  assert abs(extract(epoch from now() - interval '30 hours' - (s->>'created_at')::timestamptz)) < 5 and s->>'synced_at' is not null, 'it keeps the time it was made';
  assert (s->'payments'->0->>'created_at')::timestamptz < now() - interval '29 hours', 'its money too';
  assert pg_temp.sell(off || jsonb_build_object('client_id', 'acacacac-0000-0000-0000-000000000001', 'lines', pg_temp.li('latte',1,1150), 'payments', pg_temp.pay('cash',1150)))->>'id' = s->>'id', 'sent twice, sold once';
  assert pg_temp.fails(format('select pg_temp.sell(%L)', off || jsonb_build_object('lines', pg_temp.li('latte',1,900), 'payments', pg_temp.pay('cash',900)))) like 'ZT401:%', 'a price it never had needs approval';
  assert pg_temp.fails($q$select pg_temp.sell(jsonb_build_object('shift_id', pg_temp.v('sh'), 'lines', pg_temp.li('latte',1,1150), 'payments', pg_temp.pay('cash',1150)))$q$) like 'ZT401:%', 'online the old price is a change of price';
  -- an online sale cannot be dated by the device
  s := pg_temp.sell(jsonb_build_object('device_created_at', now() - interval '3 days', 'lines', pg_temp.li('cookie',1), 'payments', pg_temp.pay('card',500)));
  assert (s->>'created_at')::timestamptz > now() - interval '1 minute', 'online the server''s clock counts';
end $$;
-- the shift closed before the sale could sync: kept outside the shift and flagged
select public.close_shift(pg_temp.v('sh'), 0);
do $$ declare s jsonb; begin
  s := pg_temp.sell(jsonb_build_object('offline', true, 'shift_id', pg_temp.v('sh'), 'device_created_at', now() - interval '1 hour', 'lines', pg_temp.li('cookie',1), 'payments', pg_temp.pay('cash',500)));
  assert s->>'shift_id' is null, 'a closed shift stays as it was counted';
  assert pg_temp.fails($q$select public.discard_offline_sale(pg_temp.v('b'), gen_random_uuid(), 500, 'Test')$q$) like 'ZT401:%', 'a cashier cannot throw a waiting sale away';
end $$;
select pg_temp.as_user('M');
select public.discard_offline_sale(pg_temp.v('b'), 'acacacac-0000-0000-0000-00000000dead', 500, 'Entered again by hand');
reset role;
do $$ begin
  assert (select count(*) from audit_log where tenant_id = pg_temp.v('t') and action in ('sale.no_shift','sale.old_price','sale.offline_discard')) = 3, 'late, old price and discarded are on record';
  assert (select e.entry_date from journal_entries e join sales s on s.id = e.source_id and e.source_type = 'sale' where s.client_id = 'acacacac-0000-0000-0000-000000000001')
       = (select (created_at at time zone 'Asia/Riyadh')::date from sales where client_id = 'acacacac-0000-0000-0000-000000000001'), 'posted on the day it was sold';
  assert (select sum(debit) = sum(credit) from journal_lines where tenant_id = pg_temp.v('t')), 'ledger balanced';
  assert (select coalesce(sum(jl.debit - jl.credit), 0) from journal_lines jl join accounts a on a.id = jl.account_id where a.system_key = 'exchange_clearing' and jl.tenant_id = pg_temp.v('t')) = 0, 'no exchange left open';
end $$;

-- ================================================================ 9. no function reads the date in Greenwich
do $$ declare f text; begin
  select string_agg(proname, ', ') into f from pg_proc where pronamespace = 'public'::regnamespace and prosrc ~ '\mcurrent_date\M' and proname not in ('log_client_error', 'load_demo_data');
  assert f is null, 'these still use the server''s day: ' || f;
end $$;
\o
select 'ALL SALE AND CASH RULE TESTS PASSED';
