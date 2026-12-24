-- Global sign-up (currency, tax), tasks and priorities, expense void, package gates and limits.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null
begin;
do $$
declare v_t uuid; v_t2 uuid; v_b uuid; v_u uuid := '71000000-0000-0000-0000-000000000001'; r jsonb; v_x uuid; v_acc uuid; v_task uuid; v_n int; v_e bigint; v_wo uuid; v_item uuid;
begin
  perform set_config('request.jwt.claim.sub', v_u::text, true);

  -- ---------------------------------------------------------------- countries and currencies
  assert (select count(*) from countries) >= 80 and (select count(*) from currencies) >= 60, 'reference data loaded';
  v_t := public.create_tenant('{"name":"Toko Kopi","country_code":"ID","business_profile":"cafe","branch_name":"Main","display_name":"Owner","pin":"4321"}');
  assert (select currency = 'IDR' and currency_decimals = 0 and vat_rate = 11 and settings->>'tax_label' = 'PPN' from tenants where id = v_t), 'Indonesia defaults';
  -- the owner overrides currency, rate, name and inclusive flag
  v_t2 := public.create_tenant('{"name":"Berlin Deli","country_code":"DE","currency":"CHF","vat_rate":"7","tax_label":"Steuer","prices_include_tax":false,"business_profile":"grocery","branch_name":"Main","display_name":"Owner","pin":"4321"}');
  assert (select currency = 'CHF' and currency_decimals = 2 and vat_rate = 7 and not prices_include_tax and settings->>'tax_label' = 'Steuer' from tenants where id = v_t2), 'owner overrides';
  begin perform public.create_tenant('{"name":"X","country_code":"DE","currency":"ZZZ","business_profile":"grocery"}'); assert false, 'unknown currency must fail';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.create_tenant('{"name":"X","country_code":"DE","vat_rate":"140","business_profile":"grocery"}'); assert false, 'tax above 100 must fail';
  exception when sqlstate 'ZT422' then null; end;
  assert public._demo_amount(3.5, 'KWD', 3) between 900 and 1200, 'sample price in dinars';
  assert public._demo_amount(3.5, 'IDR', 0) between 45000 and 65000 and public._demo_amount(3.5, 'IDR', 0) % 500 = 0, 'sample price in rupiah is round';

  select id into v_b from branches where tenant_id = v_t;

  -- ---------------------------------------------------------------- tasks
  insert into tasks(tenant_id, title, priority, assignee, created_by) values (v_t, 'Call the supplier', 'urgent', v_u, v_u) returning id into v_task;
  update tasks set status = 'done' where id = v_task;
  assert (select done_at is not null and done_by = v_u from tasks where id = v_task), 'done stamped';
  update tasks set status = 'open' where id = v_task;
  assert (select done_at is null from tasks where id = v_task), 'reopen clears the stamp';
  begin insert into tasks(tenant_id, title, assignee, created_by) values (v_t, 'x', gen_random_uuid(), v_u); assert false, 'assignee must be on the team';
  exception when sqlstate 'ZT422' then null; end;
  begin insert into tasks(tenant_id, title, priority, created_by) values (v_t, 'x', 'whenever', v_u); assert false, 'priority is checked';
  exception when check_violation then null; end;

  -- ---------------------------------------------------------------- void an expense
  select id into v_acc from accounts where tenant_id = v_t and section = 'operating_expense' and is_active limit 1;
  v_x := public.record_expense(jsonb_build_object('tenant_id', v_t, 'branch_id', v_b, 'account_id', v_acc, 'description', 'Cleaning', 'amount', 50000, 'vat', 5500, 'paid_from', 'cash_safe'));
  begin perform public.void_expense(v_x, ' '); assert false, 'a reason is required';
  exception when sqlstate 'ZT422' then null; end;
  v_e := public.void_expense(v_x, 'entered twice');
  assert (select voided_at is not null and void_entry_id = v_e from expenses where id = v_x), 'expense marked void';
  select coalesce(sum(l.debit - l.credit), 0) into v_n from journal_lines l join journal_entries e on e.id = l.entry_id
   where e.tenant_id = v_t and l.account_id = v_acc;
  assert v_n = 0, 'the mirror entry cancels the expense: ' || v_n;
  begin perform public.void_expense(v_x, 'again'); assert false, 'cannot void twice';
  exception when sqlstate 'ZT422' then null; end;

  -- ---------------------------------------------------------------- job card priority
  update tenants set features = features || '{"job_cards":true}' where id = v_t;
  insert into items(tenant_id, name, price) values (v_t, 'Repair', 10000) returning id into v_item;
  v_wo := (public.save_work_order(jsonb_build_object('branch_id', v_b, 'kind', 'job', 'lines', jsonb_build_array(jsonb_build_object('item_id', v_item, 'qty', 1))))->>'id')::uuid;
  perform public.set_work_order_priority(v_wo, 'high');
  assert (select priority from work_orders where id = v_wo) = 'high', 'job card priority saved';
  begin perform public.set_work_order_priority(v_wo, 'asap'); assert false, 'unknown priority';
  exception when sqlstate 'ZT422' then null; end;

  -- ---------------------------------------------------------------- package gates
  update tenants set features = features || '{"purchasing":true,"kitchen":true}' where id = v_t;
  assert public.has_feature(v_t, 'purchasing') and public.role_has(v_t, 'owner', 'finance.view'), 'a running trial opens everything';
  assert (public.plan_position(v_t)->>'plan') is null and (public.plan_position(v_t)->>'over') is null, 'trial has no limits';

  update tenants set plan = 'free' where id = v_t;
  assert not public.has_feature(v_t, 'purchasing'), 'purchasing is not in Free';
  assert public.role_has(v_t, 'owner', 'sale.create') and public.role_has(v_t, 'owner', 'catalog.manage') and public.role_has(v_t, 'owner', 'customers.manage'), 'Free sells';
  assert not exists (select 1 from unnest(array['reports.all','reports.exceptions','kds.view','kds.bump','inventory.view','inventory.adjust','inventory.receive','expenses.create','finance.view']) k where public.role_has(v_t, 'owner', k)), 'and does nothing else';
  assert not public.has_feature(v_t, 'kitchen') and not public.has_feature(v_t, 'job_cards'), 'no kitchen screen or job cards in Free';
  begin insert into tasks(tenant_id, title) values (v_t, 'Call the supplier'); assert false, 'tasks start at Starter';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public._require_feature(v_t, 'purchasing'); assert false, 'locked module must refuse';
  exception when sqlstate 'ZT422' then null; end;

  -- catalogue cap
  select count(*) into v_n from items where tenant_id = v_t and is_active;
  insert into items(tenant_id, name, price) select v_t, 'Item ' || g, 1000 from generate_series(1, 30 - v_n) g;
  begin insert into items(tenant_id, name, price) values (v_t, 'One too many', 1000); assert false, '31st product must fail';
  exception when sqlstate 'ZT422' then null; end;
  insert into items(tenant_id, name, price, is_active) values (v_t, 'Hidden', 1000, false);     -- inactive ones do not count
  -- second user
  begin insert into memberships(tenant_id, user_id, role) values (v_t, gen_random_uuid(), 'cashier'); assert false, 'second user must fail on Free';
  exception when sqlstate 'ZT422' then null; end;
  assert (public.plan_position(v_t)->>'over') is null, 'within limits';

  -- the ledger is kept on every package: what a higher one opens is the view of it, so the books are complete from the first sale
  r := public.complete_sale(jsonb_build_object('tenant_id', v_t, 'branch_id', v_b, 'shift_id', public.open_shift(v_b, 0), 'client_id', gen_random_uuid(),
    'lines', jsonb_build_array(jsonb_build_object('item_id', v_item, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('tender', 'cash', 'amount', 10000))));
  assert exists (select 1 from journal_entries where tenant_id = v_t and source_type = 'sale' and source_id = (r->>'id')::uuid), 'a sale on Free is in the ledger';

  -- an ended trial is held to Free; over the cap, selling carries on and nothing more can be added
  update tenants set plan = 'trial', trial_ends_at = now() - interval '1 day' where id = v_t;
  assert not public.has_feature(v_t, 'purchasing') and public.plan_position(v_t)->>'plan' = 'free', 'ended trial = Free';
  set local session_replication_role = replica;
  insert into items(tenant_id, name, price) values (v_t, 'Left over from the trial', 1000);
  set local session_replication_role = origin;
  assert public.plan_position(v_t)->>'over' = 'items', 'over the catalogue cap';
  r := public.complete_sale(jsonb_build_object('tenant_id', v_t, 'branch_id', v_b, 'shift_id', (select id from shifts where branch_id = v_b and closed_at is null limit 1), 'client_id', gen_random_uuid(),
    'lines', jsonb_build_array(jsonb_build_object('item_id', v_item, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('tender', 'cash', 'amount', 10000))));
  assert exists (select 1 from sales where id = (r->>'id')::uuid), 'selling carries on while over the limits';
  begin insert into items(tenant_id, name, price) values (v_t, 'One more', 1000); assert false, 'nothing more can be added while over the limits';
  exception when sqlstate 'ZT422' then null; end;
  begin r := public.request_plan_change(v_t, 'free'); assert false, 'Free refused while the catalogue is too big';
  exception when sqlstate 'ZT422' then null; end;

  -- a paid package opens its modules; a lapsed one falls back after a week
  update tenants set plan = 'starter', plan_renews_at = now() + interval '20 days' where id = v_t;
  assert public.has_feature(v_t, 'purchasing') and public.role_has(v_t, 'owner', 'payables.pay') and (public.plan_position(v_t)->>'over') is null, 'Starter opens purchasing and paying suppliers';
  assert public.has_feature(v_t, 'kitchen') and public.role_has(v_t, 'owner', 'reports.all') and public.role_has(v_t, 'owner', 'kds.view') and public.role_has(v_t, 'owner', 'expenses.create') and public.role_has(v_t, 'owner', 'inventory.adjust'), 'Starter opens reports, kitchen, stock and expenses';
  assert not public.role_has(v_t, 'owner', 'finance.view') and not public.role_has(v_t, 'owner', 'payroll.run'), 'the books and payroll start at Business';
  update tenants set features = features || '{"transfers":true}' where id = v_t;
  assert not public.has_feature(v_t, 'transfers'), 'transfers start at Business';
  update tenants set plan = 'business', features = features || '{"integrations":true}' where id = v_t;
  assert public.has_feature(v_t, 'transfers') and public.role_has(v_t, 'owner', 'finance.view') and not public.has_feature(v_t, 'integrations'), 'Business opens transfers and the books; API starts at Pro';
  -- what only Pro opens; what is there already goes on working on the lower package
  update tenants set features = features || '{"production":true,"qr_ordering":true}' where id = v_t;
  assert not public.has_feature(v_t, 'production') and not public.has_feature(v_t, 'qr_ordering') and not public.role_has(v_t, 'owner', 'reports.branches'), 'central kitchen, QR ordering and branch comparison start at Pro';
  assert (select count(*) from v_rep_branches where tenant_id = v_t) = 0, 'the branch comparison gives nothing below Pro';
  begin insert into roles(tenant_id, key, name_en, name_ar) values (v_t, 'night', 'Night', 'ليلي'); assert false, 'custom roles start at Pro';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.save_price_list(jsonb_build_object('tenant_id', v_t, 'name', 'Wholesale')); assert false, 'price lists start at Pro';
  exception when sqlstate 'ZT422' then null; end;
  begin update branches set monthly_target = 5000000 where id = v_b; assert false, 'targets start at Pro';
  exception when sqlstate 'ZT422' then null; end;
  update tenants set plan = 'pro' where id = v_t;
  assert public.has_feature(v_t, 'production') and public.has_feature(v_t, 'qr_ordering') and public.has_feature(v_t, 'integrations'), 'Pro opens its modules';
  insert into roles(tenant_id, key, name_en, name_ar) values (v_t, 'night', 'Night', 'ليلي');
  v_x := public.save_price_list(jsonb_build_object('tenant_id', v_t, 'name', 'Wholesale', 'discount_pct', 5));
  update branches set monthly_target = 5000000 where id = v_b;
  assert (select sum(net_sales) from v_rep_branches where tenant_id = v_t) = (select sum(net_sales) from v_daily_sales where tenant_id = v_t)
     and (select sum(net_sales) from v_rep_branches where tenant_id = v_t) = 20000, 'the branch comparison adds up to the daily report';
  update tenants set plan = 'business' where id = v_t;
  update branches set name = 'Main 2', monthly_target = 5000000 where id = v_b;
  update roles set name_en = 'Night shift' where tenant_id = v_t and key = 'night';
  perform public.save_price_list(jsonb_build_object('tenant_id', v_t, 'id', v_x, 'name', 'Wholesale', 'discount_pct', 7));
  assert (select discount_pct from price_lists where id = v_x) = 7, 'what was added on Pro can still be edited after a move down';

  update tenants set plan_renews_at = now() - interval '3 days' where id = v_t;
  assert public.has_feature(v_t, 'purchasing'), 'a week of grace after the renewal date';
  update tenants set plan_renews_at = now() - interval '9 days' where id = v_t;
  assert not public.has_feature(v_t, 'purchasing') and public.plan_position(v_t)->>'plan' = 'free', 'lapsed package falls back to Free';
end $$;
rollback;
\o
\echo global_tasks_plans_flow ok
