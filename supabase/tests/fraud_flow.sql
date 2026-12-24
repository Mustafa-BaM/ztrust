-- Fraud test: replays the seven attacks that worked before 20261224000001_fraud_hardening.sql. Run with: supabase/tests/run.sh
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

create temp table fx(k text primary key, v text);
grant all on fx to authenticated, service_role;
insert into fx values ('O','f0000000-0000-0000-0000-00000000000a'),('M','f0000000-0000-0000-0000-00000000000b'),
  ('S','f0000000-0000-0000-0000-00000000000c'),('C','f0000000-0000-0000-0000-00000000000d'),('C2','f0000000-0000-0000-0000-00000000000e'),
  ('H','f0000000-0000-0000-0000-00000000000f'),('P','f0000000-0000-0000-0000-000000000010'),('W','f0000000-0000-0000-0000-000000000011'),
  ('BM','f0000000-0000-0000-0000-000000000012');
create or replace function pg_temp.v(k text) returns uuid language sql as $$ select v::uuid from fx where fx.k = $1 $$;
create or replace function pg_temp.as_user(k text) returns void language sql as
$$ select set_config('request.jwt.claim.sub', (select v from fx where fx.k = $1), false) $$;
-- a sale by the current user; p adds or overrides fields
create or replace function pg_temp.sell(p jsonb) returns jsonb language sql as
$$ select public.complete_sale(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'client_id', gen_random_uuid(),
     'shift_id', public.open_shift(pg_temp.v('b'), 0)) || p) $$;
create or replace function pg_temp.lines(item text, qty numeric, extra jsonb default '{}') returns jsonb language sql as
$$ select jsonb_build_array(jsonb_build_object('item_id', pg_temp.v(item), 'qty', qty) || extra) $$;
create or replace function pg_temp.pay(tender text, amount bigint) returns jsonb language sql as
$$ select jsonb_build_array(jsonb_build_object('tender', tender, 'amount', amount)) $$;

set role authenticated;
select pg_temp.as_user('O');
insert into fx values ('t', public.create_tenant('{"name":"Trust Cafe","country_code":"KW","business_type":"food","pin":"9999"}')::text);
reset role;
insert into fx select 'b', id::text from branches where tenant_id = pg_temp.v('t');
insert into branches(tenant_id, code, name) values (pg_temp.v('t'), 'B02', 'Second');
insert into fx select 'b2', id::text from branches where tenant_id = pg_temp.v('t') and code = 'B02';
insert into memberships(tenant_id, user_id, role, display_name, pin_hash)
select pg_temp.v('t'), pg_temp.v(k), role, k, case when pin is not null then extensions.crypt(pin, extensions.gen_salt('bf')) end
  from (values ('M','manager','1111'),('S','supervisor','3333'),('C','cashier','5555'),('C2','cashier',null),('H','hr',null),('P','purchasing','2222')) x(k, role, pin);
insert into memberships(tenant_id, user_id, role, display_name, branch_ids) values (pg_temp.v('t'), pg_temp.v('BM'), 'hr', 'Branch HR', array[pg_temp.v('b')]);
insert into items(tenant_id, name, price, cost) values (pg_temp.v('t'), 'Latte', 1500, 400), (pg_temp.v('t'), 'Cake', 3000, 1000);
insert into fx select lower(name), id::text from items where tenant_id = pg_temp.v('t');
set role authenticated;

-- ================================================================ 1. PINs
select pg_temp.as_user('C');
do $$ declare r jsonb; begin
  begin perform pin_hash from memberships; raise exception 'pin_hash must not be readable'; exception when insufficient_privilege then null; end;
  begin perform * from memberships;        raise exception 'select * must be refused';     exception when insufficient_privilege then null; end;
  begin perform 1 from memberships where pin_hash like '$2a$%'; raise exception 'pin_hash must not be filterable'; exception when insufficient_privilege then null; end;
  begin update memberships set pin_hash = null; raise exception 'pin_hash must not be writable'; exception when insufficient_privilege then null; end;
  begin perform * from pin_failures; raise exception 'pin_failures must be private'; exception when insufficient_privilege then null; end;
  begin perform public._complete_sale('{}'); raise exception 'inner function must be private'; exception when insufficient_privilege then null; end;
  assert (select count(*) from memberships where role = 'owner') = 1, 'colleagues are still listed';

  for i in 1..5 loop
    r := pg_temp.sell(jsonb_build_object('approver_pin', (1200 + i)::text, 'lines', pg_temp.lines('cake', 1, '{"discount":2900}'), 'payments', pg_temp.pay('cash', 100)));
    assert r->>'code' = 'ZT403' and r->>'message' = 'APPROVAL_DENIED:sale.discount', 'wrong PIN is refused: ' || r::text;
    assert current_setting('response.status') = '403', 'refusal reaches the client as an error';
  end loop;
  -- locked now, even with the right PIN, on every function that takes one
  r := pg_temp.sell(jsonb_build_object('approver_pin', '9999', 'lines', pg_temp.lines('cake', 1, '{"discount":2900}'), 'payments', pg_temp.pay('cash', 100)));
  assert r->>'code' = 'ZT429' and r->>'message' = 'PIN_LOCKED', 'locked after 5 wrong PINs: ' || r::text;
  assert public.log_drawer_open(pg_temp.v('b'), 'change', '9999')->>'code' = 'ZT429', 'drawer locked too';
  -- the till itself keeps working
  assert pg_temp.sell(jsonb_build_object('lines', pg_temp.lines('latte', 1), 'payments', pg_temp.pay('cash', 1500))) ? 'number', 'normal sales continue';
end $$;
select pg_temp.as_user('C2');
do $$ begin
  assert public.log_drawer_open(pg_temp.v('b'), 'change', '1111') = 'true', 'another cashier is not locked';
end $$;
reset role;
do $$ begin
  assert (select count(*) from audit_log where tenant_id = pg_temp.v('t') and action = 'approval.denied' and user_id = pg_temp.v('C')) = 5, 'every wrong PIN is audited';
  assert not exists (select 1 from sales where tenant_id = pg_temp.v('t') and total = 100), 'no discounted sale went through';
  update pin_failures set created_at = now() - interval '16 minutes' where user_id = pg_temp.v('C');
end $$;
set role authenticated;
select pg_temp.as_user('C');
do $$ begin
  assert public.log_drawer_open(pg_temp.v('b'), 'change', '9999') = 'true', 'unlocked after 15 minutes';
end $$;
reset role;
insert into pin_failures(tenant_id, user_id, created_at) select pg_temp.v('t'), pg_temp.v('C'), now() - interval '2 hours' from generate_series(1, 10);
set role authenticated;
do $$ begin
  assert public.log_drawer_open(pg_temp.v('b'), 'change', '9999')->>'code' = 'ZT429', '15 wrong PINs in a day lock for the day';
end $$;
reset role;
delete from pin_failures;
set role authenticated;

-- ================================================================ 2. staff
select pg_temp.as_user('H');
do $$ declare n int; begin
  update memberships set role = 'manager' where user_id = pg_temp.v('H'); get diagnostics n = row_count; assert n = 0, 'HR cannot change own role';
  update memberships set role = 'staff'   where user_id = pg_temp.v('O'); get diagnostics n = row_count; assert n = 0, 'HR cannot touch the owner';
  update memberships set role = 'staff'   where user_id = pg_temp.v('M'); get diagnostics n = row_count; assert n = 0, 'HR cannot touch a manager';
  delete from memberships where user_id = pg_temp.v('O');                 get diagnostics n = row_count; assert n = 0, 'HR cannot remove the owner';
  begin update memberships set role = 'manager' where user_id = pg_temp.v('C2'); raise exception 'HR cannot make a manager'; exception when insufficient_privilege then null; end;
  begin insert into memberships(tenant_id, user_id, role, display_name) values (pg_temp.v('t'), pg_temp.v('W'), 'cashier', 'x'); raise exception 'no direct insert'; exception when insufficient_privilege then null; end;
  begin perform public.add_member(pg_temp.v('t'), pg_temp.v('O'), 'staff', 'gone');  raise exception 'inviting the owner must fail'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.add_member(pg_temp.v('t'), pg_temp.v('W'), 'manager', 'x');   raise exception 'HR cannot invite a manager';   exception when insufficient_privilege then null; end;
  begin perform public.add_member(pg_temp.v('t'), pg_temp.v('W'), 'owner', 'x');     raise exception 'HR cannot invite an owner';    exception when insufficient_privilege then null; end;
  -- everyday HR work still goes through
  perform public.add_member(pg_temp.v('t'), pg_temp.v('W'), 'waiter', 'Wafa');
  update memberships set role = 'cashier' where user_id = pg_temp.v('W'); get diagnostics n = row_count; assert n = 1, 'HR moves a waiter to cashier';
  assert not exists (select 1 from public.assignable_roles(pg_temp.v('t')) r where r in ('owner','manager','accountant','hr')), 'sensitive roles are not offered to HR';
end $$;
select pg_temp.as_user('BM');
do $$ declare n int; begin
  update memberships set is_active = false where user_id = pg_temp.v('C2'); get diagnostics n = row_count; assert n = 0, 'branch HR cannot touch all-branch staff';
end $$;
select pg_temp.as_user('C');
do $$ declare n int; begin
  update memberships set role = 'manager'; get diagnostics n = row_count; assert n = 0, 'a cashier changes nobody';
  begin perform public.add_member(pg_temp.v('t'), gen_random_uuid(), 'cashier', 'x'); raise exception 'cashier cannot invite'; exception when insufficient_privilege then null; end;
end $$;
select pg_temp.as_user('O');
do $$ declare n int; begin
  update memberships set role = 'supervisor' where user_id = pg_temp.v('W'); get diagnostics n = row_count; assert n = 1, 'the owner gives any role';
end $$;
reset role;
do $$ begin
  begin update memberships set role = 'staff' where user_id = pg_temp.v('O'); raise exception 'last owner must be protected, even from the service role'; exception when raise_exception then
    assert sqlerrm like '%active owner%', sqlerrm; end;
  begin delete from memberships where user_id = pg_temp.v('O'); raise exception 'last owner must not be deleted'; exception when raise_exception then
    assert sqlerrm like '%active owner%', sqlerrm; end;
  assert (select count(*) from audit_log where tenant_id = pg_temp.v('t') and action = 'staff.change' and entity_id = pg_temp.v('W')) = 2, 'role changes are audited';
end $$;
set role authenticated;

-- ================================================================ 3. credit limits
select pg_temp.as_user('C');
do $$ begin
  begin insert into customers(tenant_id, name, credit_limit) values (pg_temp.v('t'), 'Friend', 999999999); raise exception 'cashier cannot grant credit'; exception when insufficient_privilege then null; end;
  insert into customers(tenant_id, name, phone) values (pg_temp.v('t'), 'Walk', '+96550000001');
  begin perform pg_temp.sell(jsonb_build_object('customer_id', (select id from customers where name = 'Walk'), 'lines', pg_temp.lines('cake', 1), 'payments', pg_temp.pay('on_account', 3000)));
    raise exception 'no credit without a limit'; exception when sqlstate 'ZT401' then null; end;
end $$;

-- ================================================================ 4. store credit
select pg_temp.as_user('M');
insert into customers(tenant_id, name, credit_limit) values (pg_temp.v('t'), 'Office', 100000);
select pg_temp.as_user('C');
insert into fx select 'cu', id::text from customers where name = 'Office' and tenant_id = pg_temp.v('t');
insert into fx select 'debt', pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('cu'), 'lines', pg_temp.lines('cake', 10), 'payments', pg_temp.pay('on_account', 30000)))->>'id';
do $$ begin
  begin perform public.receive_payment(pg_temp.v('debt'), 'store_credit', 30000); raise exception 'no store credit to spend'; exception when sqlstate 'ZT422' then null; end;
  assert public.customer_balance(pg_temp.v('cu')) = 30000, 'the debt is still there';
end $$;
-- real store credit: a cash sale refunded to credit, then used once
insert into fx select 'sc', pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('cu'), 'lines', pg_temp.lines('cake', 2), 'payments', pg_temp.pay('cash', 6000)))->>'id';
do $$ begin
  assert public.refund_sale(jsonb_build_object('sale_id', pg_temp.v('sc'), 'client_id', gen_random_uuid(), 'tender', 'store_credit', 'reason', 'returned')) ? 'number', 'refund to credit';
  assert public.customer_store_credit(pg_temp.v('cu')) = 6000, 'credit 6.000';
  perform public.receive_payment(pg_temp.v('debt'), 'store_credit', 6000);
  assert public.customer_store_credit(pg_temp.v('cu')) = 0, 'credit is used up, not just checked: ' || public.customer_store_credit(pg_temp.v('cu'));
  assert public.customer_balance(pg_temp.v('cu')) = 24000, 'the debt went down by the same amount';
  begin perform public.receive_payment(pg_temp.v('debt'), 'store_credit', 1000); raise exception 'credit cannot be spent twice'; exception when sqlstate 'ZT422' then null; end;
end $$;

-- ================================================================ 5. split refunds (cashier limit 10.000)
insert into fx select 'big', pg_temp.sell(jsonb_build_object('lines', pg_temp.lines('cake', 15), 'payments', pg_temp.pay('cash', 45000)))->>'id';
create or replace function pg_temp.back(qty numeric, pin text default null) returns jsonb language sql as
$$ select public.refund_sale(jsonb_build_object('sale_id', pg_temp.v('big'), 'client_id', gen_random_uuid(), 'tender', 'cash', 'reason', 'x', 'approver_pin', pin, 'shift_id', public.open_shift(pg_temp.v('b'), 0),
     'lines', jsonb_build_array(jsonb_build_object('line_id', (select id from sale_lines where sale_id = pg_temp.v('big')), 'qty', qty)))) $$;
do $$ begin
  assert pg_temp.back(3) ? 'number', '9.000 is within the limit';
  begin perform pg_temp.back(1); raise exception '12.000 in total must need approval'; exception when sqlstate 'ZT401' then null; end;
  assert pg_temp.back(1, '3333') ? 'number', 'supervisor (50.000) approves';
  assert (select refunded_total from sales where id = pg_temp.v('big')) = 12000, 'only approved refunds went through';
end $$;

-- ================================================================ 6. open items
do $$ declare r jsonb; begin
  begin perform pg_temp.sell('{"lines":[{"name":"Latte","qty":1,"unit_price":1}],"payments":[{"tender":"cash","amount":1}]}'); raise exception 'open item must need approval';
  exception when sqlstate 'ZT401' then assert sqlerrm = 'APPROVAL_REQUIRED:sale.open_item', sqlerrm; end;
  begin perform pg_temp.sell('{"lines":[{"item_id":"","name":"Latte","qty":1,"unit_price":1}],"payments":[{"tender":"cash","amount":1}]}'); raise exception 'empty item_id is an open item too';
  exception when sqlstate 'ZT401' then null; end;
  r := pg_temp.sell('{"approver_pin":"3333","lines":[{"name":"Gift wrap","qty":1,"unit_price":500}],"payments":[{"tender":"cash","amount":500}]}');
  assert r ? 'number', 'approved open item: ' || r::text;
  insert into fx values ('open', r->>'id');
  -- a cheap product cannot be printed under another name
  r := pg_temp.sell(jsonb_build_object('lines', pg_temp.lines('latte', 1, '{"name":"Cake"}'), 'payments', pg_temp.pay('cash', 1500)));
  assert r->'lines'->0->>'name' = 'Latte', 'catalogue name wins';
end $$;
reset role;
do $$ begin
  assert exists (select 1 from audit_log where entity_id = pg_temp.v('open') and action = 'sale.open_item' and amount = 500 and approved_by = pg_temp.v('S') and reason = 'Gift wrap'), 'open item is audited with its approver';
  assert (select approved_by from sales where id = pg_temp.v('open')) = pg_temp.v('S'), 'approver on the invoice';
end $$;

-- ================================================================ 7. purchase orders
set role authenticated;
select pg_temp.as_user('O');
insert into suppliers(tenant_id, name) values (pg_temp.v('t'), 'Beans Co');
insert into fx select 'sup', id::text from suppliers where tenant_id = pg_temp.v('t');
create or replace function pg_temp.po(id uuid, cost bigint) returns uuid language sql as
$$ select public.save_po(jsonb_build_object('id', id, 'tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'supplier_id', pg_temp.v('sup'),
     'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('latte'), 'qty', 1, 'unit_cost', cost)))) $$;
select pg_temp.as_user('P');
insert into fx select 'po', pg_temp.po(null, 400)::text;
select pg_temp.as_user('M');
do $$ begin
  begin perform pg_temp.po(pg_temp.v('po'), 999000); raise exception 'a manager cannot rewrite a colleague''s draft'; exception when insufficient_privilege then null; end;
  assert (select total from purchase_orders where id = pg_temp.v('po')) = 400, 'the draft is unchanged';
end $$;
select pg_temp.as_user('P');
do $$ begin
  perform pg_temp.po(pg_temp.v('po'), 450);
  assert (select total from purchase_orders where id = pg_temp.v('po')) = 450, 'the creator can still edit';
end $$;
select pg_temp.as_user('M');
do $$ begin
  assert public.approve_po(pg_temp.v('po')) is not null, 'the manager approves what the creator wrote';
end $$;
reset role;
do $$ begin
  assert (select status::text from purchase_orders where id = pg_temp.v('po')) = 'approved', 'approved';
  assert (select coalesce(sum(debit) - sum(credit), 0) from journal_lines where tenant_id = pg_temp.v('t')) = 0, 'books balance';
end $$;

-- ================================================================ 8. plan and trial
set role authenticated;
select pg_temp.as_user('O');
do $$ begin
  begin update tenants set plan = 'enterprise';               raise exception 'the owner cannot change the plan';      exception when insufficient_privilege then null; end;
  begin update tenants set trial_ends_at = '2099-01-01';      raise exception 'the owner cannot extend the trial';     exception when insufficient_privilege then null; end;
  begin update tenants set currency_decimals = 2;             raise exception 'nobody re-scales existing amounts';     exception when insufficient_privilege then null; end;
  update tenants set name = 'Trust Cafe 2' where id = pg_temp.v('t');
  assert (select name from tenants where id = pg_temp.v('t')) = 'Trust Cafe 2', 'business details are still editable';
end $$;
reset role;
update tenants set trial_ends_at = now() - interval '1 hour' where id = pg_temp.v('t');
set role authenticated;
select pg_temp.as_user('C');
do $$ declare s jsonb := jsonb_build_object('lines', pg_temp.lines('latte', 1), 'payments', pg_temp.pay('cash', 1500)); begin
  begin perform pg_temp.sell(s); raise exception 'selling must stop'; exception when sqlstate 'ZT402' then assert sqlerrm = 'TRIAL_ENDED', sqlerrm; end;
  assert pg_temp.sell(s || jsonb_build_object('offline', true, 'device_created_at', now() - interval '2 hours')) ? 'number', 'a sale made offline before the end still syncs';
end $$;
reset role;
update tenants set plan = 'pro' where id = pg_temp.v('t');
set role authenticated;
do $$ begin
  assert pg_temp.sell(jsonb_build_object('lines', pg_temp.lines('latte', 1), 'payments', pg_temp.pay('cash', 1500))) ? 'number', 'a paid plan has no end date';
end $$;

-- ================================================================ 9. unpaid payment links use the credit limit
select pg_temp.as_user('M');
insert into customers(tenant_id, name, credit_limit) values (pg_temp.v('t'), 'Link Co', 10000);
insert into fx select 'lc', id::text from customers where tenant_id = pg_temp.v('t') and name = 'Link Co';
select pg_temp.as_user('C');
do $$ begin
  begin perform pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('lc'), 'lines', pg_temp.lines('cake', 4), 'payments', pg_temp.pay('payment_link', 12000)));
    raise exception '12.000 on a link is above the limit'; exception when sqlstate 'ZT401' then assert sqlerrm = 'APPROVAL_REQUIRED:sale.over_credit', sqlerrm; end;
  insert into fx values ('l1', pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('lc'), 'lines', pg_temp.lines('cake', 3), 'payments', pg_temp.pay('payment_link', 9000)))->>'id');
  begin perform pg_temp.sell(jsonb_build_object('customer_id', pg_temp.v('lc'), 'lines', pg_temp.lines('cake', 1), 'payments', pg_temp.pay('payment_link', 3000)));
    raise exception 'the first unpaid link counts too'; exception when sqlstate 'ZT401' then null; end;
end $$;

-- ================================================================ 10. links never outlive the debt
do $$ declare r jsonb; begin
  r := public.receive_payment(pg_temp.v('l1'), 'card', 1000);
  assert r->'links'->0->>'status' = 'cancelled', 'part paid another way: the full-amount link is withdrawn';
  insert into fx values ('tok', public.create_payment_link(pg_temp.v('l1'), 8000)->>'token');
end $$;
select pg_temp.as_user('M');
do $$ begin
  assert public.refund_sale(jsonb_build_object('sale_id', pg_temp.v('l1'), 'client_id', gen_random_uuid(), 'tender', 'on_account', 'reason', 'changed mind', 'cancel', true)) ? 'number', 'cancelled';
  assert not exists (select 1 from payment_links where sale_id = pg_temp.v('l1') and status = 'pending'), 'no payable link is left';
  assert not exists (select 1 from payments where sale_id = pg_temp.v('l1') and status = 'pending'), 'no pending payment is left';
end $$;
reset role;
set role service_role;
do $$ declare r jsonb; begin
  r := public.mark_payment_link_paid((select v from fx where k = 'tok'), 'GW-9');
  assert (r->>'late')::boolean and r->>'status' = 'cancelled', 'late money is reported, not booked: ' || r::text;
  perform public.mark_payment_link_paid((select v from fx where k = 'tok'), 'GW-9');
end $$;
reset role;
do $$ begin
  assert (select paid_total from sales where id = pg_temp.v('l1')) = 1000, 'the invoice is untouched';
  assert (select count(*) from audit_log where action = 'payment_link.late' and amount = 8000 and reason = 'GW-9') = 1, 'one line on the exceptions report';
end $$;

-- ================================================================ 11. cash needs the cashier's own open shift
set role authenticated;
select pg_temp.as_user('C2');
insert into fx select 'sh2', public.open_shift(pg_temp.v('b'), 0)::text;
select pg_temp.as_user('C');
insert into fx select 'sh1', public.open_shift(pg_temp.v('b'), 0)::text;
do $$ declare cash jsonb := jsonb_build_object('lines', pg_temp.lines('latte', 1), 'payments', pg_temp.pay('cash', 1500)); r jsonb; begin
  begin perform pg_temp.sell(cash || '{"shift_id":null}'); raise exception 'no shift'; exception when sqlstate 'ZT428' then assert sqlerrm = 'SHIFT_REQUIRED', sqlerrm; end;
  begin perform pg_temp.sell(cash || jsonb_build_object('shift_id', pg_temp.v('sh2'))); raise exception 'a colleague''s shift'; exception when sqlstate 'ZT428' then null; end;
  begin perform pg_temp.sell(cash || jsonb_build_object('shift_id', pg_temp.v('sh2'), 'offline', true)); raise exception 'nor by claiming to be offline'; exception when sqlstate 'ZT428' then null; end;
  begin perform pg_temp.sell(cash || '{"shift_id":null,"offline":true}'); raise exception 'offline still needs a shift'; exception when sqlstate 'ZT428' then null; end;
  r := pg_temp.sell(jsonb_build_object('shift_id', null, 'lines', pg_temp.lines('latte', 2), 'payments', pg_temp.pay('card', 3000)));
  assert r ? 'number', 'card sales do not touch the drawer';
  insert into fx values ('card', r->>'id');
  begin perform public.refund_sale(jsonb_build_object('sale_id', pg_temp.v('card'), 'client_id', gen_random_uuid(), 'tender', 'cash', 'reason', 'x'));
    raise exception 'cash refund without a shift'; exception when sqlstate 'ZT428' then null; end;
  begin perform public.receive_payment(pg_temp.v('debt'), 'cash', 1000, null, pg_temp.v('sh2'));
    raise exception 'cash collected into a colleague''s shift'; exception when sqlstate 'ZT428' then null; end;
  perform public.receive_payment(pg_temp.v('debt'), 'cash', 1000, null, pg_temp.v('sh1'));
  -- shift closed before the device could sync: the sale is kept and reported
  perform public.close_shift(pg_temp.v('sh1'), 0);
  begin perform pg_temp.sell(cash || jsonb_build_object('shift_id', pg_temp.v('sh1'))); raise exception 'closed shift'; exception when sqlstate 'ZT428' then null; end;
  r := pg_temp.sell(cash || jsonb_build_object('shift_id', pg_temp.v('sh1'), 'offline', true));
  assert r ? 'number' and r->>'shift_id' is null, 'late sale is kept';
  insert into fx values ('late', r->>'id');
end $$;
reset role;
do $$ begin
  assert exists (select 1 from audit_log where entity_id = pg_temp.v('late') and action = 'sale.no_shift' and amount = 1500), 'late cash is reported';
  assert (select coalesce(sum(debit) - sum(credit), 0) from journal_lines where tenant_id = pg_temp.v('t')) = 0, 'books balance';
end $$;

\o
\echo 'ALL FRAUD TESTS PASSED'
