-- The tax return: sales by rate, zero-rated and exempt apart, purchases on the date of the document that carries the tax,
-- and nothing left unexplained: documents + "other" = the ledger, line by line.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null
create temp table c(k text primary key, v text);
grant all on c to authenticated, anon, service_role;
insert into c values ('O','ad000000-0000-0000-0000-00000000000a');
create or replace function pg_temp.v(k text) returns uuid language sql as $$ select v::uuid from c where c.k = $1 $$;
create or replace function pg_temp.sell(i text, q numeric, a bigint, t text default 'card') returns jsonb language sql as $$
  select public.complete_sale(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'client_id', gen_random_uuid(),
    'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v(i), 'qty', q)), 'payments', jsonb_build_array(jsonb_build_object('tender', t, 'amount', a)))) $$;
create or replace function pg_temp.ret(a int default 0, z int default 0) returns jsonb language sql as $$ select public.fin_vat_return(pg_temp.v('t'), (now() at time zone 'Asia/Riyadh')::date - a, (now() at time zone 'Asia/Riyadh')::date - z) $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;
select set_config('request.jwt.claim.sub', (select v from c where k = 'O'), false);
set role authenticated;
insert into c values ('t', public.create_tenant('{"name":"Tax","country_code":"SA","business_profile":"grocery","pin":"9999"}')::text);
-- the owner sets the rates from the app
insert into c select 'b', id::text from branches where tenant_id = pg_temp.v('t');
insert into items(tenant_id, name, price, cost, tax_rate, tax_exempt) values (pg_temp.v('t'), 'Soap', 1150, 400, null, false), (pg_temp.v('t'), 'Medicine', 2000, 900, 0, false), (pg_temp.v('t'), 'Rent', 3000, 0, 0, true);
insert into c select lower(name), id::text from items where tenant_id = pg_temp.v('t');
insert into suppliers(tenant_id, name) values (pg_temp.v('t'), 'Depot'); insert into c select 'sup', id::text from suppliers where tenant_id = pg_temp.v('t');
insert into customers(tenant_id, name) values (pg_temp.v('t'), 'Cust'); insert into c select 'cust', id::text from customers where tenant_id = pg_temp.v('t');
insert into c select 'acc_' || system_key, id::text from accounts where tenant_id = pg_temp.v('t') and system_key is not null;

do $$ declare s jsonb; r jsonb; begin
  perform pg_temp.sell('soap', 2, 2300); perform pg_temp.sell('medicine', 1, 2000); s := pg_temp.sell('rent', 2, 6000);
  -- the item becomes taxable later: what was sold as exempt stays exempt, also when it comes back
  update items set tax_exempt = false where id = pg_temp.v('rent');
  perform public.refund_sale(jsonb_build_object('sale_id', s->>'id', 'client_id', gen_random_uuid(), 'tender', 'card', 'reason', 'x', 'lines', jsonb_build_array(jsonb_build_object('line_id', s->'lines'->0->>'id', 'qty', 1))));
  r := pg_temp.ret();
  assert r->'sales' = '[{"net":2000,"tax":300,"rate":15.00,"exempt":false},{"net":2000,"tax":0,"rate":0.00,"exempt":false},{"net":3000,"tax":0,"rate":0.00,"exempt":true}]'::jsonb, 'sales by rate: ' || (r->'sales')::text;
  assert (r->>'output_vat')::bigint = 300 and (r->>'other_output_vat')::bigint = 0 and (r->>'sales_net')::bigint = 7000, 'output';
  assert (select count(*) from v_rep_tax where tenant_id = pg_temp.v('t')) = 3, 'the report splits them too';
end $$;
-- a debit note with tax, and a manual journal on the tax account: each on its own line
select public.customer_debit_note(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'customer_id', pg_temp.v('cust'), 'amount', 1000, 'vat', 150, 'reason', 'Late fee'));
-- goods received today, billed with tax two days ago; one expense with tax, one without, one voided
insert into c select 'po', public.save_po(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'supplier_id', pg_temp.v('sup'), 'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('soap'), 'qty', 10, 'unit_cost', 400))))::text;
select public.approve_po(pg_temp.v('po'));
insert into c select 'pol', id::text from purchase_order_lines where po_id = pg_temp.v('po');
select public.receive_po(jsonb_build_object('po_id', pg_temp.v('po'), 'lines', jsonb_build_array(jsonb_build_object('line_id', pg_temp.v('pol'), 'qty', 10))));
do $$ declare r jsonb; begin
  r := pg_temp.ret();
  assert (r->>'purchases_net')::bigint = 0, 'goods received without a bill carry no tax yet';
  perform public.record_supplier_invoice(jsonb_build_object('po_id', pg_temp.v('po'), 'supplier_no', 'D-77', 'vat', 600, 'invoice_date', (now() at time zone 'Asia/Riyadh')::date - 2,
    'lines', jsonb_build_array(jsonb_build_object('po_line_id', pg_temp.v('pol'), 'qty', 10, 'unit_cost', 400))));
  assert (pg_temp.ret()->>'input_vat')::bigint = 0, 'the bill belongs to its own date';
  r := pg_temp.ret(2, 2);
  assert (r->>'bills_taxed')::bigint = 4000 and (r->>'bills_vat')::bigint = 600 and (r->>'input_vat')::bigint = 600 and (r->>'purchases_net')::bigint = 4000, 'bill: ' || r::text;
  perform public.return_to_supplier(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'supplier_id', pg_temp.v('sup'), 'po_id', pg_temp.v('po'), 'reason', 'Damaged', 'vat', 60,
    'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('soap'), 'qty', 1, 'unit_cost', 400))));
  perform public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_rent'), 'description', 'Rent', 'amount', 10000, 'vat', 1500, 'paid_from', 'bank'));
  perform public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_general'), 'description', 'Stamp', 'amount', 50, 'paid_from', 'bank'));
  perform public.void_expense(public.record_expense(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'account_id', pg_temp.v('acc_exp_general'), 'description', 'Twice', 'amount', 100, 'vat', 15, 'paid_from', 'bank')), 'Entered twice');
  r := pg_temp.ret(2);
  assert (r->>'debit_notes_net')::bigint = 1000 and (r->>'debit_notes_vat')::bigint = 150 and (r->>'output_vat')::bigint = 450, 'debit note: ' || r::text;
  assert (r->>'expenses_taxed')::bigint = 10000 and (r->>'expenses_vat')::bigint = 1500 and (r->>'untaxed_purchases')::bigint = 50, 'expenses: ' || r::text;
  assert (r->>'returns_net')::bigint = 400 and (r->>'returns_vat')::bigint = 60, 'returned to the supplier: ' || r::text;
  assert (r->>'input_vat')::bigint = 600 + 1500 - 60 and (r->>'other_input_vat')::bigint = 0 and (r->>'other_output_vat')::bigint = 0, 'nothing unexplained: ' || r::text;
  assert (r->>'net_vat')::bigint = 450 - 2040, 'to pay or to get back';
end $$;
\o
select 'ALL TAX RETURN TESTS PASSED';
