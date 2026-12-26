-- Found in the full audit of December 2026.
--
-- 1. Speed. Every posting seals its journal entry by reading the lines of that entry, but `journal_lines.entry_id` had no index:
--    each sale read the journal lines of every business on the platform. The same held for the stock of a product, the payments of a shift
--    and other links between records. One index each; nothing else changes.
--    Measured with a million journal lines: a sale took 86 ms before and 5.5 ms after.
-- 2. Read rules asked for the rights of the signed-in person once per row: the trial balance once for every journal line on the platform.
--    They are looked up once per query now. Who may read what is the same, with one repair: deposits on work orders were hidden from
--    the owner, so the payment reports showed less than was received.
-- 3. `promo_allowance` answered for any business to anyone signed in, so coupon codes of another shop could be tried out. Only the
--    sale itself uses it: closed to the app, like `role_has` and `role_limit`, which told the rights and limits of any role of any business.
-- 4. A staff link without an address is for roles that sell, serve or cook. This was checked when the link was made, not when it was used:
--    a role given more rights in between went to whoever held the link. It is checked again now.

create index if not exists appointment_services_appointment_id_ix on public.appointment_services (appointment_id);
create index if not exists appointment_services_item_id_ix on public.appointment_services (item_id);
create index if not exists appointments_customer_id_ix on public.appointments (customer_id) where customer_id is not null;
create index if not exists appointments_sale_id_ix on public.appointments (sale_id) where sale_id is not null;
create index if not exists bank_statement_lines_account_id_ix on public.bank_statement_lines (account_id);
create index if not exists batch_moves_movement_id_ix on public.batch_moves (movement_id);
create index if not exists cash_moves_account_id_ix on public.cash_moves (account_id) where account_id is not null;
create index if not exists cash_moves_sale_id_ix on public.cash_moves (sale_id) where sale_id is not null;
create index if not exists customer_notes_customer_id_ix on public.customer_notes (customer_id);
create index if not exists customer_packages_customer_id_ix on public.customer_packages (customer_id);
create index if not exists customer_packages_item_id_ix on public.customer_packages (item_id);
create index if not exists customer_packages_sale_id_ix on public.customer_packages (sale_id) where sale_id is not null;
create index if not exists debit_notes_customer_id_ix on public.debit_notes (customer_id);
create index if not exists debit_notes_sale_id_ix on public.debit_notes (sale_id) where sale_id is not null;
create index if not exists deliveries_customer_id_ix on public.deliveries (customer_id) where customer_id is not null;
create index if not exists deliveries_sale_id_ix on public.deliveries (sale_id);
create index if not exists employee_advances_employee_id_ix on public.employee_advances (employee_id);
create index if not exists expenses_account_id_ix on public.expenses (account_id);
create index if not exists expenses_entry_id_ix on public.expenses (entry_id) where entry_id is not null;
create index if not exists expenses_supplier_id_ix on public.expenses (supplier_id) where supplier_id is not null;
create index if not exists gift_card_moves_card_id_ix on public.gift_card_moves (card_id);
create index if not exists gift_card_moves_sale_id_ix on public.gift_card_moves (sale_id) where sale_id is not null;
create index if not exists gift_cards_customer_id_ix on public.gift_cards (customer_id) where customer_id is not null;
create index if not exists gift_cards_sale_id_ix on public.gift_cards (sale_id) where sale_id is not null;
create index if not exists goods_receipts_po_id_ix on public.goods_receipts (po_id);
create index if not exists item_serials_item_id_ix on public.item_serials (item_id);
create index if not exists item_serials_sale_id_ix on public.item_serials (sale_id) where sale_id is not null;
create index if not exists items_category_id_ix on public.items (category_id) where category_id is not null;
create index if not exists journal_drafts_posted_entry_id_ix on public.journal_drafts (posted_entry_id) where posted_entry_id is not null;
create index if not exists journal_entries_reversal_of_ix on public.journal_entries (reversal_of) where reversal_of is not null;
create index if not exists journal_lines_customer_id_ix on public.journal_lines (customer_id) where customer_id is not null;
create index if not exists journal_lines_entry_id_ix on public.journal_lines (entry_id);
create index if not exists journal_lines_supplier_id_ix on public.journal_lines (supplier_id) where supplier_id is not null;
create index if not exists kitchen_tickets_open_order_id_ix on public.kitchen_tickets (open_order_id) where open_order_id is not null;
create index if not exists kitchen_tickets_sale_id_ix on public.kitchen_tickets (sale_id) where sale_id is not null;
create index if not exists leave_requests_employee_id_ix on public.leave_requests (employee_id);
create index if not exists loyalty_ledger_sale_id_ix on public.loyalty_ledger (sale_id) where sale_id is not null;
create index if not exists modifier_options_item_id_ix on public.modifier_options (item_id) where item_id is not null;
create index if not exists online_orders_open_order_id_ix on public.online_orders (open_order_id) where open_order_id is not null;
create index if not exists online_orders_sale_id_ix on public.online_orders (sale_id) where sale_id is not null;
create index if not exists open_orders_customer_id_ix on public.open_orders (customer_id) where customer_id is not null;
create index if not exists package_uses_package_id_ix on public.package_uses (package_id);
create index if not exists package_uses_sale_id_ix on public.package_uses (sale_id) where sale_id is not null;
create index if not exists payment_links_payment_id_ix on public.payment_links (payment_id);
create index if not exists payment_links_sale_id_ix on public.payment_links (sale_id);
create index if not exists payments_delivery_id_ix on public.payments (delivery_id) where delivery_id is not null;
create index if not exists payments_sale_id_ix on public.payments (sale_id) where sale_id is not null;
create index if not exists payments_shift_id_ix on public.payments (shift_id) where shift_id is not null;
create index if not exists payments_work_order_id_ix on public.payments (work_order_id) where work_order_id is not null;
create index if not exists payroll_lines_employee_id_ix on public.payroll_lines (employee_id);
create index if not exists platform_settlements_entry_id_ix on public.platform_settlements (entry_id) where entry_id is not null;
create index if not exists price_list_items_item_id_ix on public.price_list_items (item_id);
create index if not exists punch_moves_program_id_ix on public.punch_moves (program_id);
create index if not exists punch_moves_sale_id_ix on public.punch_moves (sale_id) where sale_id is not null;
create index if not exists purchase_order_lines_item_id_ix on public.purchase_order_lines (item_id);
create index if not exists purchase_orders_supplier_id_ix on public.purchase_orders (supplier_id);
create index if not exists purchase_requests_po_id_ix on public.purchase_requests (po_id) where po_id is not null;
create index if not exists purchase_returns_po_id_ix on public.purchase_returns (po_id) where po_id is not null;
create index if not exists purchase_returns_supplier_id_ix on public.purchase_returns (supplier_id);
create index if not exists recipe_lines_ingredient_id_ix on public.recipe_lines (ingredient_id);
create index if not exists reservations_customer_id_ix on public.reservations (customer_id) where customer_id is not null;
create index if not exists sale_lines_item_id_ix on public.sale_lines (item_id) where item_id is not null;
create index if not exists sale_lines_original_line_id_ix on public.sale_lines (original_line_id) where original_line_id is not null;
create index if not exists sales_customer_id_ix on public.sales (customer_id) where customer_id is not null;
create index if not exists sales_original_sale_id_ix on public.sales (original_sale_id) where original_sale_id is not null;
create index if not exists sales_shift_id_ix on public.sales (shift_id) where shift_id is not null;
create index if not exists sales_docs_customer_id_ix on public.sales_docs (customer_id) where customer_id is not null;
create index if not exists sales_docs_sale_id_ix on public.sales_docs (sale_id) where sale_id is not null;
create index if not exists sales_docs_source_id_ix on public.sales_docs (source_id) where source_id is not null;
create index if not exists stock_movements_item_branch_ix on public.stock_movements (item_id, branch_id);
create index if not exists supplier_invoices_po_id_ix on public.supplier_invoices (po_id) where po_id is not null;
create index if not exists supplier_invoices_supplier_id_ix on public.supplier_invoices (supplier_id);
create index if not exists supplier_payments_entry_id_ix on public.supplier_payments (entry_id) where entry_id is not null;
create index if not exists supplier_payments_supplier_id_ix on public.supplier_payments (supplier_id);
create index if not exists tasks_customer_id_ix on public.tasks (customer_id) where customer_id is not null;
create index if not exists work_orders_customer_id_ix on public.work_orders (customer_id) where customer_id is not null;
create index if not exists work_orders_sale_id_ix on public.work_orders (sale_id) where sale_id is not null;
create index if not exists appointment_services_tenant_id_ix on public.appointment_services (tenant_id);
create index if not exists appointments_tenant_id_ix on public.appointments (tenant_id);
create index if not exists attendance_tenant_id_ix on public.attendance (tenant_id);
create index if not exists batch_moves_tenant_id_ix on public.batch_moves (tenant_id);
create index if not exists cash_moves_tenant_id_ix on public.cash_moves (tenant_id);
create index if not exists categories_tenant_id_ix on public.categories (tenant_id);
create index if not exists checklist_runs_tenant_id_ix on public.checklist_runs (tenant_id);
create index if not exists customer_notes_tenant_id_ix on public.customer_notes (tenant_id);
create index if not exists customer_packages_tenant_id_ix on public.customer_packages (tenant_id);
create index if not exists debit_notes_tenant_id_ix on public.debit_notes (tenant_id);
create index if not exists deliveries_tenant_id_ix on public.deliveries (tenant_id);
create index if not exists employee_advances_tenant_id_ix on public.employee_advances (tenant_id);
create index if not exists employees_tenant_id_ix on public.employees (tenant_id);
create index if not exists event_outbox_tenant_id_ix on public.event_outbox (tenant_id);
create index if not exists expenses_tenant_id_ix on public.expenses (tenant_id);
create index if not exists gift_card_moves_tenant_id_ix on public.gift_card_moves (tenant_id);
create index if not exists goods_receipts_tenant_id_ix on public.goods_receipts (tenant_id);
create index if not exists item_modifier_groups_tenant_id_ix on public.item_modifier_groups (tenant_id);
create index if not exists item_price_history_tenant_id_ix on public.item_price_history (tenant_id);
create index if not exists journal_drafts_tenant_id_ix on public.journal_drafts (tenant_id);
create index if not exists kitchen_ticket_items_tenant_id_ix on public.kitchen_ticket_items (tenant_id);
create index if not exists leave_requests_tenant_id_ix on public.leave_requests (tenant_id);
create index if not exists loyalty_ledger_tenant_id_ix on public.loyalty_ledger (tenant_id);
create index if not exists modifier_options_tenant_id_ix on public.modifier_options (tenant_id);
create index if not exists online_orders_tenant_id_ix on public.online_orders (tenant_id);
create index if not exists open_orders_tenant_id_ix on public.open_orders (tenant_id);
create index if not exists package_uses_tenant_id_ix on public.package_uses (tenant_id);
create index if not exists payment_links_tenant_id_ix on public.payment_links (tenant_id);
create index if not exists payroll_lines_tenant_id_ix on public.payroll_lines (tenant_id);
create index if not exists platform_settlements_tenant_id_ix on public.platform_settlements (tenant_id);
create index if not exists price_list_items_tenant_id_ix on public.price_list_items (tenant_id);
create index if not exists punch_moves_tenant_id_ix on public.punch_moves (tenant_id);
create index if not exists purchase_order_lines_tenant_id_ix on public.purchase_order_lines (tenant_id);
create index if not exists purchase_requests_tenant_id_ix on public.purchase_requests (tenant_id);
create index if not exists purchase_returns_tenant_id_ix on public.purchase_returns (tenant_id);
create index if not exists recipe_lines_tenant_id_ix on public.recipe_lines (tenant_id);
create index if not exists reservations_tenant_id_ix on public.reservations (tenant_id);
create index if not exists sale_lines_tenant_id_ix on public.sale_lines (tenant_id);
create index if not exists shifts_tenant_id_ix on public.shifts (tenant_id);
create index if not exists stock_batches_tenant_id_ix on public.stock_batches (tenant_id);
create index if not exists supplier_payments_tenant_id_ix on public.supplier_payments (tenant_id);
create index if not exists suppliers_tenant_id_ix on public.suppliers (tenant_id);
create index if not exists waitlist_tenant_id_ix on public.waitlist (tenant_id);

-- ---------- 2. rights are looked up once per query, not once per row
-- What the signed-in person may read: their businesses, their branches, and the businesses where they hold a right.
create or replace function public.my_tenant_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select m.tenant_id from memberships m where m.user_id = auth.uid() and m.is_active and public._mfa_ok() $$;

create or replace function public.my_branch_ids() returns table(tenant_id uuid, branch_id uuid)
language sql stable security definer set search_path = public as $$
  select b.tenant_id, b.id from memberships m join branches b on b.tenant_id = m.tenant_id
   where m.user_id = auth.uid() and m.is_active and (m.branch_ids is null or b.id = any(m.branch_ids)) and public._mfa_ok() $$;

create or replace function public.my_tenants_with(p_perm text) returns setof uuid
language sql stable security definer set search_path = public as $$
  select m.tenant_id from memberships m where m.user_id = auth.uid() and m.is_active and public.has_perm(m.tenant_id, p_perm) $$;

revoke execute on function public.my_tenant_ids(), public.my_branch_ids(), public.my_tenants_with(text) from public, anon;
grant execute on function public.my_tenant_ids(), public.my_branch_ids(), public.my_tenants_with(text) to authenticated, service_role;

-- The same rules as before, written so that the answer is found once.
alter policy memberships_read on public.memberships using (tenant_id in (select my_tenant_ids()));
alter policy memberships_write on public.memberships using ((tenant_id in (select my_tenants_with('staff.manage'))) AND (role <> 'owner'::text));
alter policy perms_read on public.role_permissions using (tenant_id in (select my_tenant_ids()));
alter policy branches_read on public.branches using ((tenant_id, id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy branches_write on public.branches using (tenant_id in (select my_tenants_with('settings.manage')));
alter policy categories_read on public.categories using (tenant_id in (select my_tenant_ids()));
alter policy categories_write on public.categories using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy items_read on public.items using (tenant_id in (select my_tenant_ids()));
alter policy items_write on public.items using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy customers_read on public.customers using (tenant_id in (select my_tenant_ids()));
alter policy stock_read on public.stock_movements using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy shifts_read on public.shifts using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy sales_read on public.sales using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy links_read on public.payment_links using (tenant_id in (select my_tenant_ids()));
alter policy accounts_read on public.accounts using ((tenant_id in (select my_tenants_with('finance.view'))) OR ((type = 'expense'::account_type) AND (tenant_id in (select my_tenants_with('expenses.create')))));
alter policy je_read on public.journal_entries using (tenant_id in (select my_tenants_with('finance.view')));
alter policy jl_read on public.journal_lines using (tenant_id in (select my_tenants_with('finance.view')));
alter policy audit_read on public.audit_log using (tenant_id in (select my_tenants_with('reports.exceptions')));
alter policy dl_read on public.dashboard_layouts using (tenant_id in (select my_tenant_ids()));
alter policy roles_read on public.roles using (tenant_id in (select my_tenant_ids()));
alter policy ks_read on public.kitchen_stations using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy ks_write on public.kitchen_stations using (tenant_id in (select my_tenants_with('settings.manage')));
alter policy kt_read on public.kitchen_tickets using (((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b)) AND (tenant_id in (select my_tenants_with('kds.view'))));
alter policy kt_read_reports on public.kitchen_tickets using (tenant_id in (select my_tenants_with('reports.all')));
alter policy sup_write on public.suppliers using (tenant_id in (select my_tenants_with('suppliers.manage')));
alter policy po_read on public.purchase_orders using (can_purchasing(tenant_id) AND ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b)));
alter policy gr_read on public.goods_receipts using (can_purchasing(tenant_id) AND ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b)));
alter policy fp_read on public.fiscal_periods using (tenant_id in (select my_tenants_with('finance.view')));
alter policy jd_read on public.journal_drafts using ((tenant_id in (select my_tenants_with('finance.journal'))) OR (tenant_id in (select my_tenants_with('finance.post'))) OR (tenant_id in (select my_tenants_with('finance.view'))));
alter policy ex_read on public.expenses using (((tenant_id in (select my_tenants_with('expenses.create'))) OR (tenant_id in (select my_tenants_with('finance.view')))) AND ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b)));
alter policy sp_read on public.supplier_payments using ((tenant_id in (select my_tenants_with('payables.pay'))) OR (tenant_id in (select my_tenants_with('finance.view'))));
alter policy hubs_read on public.hubs using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy rl_read on public.recipe_lines using (tenant_id in (select my_tenant_ids()));
alter policy rl_write on public.recipe_lines using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy dc_read on public.delivery_channels using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy dc_write on public.delivery_channels using (tenant_id in (select my_tenants_with('settings.manage')));
alter policy ps_read on public.platform_settlements using (tenant_id in (select my_tenants_with('finance.view')));
alter policy we_read on public.webhook_endpoints using (tenant_id in (select my_tenants_with('settings.manage')));
alter policy eo_read on public.event_outbox using (tenant_id in (select my_tenants_with('settings.manage')));
alter policy ak_read on public.api_keys using (tenant_id in (select my_tenants_with('settings.manage')));
alter policy mg_read on public.modifier_groups using (tenant_id in (select my_tenant_ids()));
alter policy mg_write on public.modifier_groups using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy mo_read on public.modifier_options using (tenant_id in (select my_tenant_ids()));
alter policy mo_write on public.modifier_options using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy img_read on public.item_modifier_groups using (tenant_id in (select my_tenant_ids()));
alter policy img_write on public.item_modifier_groups using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy sb_read on public.stock_batches using ((tenant_id in (select my_tenants_with('inventory.view'))) OR (tenant_id in (select my_tenants_with('catalog.manage'))) OR (tenant_id in (select my_tenants_with('inventory.receive'))));
alter policy bm_read on public.batch_moves using ((tenant_id in (select my_tenants_with('inventory.view'))) OR (tenant_id in (select my_tenants_with('catalog.manage'))));
alter policy pr_read on public.promotions using (tenant_id in (select my_tenant_ids()));
alter policy pr_write on public.promotions using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy sh_read on public.staff_hours using (tenant_id in (select my_tenant_ids()));
alter policy sh_write on public.staff_hours using (tenant_id in (select my_tenants_with('staff.manage')));
alter policy ap_read on public.appointments using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy aps_read on public.appointment_services using (tenant_id in (select my_tenant_ids()));
alter policy pd_read on public.package_defs using (tenant_id in (select my_tenant_ids()));
alter policy pd_write on public.package_defs using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy cp_read on public.customer_packages using (tenant_id in (select my_tenant_ids()));
alter policy pu_read on public.package_uses using (tenant_id in (select my_tenant_ids()));
alter policy wo_read on public.work_orders using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy dt_read on public.dining_tables using (tenant_id in (select my_tenant_ids()));
alter policy dt_write on public.dining_tables using (tenant_id in (select my_tenants_with('settings.manage')));
alter policy oo_read on public.open_orders using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy ll_read on public.loyalty_ledger using (tenant_id in (select my_tenant_ids()));
alter policy gc_read on public.gift_cards using (tenant_id in (select my_tenant_ids()));
alter policy gcm_read on public.gift_card_moves using (tenant_id in (select my_tenant_ids()));
alter policy rs_read on public.reservations using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy wl_read on public.waitlist using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy oq_read on public.online_orders using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy dl_read on public.deliveries using (((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b)) OR ((driver_id = (select auth.uid())) AND (tenant_id in (select my_tenant_ids()))));
alter policy at_read on public.attendance using (((user_id = (select auth.uid())) AND (tenant_id in (select my_tenant_ids()))) OR (tenant_id in (select my_tenants_with('staff.manage'))) OR (tenant_id in (select my_tenants_with('reports.all'))));
alter policy up_own on public.user_prefs using ((user_id = (select auth.uid())) AND (tenant_id in (select my_tenant_ids())));
alter policy cm_read on public.cash_moves using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy pr_read on public.purchase_requests using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy si_read on public.supplier_invoices using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy prt_read on public.purchase_returns using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy pl_read on public.price_lists using (tenant_id in (select my_tenant_ids()));
alter policy pli_read on public.price_list_items using (tenant_id in (select my_tenant_ids()));
alter policy sd_read on public.sales_docs using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy ser_read on public.item_serials using (tenant_id in (select my_tenant_ids()));
alter policy dn_read on public.debit_notes using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy cc_read on public.cost_centers using (tenant_id in (select my_tenant_ids()));
alter policy cc_write on public.cost_centers using (tenant_id in (select my_tenants_with('finance.manage')));
alter policy bsl_read on public.bank_statement_lines using (tenant_id in (select my_tenants_with('finance.view')));
alter policy emp_read on public.employees using ((tenant_id in (select my_tenants_with('hr.manage'))) OR (tenant_id in (select my_tenants_with('payroll.run'))));
alter policy emp_write on public.employees using (tenant_id in (select my_tenants_with('hr.manage')));
alter policy lv_read on public.leave_requests using ((tenant_id in (select my_tenants_with('hr.manage'))) OR (tenant_id in (select my_tenants_with('payroll.run'))));
alter policy lv_write on public.leave_requests using (tenant_id in (select my_tenants_with('hr.manage')));
alter policy adv_read on public.employee_advances using ((tenant_id in (select my_tenants_with('hr.manage'))) OR (tenant_id in (select my_tenants_with('payroll.run'))));
alter policy pr_read on public.payroll_runs using (tenant_id in (select my_tenants_with('payroll.run')));
alter policy pl_read on public.payroll_lines using (tenant_id in (select my_tenants_with('payroll.run')));
alter policy lt_read on public.loyalty_tiers using (tenant_id in (select my_tenant_ids()));
alter policy lt_write on public.loyalty_tiers using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy pp_read on public.punch_programs using (tenant_id in (select my_tenant_ids()));
alter policy pp_write on public.punch_programs using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy pm_read on public.punch_moves using (tenant_id in (select my_tenant_ids()));
alter policy dz_read on public.delivery_zones using (tenant_id in (select my_tenant_ids()));
alter policy br_read on public.brands using (tenant_id in (select my_tenant_ids()));
alter policy br_write on public.brands using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy cn_read on public.customer_notes using (tenant_id in (select my_tenant_ids()));
alter policy ck_read on public.checklists using (tenant_id in (select my_tenant_ids()));
alter policy cr_read on public.checklist_runs using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy iph_read on public.item_price_history using (tenant_id in (select my_tenants_with('catalog.manage')));
alter policy sale_tips_read on public.sale_tips using ((tenant_id in (select my_tenant_ids())) AND ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b)));
alter policy rp_read on public.receipt_printers using ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b));
alter policy rp_write on public.receipt_printers using ((tenant_id in (select my_tenants_with('settings.manage'))) AND ((tenant_id, branch_id) in (select b.tenant_id, b.branch_id from my_branch_ids() b)));
alter policy tasks_insert on public.tasks with check (is_member(tenant_id) and (created_by = (select auth.uid())) and ((branch_id is null) or can_see_branch(tenant_id, branch_id)));
alter policy tasks_delete on public.tasks using (is_member(tenant_id) and ((created_by = (select auth.uid())) or has_perm(tenant_id, 'staff.manage')));

-- A line is read by whoever may read its sale; the sale carries its own rule.
alter policy lines_read on public.sale_lines using (exists (select 1 from sales s where s.id = sale_lines.sale_id));
-- A payment is read by whoever may read its sale, or the work order or delivery it was taken for. Deposits on work orders have no sale:
-- the owner could not read them, and the payment reports left them out although the money was in the drawer.
alter policy payments_read on public.payments using (
  exists (select 1 from sales s where s.id = payments.sale_id)
  or (sale_id is null and (exists (select 1 from work_orders w where w.id = payments.work_order_id) or exists (select 1 from deliveries d where d.id = payments.delivery_id))));

-- Sales reports asked a function for the prepaid part (gift cards, packages) of each sale, up to five times per sale. It is one join now.
create or replace view public.v_daily_sales with (security_invoker = true) as
SELECT s.tenant_id,
    s.branch_id,
    ((s.created_at AT TIME ZONE b.timezone))::date AS day,
    count(*) FILTER (WHERE (s.doc_type = 'invoice'::doc_type)) AS invoices,
    count(*) FILTER (WHERE (s.doc_type = 'credit_note'::doc_type)) AS credit_notes,
    COALESCE(sum((s.total - v.amount)) FILTER (WHERE (s.doc_type = 'invoice'::doc_type)), (0)::numeric) AS gross_sales,
    COALESCE(sum((s.total - v.amount)) FILTER (WHERE (s.doc_type = 'credit_note'::doc_type)), (0)::numeric) AS refunds,
    COALESCE(sum((
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN 1
            ELSE '-1'::integer
        END * (s.total - v.amount))), (0)::numeric) AS net_sales,
    COALESCE(sum(
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN s.tax_total
            ELSE (- s.tax_total)
        END), (0)::numeric) AS tax,
    COALESCE(sum(s.discount_total) FILTER (WHERE (s.doc_type = 'invoice'::doc_type)), (0)::numeric) AS discounts,
    COALESCE(sum((
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN 1
            ELSE '-1'::integer
        END * v.amount)), (0)::numeric) AS prepaid_sold
   FROM ((sales s
     JOIN branches b ON ((b.id = s.branch_id)))
     CROSS JOIN LATERAL ( SELECT COALESCE(sum(vl.line_total), (0)::numeric)::bigint AS amount
           FROM (sale_lines vl JOIN items vi ON ((vi.id = vl.item_id)))
          WHERE ((vl.sale_id = s.id) AND (vi.item_type = ANY (ARRAY['gift_card'::text, 'package'::text])))) v)
  GROUP BY s.tenant_id, s.branch_id, (((s.created_at AT TIME ZONE b.timezone))::date);

create or replace view public.v_hourly_sales with (security_invoker = true) as
SELECT s.tenant_id,
    s.branch_id,
    ((s.created_at AT TIME ZONE b.timezone))::date AS day,
    (EXTRACT(hour FROM (s.created_at AT TIME ZONE b.timezone)))::integer AS hour,
    sum((
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN 1
            ELSE '-1'::integer
        END * (s.total - v.amount))) AS net_sales,
    count(*) AS docs
   FROM ((sales s
     JOIN branches b ON ((b.id = s.branch_id)))
     CROSS JOIN LATERAL ( SELECT COALESCE(sum(vl.line_total), (0)::numeric)::bigint AS amount
           FROM (sale_lines vl JOIN items vi ON ((vi.id = vl.item_id)))
          WHERE ((vl.sale_id = s.id) AND (vi.item_type = ANY (ARRAY['gift_card'::text, 'package'::text])))) v)
  GROUP BY s.tenant_id, s.branch_id, (((s.created_at AT TIME ZONE b.timezone))::date), ((EXTRACT(hour FROM (s.created_at AT TIME ZONE b.timezone)))::integer);

create or replace view public.v_rep_sales with (security_invoker = true) as
SELECT s.tenant_id,
    s.branch_id,
    ((s.created_at AT TIME ZONE b.timezone))::date AS day,
    (EXTRACT(hour FROM (s.created_at AT TIME ZONE b.timezone)))::integer AS hour,
    (EXTRACT(isodow FROM (s.created_at AT TIME ZONE b.timezone)))::integer AS weekday,
    s.created_by,
    COALESCE(mb.display_name, ''::text) AS cashier,
    count(*) FILTER (WHERE (s.doc_type = 'invoice'::doc_type)) AS invoices,
    count(*) FILTER (WHERE (s.doc_type = 'credit_note'::doc_type)) AS credit_notes,
    count(*) FILTER (WHERE ((s.doc_type = 'invoice'::doc_type) AND (s.discount_total > 0))) AS discounted,
    (COALESCE(sum((s.total - v.amount)) FILTER (WHERE (s.doc_type = 'invoice'::doc_type)), (0)::numeric))::bigint AS gross_sales,
    (COALESCE(sum((s.total - v.amount)) FILTER (WHERE (s.doc_type = 'credit_note'::doc_type)), (0)::numeric))::bigint AS refunds,
    (COALESCE(sum((
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN 1
            ELSE '-1'::integer
        END * (s.total - v.amount))), (0)::numeric))::bigint AS net_sales,
    (COALESCE(sum(
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN s.tax_total
            ELSE (- s.tax_total)
        END), (0)::numeric))::bigint AS tax,
    (COALESCE(sum(s.discount_total) FILTER (WHERE (s.doc_type = 'invoice'::doc_type)), (0)::numeric))::bigint AS discounts,
    (COALESCE(sum((
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN 1
            ELSE '-1'::integer
        END * v.amount)), (0)::numeric))::bigint AS prepaid_sold
   FROM (((sales s
     JOIN branches b ON ((b.id = s.branch_id)))
     LEFT JOIN memberships mb ON (((mb.tenant_id = s.tenant_id) AND (mb.user_id = s.created_by))))
     CROSS JOIN LATERAL ( SELECT COALESCE(sum(vl.line_total), (0)::numeric)::bigint AS amount
           FROM (sale_lines vl JOIN items vi ON ((vi.id = vl.item_id)))
          WHERE ((vl.sale_id = s.id) AND (vi.item_type = ANY (ARRAY['gift_card'::text, 'package'::text])))) v)
  GROUP BY s.tenant_id, s.branch_id, (((s.created_at AT TIME ZONE b.timezone))::date), ((EXTRACT(hour FROM (s.created_at AT TIME ZONE b.timezone)))::integer), ((EXTRACT(isodow FROM (s.created_at AT TIME ZONE b.timezone)))::integer), s.created_by, COALESCE(mb.display_name, ''::text);

create or replace view public.v_rep_customer_sales with (security_invoker = true) as
SELECT s.tenant_id,
    s.branch_id,
    ((s.created_at AT TIME ZONE b.timezone))::date AS day,
    s.customer_id,
    cu.name AS customer,
    cu.phone,
    count(*) FILTER (WHERE (s.doc_type = 'invoice'::doc_type)) AS invoices,
    count(*) FILTER (WHERE (s.doc_type = 'credit_note'::doc_type)) AS credit_notes,
    (COALESCE(sum((s.total - v.amount)) FILTER (WHERE (s.doc_type = 'invoice'::doc_type)), (0)::numeric))::bigint AS gross_sales,
    (COALESCE(sum((s.total - v.amount)) FILTER (WHERE (s.doc_type = 'credit_note'::doc_type)), (0)::numeric))::bigint AS refunds,
    (COALESCE(sum((
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN 1
            ELSE '-1'::integer
        END * (s.total - v.amount))), (0)::numeric))::bigint AS net_sales,
    (COALESCE(sum(
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN s.tax_total
            ELSE (- s.tax_total)
        END), (0)::numeric))::bigint AS tax,
    (COALESCE(sum((
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN 1
            ELSE '-1'::integer
        END * v.amount)), (0)::numeric))::bigint AS prepaid_sold,
    (COALESCE(sum((
        CASE
            WHEN (s.doc_type = 'invoice'::doc_type) THEN 1
            ELSE '-1'::integer
        END * (s.total - s.paid_total))), (0)::numeric))::bigint AS unpaid
   FROM (((sales s
     JOIN branches b ON ((b.id = s.branch_id)))
     LEFT JOIN customers cu ON ((cu.id = s.customer_id)))
     CROSS JOIN LATERAL ( SELECT COALESCE(sum(vl.line_total), (0)::numeric)::bigint AS amount
           FROM (sale_lines vl JOIN items vi ON ((vi.id = vl.item_id)))
          WHERE ((vl.sale_id = s.id) AND (vi.item_type = ANY (ARRAY['gift_card'::text, 'package'::text])))) v)
  GROUP BY s.tenant_id, s.branch_id, (((s.created_at AT TIME ZONE b.timezone))::date), s.customer_id, cu.name, cu.phone;

-- ---------- 3. used inside the database only
revoke execute on function public.promo_allowance(uuid, timestamptz, jsonb, text) from public, anon, authenticated;
revoke execute on function public.role_has(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.role_limit(uuid, text, text) from public, anon, authenticated;

-- ---------- 4. staff links
-- the rights a link without an address may carry, in one place
create or replace function public._front_line_role(p_tenant uuid, p_role text) returns boolean
language sql stable set search_path = public as $$
  select not exists (select 1 from role_permissions rp where rp.tenant_id = p_tenant and rp.role = p_role
    and rp.permission not in ('sale.create', 'sale.discount', 'sale.refund', 'sale.open_item', 'payments.receive', 'kds.view', 'kds.bump',
                              'inventory.view', 'inventory.receive', 'purchase.request', 'shift.view_expected')) $$;
revoke execute on function public._front_line_role(uuid, text) from public, anon, authenticated;

do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.accept_staff_invite(text)'::regprocedure);
  if position('_front_line_role' in d) = 0 then
    n := replace(d, '  if exists (select 1 from memberships where tenant_id = i.tenant_id and user_id = v_uid) then',
$n$  if i.email is null and not _front_line_role(i.tenant_id, i.role) then
    raise exception 'this role has more rights now: ask for a new link made for your e-mail' using errcode = 'ZT422';
  end if;
  if exists (select 1 from memberships where tenant_id = i.tenant_id and user_id = v_uid) then$n$);
    if n = d then raise exception 'accept_staff_invite: the place for the check was not found'; end if;
    execute n;
  end if;
end $$;
