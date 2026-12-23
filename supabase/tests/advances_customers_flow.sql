-- Advances: change the instalment, cancel with a reversing entry for what is left. Customers: archive, bring back, delete only without history.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

create temp table c(k text primary key, v text);
grant all on c to authenticated, service_role;
create or replace function pg_temp.v(text) returns text language sql as $$ select v from c where k = $1 $$;
-- runs a statement that must be refused, and says with which code
create or replace function pg_temp.refused(q text) returns text language plpgsql as $$
begin execute q; return 'allowed'; exception when others then return sqlstate; end $$;
create or replace function pg_temp.bal(key text) returns bigint language sql as $$
  select coalesce(sum(l.debit - l.credit), 0)::bigint from journal_lines l join accounts a on a.id = l.account_id where l.tenant_id = pg_temp.v('t')::uuid and a.system_key = key $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', '81111111-1111-1111-1111-111111111111', false);
insert into c values ('t', public.create_tenant('{"name":"Advance House","country_code":"KW","business_type":"retail","branch_name":"Main","display_name":"Owner","pin":"7777"}')::text);
insert into c select 'b', id::text from branches where tenant_id = pg_temp.v('t')::uuid;
reset role;
insert into memberships(tenant_id, user_id, role, display_name, pin_hash)
select pg_temp.v('t')::uuid, '82222222-2222-2222-2222-222222222222', 'cashier', 'Sami', extensions.crypt('1234', extensions.gen_salt('bf'));

-- ============================== advances
set role authenticated;
select set_config('request.jwt.claim.sub', '81111111-1111-1111-1111-111111111111', false);
insert into employees(tenant_id, branch_id, name, join_date, basic_salary, allowances)
values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Sami', current_date - 400, 300000, 0);
insert into c select 'emp', id::text from employees where tenant_id = pg_temp.v('t')::uuid;
insert into c select 'adv', public.give_advance(jsonb_build_object('employee_id', pg_temp.v('emp'), 'amount', 60000, 'monthly_deduction', 20000, 'paid_from', 'bank'))::text;
insert into c select 'run', public.prepare_payroll(pg_temp.v('t')::uuid, current_date)::text;
do $$ begin
  assert (select advance from payroll_lines where run_id = pg_temp.v('run')::uuid) = 20000, 'the draft deducts the instalment of 20.000';
  -- a smaller instalment: the draft follows at once, the ledger is not touched
  perform public.update_advance(pg_temp.v('adv')::uuid, 15000, 'agreed with Sami');
  assert (select monthly_deduction from employee_advances where id = pg_temp.v('adv')::uuid) = 15000, 'instalment is now 15.000';
  assert (select note from employee_advances where id = pg_temp.v('adv')::uuid) = 'agreed with Sami', 'note kept';
  assert (select advance from payroll_lines where run_id = pg_temp.v('run')::uuid) = 15000, 'the draft payroll follows the new instalment';
  assert (select net from payroll_lines where run_id = pg_temp.v('run')::uuid) = 300000 - 15000, 'net pay worked out again';
  assert (select net from payroll_runs where id = pg_temp.v('run')::uuid) = 285000, 'run total worked out again';
  assert pg_temp.bal('employee_advances') = 60000, 'changing the instalment posts nothing';
  assert pg_temp.refused($q$select public.update_advance(pg_temp.v('adv')::uuid, 0)$q$) = 'ZT422', 'an instalment of zero is refused';
  -- an instalment larger than the advance is the whole advance
  perform public.update_advance(pg_temp.v('adv')::uuid, 999999);
  assert (select monthly_deduction from employee_advances where id = pg_temp.v('adv')::uuid) = 60000, 'never more than the advance';
  perform public.update_advance(pg_temp.v('adv')::uuid, 15000);
  assert (select note from employee_advances where id = pg_temp.v('adv')::uuid) = 'agreed with Sami', 'a change without a note keeps the note';
end $$;
-- a month skipped by hand in the draft stays skipped when the instalment changes; a month eased by hand is never raised
do $$ declare v_line uuid := (select id from payroll_lines where run_id = pg_temp.v('run')::uuid); begin
  perform public.update_payroll_line(jsonb_build_object('id', v_line, 'advance', 0));
  perform public.update_advance(pg_temp.v('adv')::uuid, 10000);
  assert (select advance from payroll_lines where id = v_line) = 0, 'a skipped month stays skipped';
  perform public.update_advance(pg_temp.v('adv')::uuid, 15000);
  perform public.prepare_payroll(pg_temp.v('t')::uuid, current_date);
  select id into v_line from payroll_lines where run_id = pg_temp.v('run')::uuid;
  assert (select advance from payroll_lines where id = v_line) = 15000, 'preparing again takes the instalment';
  perform public.update_payroll_line(jsonb_build_object('id', v_line, 'advance', 5000));
  perform public.update_advance(pg_temp.v('adv')::uuid, 20000);
  assert (select advance from payroll_lines where id = v_line) = 5000, 'a month eased by hand is not raised';
  perform public.update_advance(pg_temp.v('adv')::uuid, 3000);
  assert (select advance from payroll_lines where id = v_line) = 3000, 'but it comes down with a smaller instalment';
  -- deductions already take most of the pay: a larger instalment takes only what is left
  perform public.update_advance(pg_temp.v('adv')::uuid, 15000);
  perform public.prepare_payroll(pg_temp.v('t')::uuid, current_date);
  select id into v_line from payroll_lines where run_id = pg_temp.v('run')::uuid;
  perform public.update_payroll_line(jsonb_build_object('id', v_line, 'other_deductions', 260000));
  perform public.update_advance(pg_temp.v('adv')::uuid, 60000);
  assert (select advance from payroll_lines where id = v_line) = 40000, 'the deduction never takes the pay below zero';
  assert (select net from payroll_lines where id = v_line) = 0, 'net pay is zero, not negative';
  perform public.update_payroll_line(jsonb_build_object('id', v_line, 'other_deductions', 0));
  perform public.update_advance(pg_temp.v('adv')::uuid, 15000);
  perform public.prepare_payroll(pg_temp.v('t')::uuid, current_date);
end $$;
select public.post_payroll(pg_temp.v('run')::uuid);
do $$ begin
  assert (select recovered from employee_advances where id = pg_temp.v('adv')::uuid) = 15000, '15.000 recovered from pay';
  assert pg_temp.bal('employee_advances') = 45000, '45.000 still out';
  assert pg_temp.refused($q$select public.cancel_advance(pg_temp.v('adv')::uuid, '  ')$q$) = 'ZT422', 'cancelling needs a reason';
  assert pg_temp.refused($q$select public.cancel_advance(pg_temp.v('adv')::uuid, 'x', 'till')$q$) = 'ZT422', 'money comes back to the bank, the safe or petty cash only';
end $$;
-- a cashier may neither change nor cancel
select set_config('request.jwt.claim.sub', '82222222-2222-2222-2222-222222222222', false);
do $$ begin
  assert pg_temp.refused($q$select public.cancel_advance(pg_temp.v('adv')::uuid, 'no')$q$) = 'ZT401', 'a cashier cannot cancel an advance';
  assert pg_temp.refused($q$select public.update_advance(pg_temp.v('adv')::uuid, 1000)$q$) = 'ZT401', 'a cashier cannot change an advance';
end $$;
select set_config('request.jwt.claim.sub', '81111111-1111-1111-1111-111111111111', false);
-- next month's payroll is drafted and counts the advance; then the advance is cancelled and the rest comes back to the safe
insert into c select 'run2', public.prepare_payroll(pg_temp.v('t')::uuid, (date_trunc('month', current_date) + interval '1 month')::date)::text;
do $$ declare v_cash bigint := pg_temp.bal('cash_safe'); v_entries int; begin
  assert (select advance from payroll_lines where run_id = pg_temp.v('run2')::uuid) = 15000, 'the next draft deducts 15.000';
  select count(*) into v_entries from journal_entries where tenant_id = pg_temp.v('t')::uuid;
  perform public.cancel_advance(pg_temp.v('adv')::uuid, 'Sami paid the rest back', 'cash_safe');
  assert (select returned from employee_advances where id = pg_temp.v('adv')::uuid) = 45000, 'the part not recovered came back';
  assert (select recovered from employee_advances where id = pg_temp.v('adv')::uuid) = 15000, 'what pay recovered stays as it was';
  assert (select cancelled_at is not null and cancel_reason = 'Sami paid the rest back' and returned_to = 'cash_safe' from employee_advances where id = pg_temp.v('adv')::uuid), 'who, why and where are kept';
  assert pg_temp.bal('employee_advances') = 0, 'nothing is out any more';
  assert pg_temp.bal('cash_safe') = v_cash + 45000, 'the safe received 45.000';
  assert (select count(*) from journal_entries where tenant_id = pg_temp.v('t')::uuid) = v_entries + 1, 'one new entry; the original ones are untouched';
  assert (select count(*) from journal_entries where tenant_id = pg_temp.v('t')::uuid and source_type = 'employee_advance' and source_id = pg_temp.v('adv')::uuid) = 1, 'the entry of the day it was given is still there';
  assert (select advance from payroll_lines where run_id = pg_temp.v('run2')::uuid) = 0, 'the draft payroll no longer deducts it';
  assert (select net from payroll_runs where id = pg_temp.v('run2')::uuid) = 300000, 'and pays the full salary';
  assert pg_temp.refused($q$select public.cancel_advance(pg_temp.v('adv')::uuid, 'again')$q$) = 'ZT422', 'an advance is cancelled once';
  assert pg_temp.refused($q$select public.update_advance(pg_temp.v('adv')::uuid, 5000)$q$) = 'ZT422', 'a cancelled advance is not changed';
end $$;
select public.post_payroll(pg_temp.v('run2')::uuid);
do $$ begin
  assert (select recovered from employee_advances where id = pg_temp.v('adv')::uuid) = 15000, 'payroll leaves a cancelled advance alone';
  assert pg_temp.bal('employee_advances') = 0, 'the advances account stays at zero';
end $$;
-- an advance payroll recovered in full has nothing left to cancel; a fresh one cancelled the same day goes back whole to where it came from
insert into c select 'adv2', public.give_advance(jsonb_build_object('employee_id', pg_temp.v('emp'), 'amount', 10000, 'monthly_deduction', 10000, 'paid_from', 'petty_cash'))::text;
insert into c select 'adv3', public.give_advance(jsonb_build_object('employee_id', pg_temp.v('emp'), 'amount', 30000, 'monthly_deduction', 30000, 'paid_from', 'bank'))::text;
do $$ declare v_petty bigint := pg_temp.bal('petty_cash'); begin
  perform public.cancel_advance(pg_temp.v('adv2')::uuid, 'entered by mistake');
  assert pg_temp.bal('petty_cash') = v_petty + 10000, 'without a choice the money returns to where it was paid from';
  assert (select returned_to from employee_advances where id = pg_temp.v('adv2')::uuid) = 'petty_cash', 'and that is recorded';
end $$;
insert into c select 'run3', public.prepare_payroll(pg_temp.v('t')::uuid, (date_trunc('month', current_date) + interval '2 month')::date)::text;
select public.post_payroll(pg_temp.v('run3')::uuid);
do $$ begin
  assert (select recovered from employee_advances where id = pg_temp.v('adv3')::uuid) = 30000, 'the third advance was recovered in one pay';
  assert pg_temp.refused($q$select public.cancel_advance(pg_temp.v('adv3')::uuid, 'late')$q$) = 'ZT422', 'a recovered advance cannot be cancelled';
  assert pg_temp.bal('employee_advances') = 0, 'advances account at zero';
  assert (select sum(debit) = sum(credit) from journal_lines where tenant_id = pg_temp.v('t')::uuid), 'ledger balanced';
  assert (select count(*) from audit_log where tenant_id = pg_temp.v('t')::uuid and action in ('advance.cancel', 'advance.update')) = 12, 'every change and cancellation is in the audit log';
end $$;

-- ============================== customers
insert into customers(tenant_id, name, phone) values (pg_temp.v('t')::uuid, 'Never Bought', '+96550000001'), (pg_temp.v('t')::uuid, 'Owes Money', '+96550000002'), (pg_temp.v('t')::uuid, 'Old Regular', '+96550000003');
insert into c select 'c1', id::text from customers where phone = '+96550000001';
insert into c select 'c2', id::text from customers where phone = '+96550000002';
insert into c select 'c3', id::text from customers where phone = '+96550000003';
select public.customer_debit_note(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'customer_id', pg_temp.v('c2'), 'amount', 5000, 'reason', 'late fee'));
do $$ begin
  -- someone who owes money is not put away, by the function or by a direct change
  assert pg_temp.refused($q$select public.archive_customer(pg_temp.v('c2')::uuid)$q$) = 'ZT422', 'a customer with a balance is not archived';
  assert pg_temp.refused($q$update customers set is_active = false where id = pg_temp.v('c2')::uuid$q$) = 'ZT422', 'nor by changing the row directly';
  assert (select is_active from customers where id = pg_temp.v('c2')::uuid), 'still active';
  assert pg_temp.refused($q$select public.delete_customer(pg_temp.v('c2')::uuid)$q$) = 'ZT422', 'a customer with history is not deleted';
  -- no history: gone for good
  perform public.delete_customer(pg_temp.v('c1')::uuid);
  assert not exists (select 1 from customers where id = pg_temp.v('c1')::uuid), 'a customer nothing was recorded for is deleted';
  -- archive and restore
  perform public.archive_customer(pg_temp.v('c3')::uuid);
  assert (select not is_active and archived_at is not null from customers where id = pg_temp.v('c3')::uuid), 'archived, with the time';
  perform public.archive_customer(pg_temp.v('c3')::uuid, true);
  assert (select is_active and archived_at is null from customers where id = pg_temp.v('c3')::uuid), 'restored';
  perform public.archive_customer(pg_temp.v('c3')::uuid);
end $$;
-- new business brings an archived customer back
reset role;
insert into open_orders(tenant_id, branch_id, label, customer_id) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Table 4', pg_temp.v('c3')::uuid);
set role authenticated;
select set_config('request.jwt.claim.sub', '81111111-1111-1111-1111-111111111111', false);
do $$ begin
  assert (select is_active and archived_at is null from customers where id = pg_temp.v('c3')::uuid), 'an order for an archived customer brings them back';
  assert pg_temp.refused($q$select public.delete_customer(pg_temp.v('c3')::uuid)$q$) = 'ZT422', 'and now they have history';
  assert (select count(*) from audit_log where tenant_id = pg_temp.v('t')::uuid and action in ('customer.archive', 'customer.restore', 'customer.delete')) = 4, 'archive, restore, archive and delete are in the audit log';
end $$;
-- a charge raised for an archived customer brings them back too, so nobody with a balance stays hidden
do $$ begin
  insert into customers(tenant_id, name, phone) values (pg_temp.v('t')::uuid, 'Gone Quiet', '+96550000004');
  perform public.archive_customer((select id from customers where phone = '+96550000004'));
  assert (select not is_active from customers where phone = '+96550000004'), 'archived';
  perform public.customer_debit_note(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'customer_id', (select id from customers where phone = '+96550000004'), 'amount', 2000, 'reason', 'late fee'));
  assert (select is_active from customers where phone = '+96550000004'), 'a debit note brings an archived customer back';
end $$;
-- a cashier does not archive or delete
select set_config('request.jwt.claim.sub', '82222222-2222-2222-2222-222222222222', false);
do $$ begin
  assert pg_temp.refused($q$select public.archive_customer(pg_temp.v('c3')::uuid)$q$) = 'ZT401', 'a cashier cannot archive';
  assert pg_temp.refused($q$select public.delete_customer(pg_temp.v('c3')::uuid)$q$) = 'ZT401', 'a cashier cannot delete';
end $$;
reset role;
\o
select 'ALL ADVANCES AND CUSTOMERS TESTS PASSED';
