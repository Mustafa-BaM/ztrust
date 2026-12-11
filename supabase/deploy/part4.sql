-- Z Trust deploy · part4.sql · run in Supabase SQL Editor, in order (part 1 → 4), on an empty project

-- ===================================================== 20261118000020_p1_operations.sql
-- Z Trust · P1 before launch
--   cash in / cash out in the shift (and an X report), price change with its own permission, exchanges,
--   customer and supplier statements, a cash ceiling per invoice, supplier invoices with three-way matching,
--   purchase requests and returns to suppliers.
-- Built on the schema as of 0018; every new function is granted explicitly.

-- ================================================================ accounts
insert into public.coa_template(system_key, code, name_en, name_ar, type, section) values
  ('cash_safe',         '1012', 'Cash in safe',                 'نقدية في الخزنة',               'asset',   'current_asset'),
  ('exchange_clearing', '1075', 'Exchanges clearing',           'حساب وسيط للاستبدال',           'asset',   'current_asset'),
  ('purchase_variance', '5150', 'Purchase price variance',      'فروقات أسعار الشراء',           'expense', 'cogs')
on conflict (system_key) do nothing;
insert into public.accounts(tenant_id, code, name_en, name_ar, type, system_key)
select t.id, c.code, c.name_en, c.name_ar, c.type, c.system_key from public.tenants t cross join public.coa_template c
 where c.system_key in ('cash_safe','exchange_clearing','purchase_variance') on conflict do nothing;

create or replace function public._tender_account(p_tender public.tender_type) returns text
language sql immutable as $$
  select case p_tender::text
    when 'cash' then 'cash' when 'card' then 'card_clearing' when 'bank_transfer' then 'bank' when 'store_credit' then 'store_credit'
    when 'on_account' then 'ar' when 'payment_link' then 'ar' when 'platform' then 'platform_clearing'
    when 'package' then 'deferred_revenue' when 'deposit' then 'customer_deposits' when 'loyalty' then 'exp_loyalty'
    when 'gift_card' then 'gift_cards' when 'cod' then 'cod_clearing' when 'exchange' then 'exchange_clearing'
    else 'other_clearing' end;
$$;

-- ================================================================ permissions
insert into public.permission_catalog(key, module, name_en, name_ar, limit_kind, sort) values
  ('sale.price',        'sales',      'Change the selling price on the POS', 'تغيير سعر البيع في نقطة البيع', null, 6),
  ('drawer.cash_move',  'sales',      'Cash in / cash out of the drawer (max amount)', 'إيداع وسحب نقدي من الدرج (حد أقصى)', 'money', 7),
  ('purchase.request',  'purchasing', 'Request purchases', 'طلب شراء', null, 34)
on conflict (key) do nothing;
update public.role_templates set perms = perms || '{"sale.price":null,"drawer.cash_move":50}' where key = 'supervisor';
update public.role_templates set perms = perms || '{"sale.price":null,"drawer.cash_move":null,"purchase.request":null}' where key = 'manager';
update public.role_templates set perms = perms || '{"purchase.request":null}' where key in ('storekeeper','purchasing');
insert into public.role_permissions(tenant_id, role, permission, limit_value)
select r.tenant_id, r.key, x.perm, case when x.lim is null then null else x.lim * power(10, t.currency_decimals) end
  from public.roles r join public.tenants t on t.id = r.tenant_id
  join (values ('supervisor','sale.price',null::numeric),('supervisor','drawer.cash_move',50),
               ('manager','sale.price',null),('manager','drawer.cash_move',null),('manager','purchase.request',null),
               ('storekeeper','purchase.request',null),('purchasing','purchase.request',null)) x(role, perm, lim) on x.role = r.key
on conflict do nothing;

-- ================================================================ document numbers for the new documents
create table public.doc_counters (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  prefix    text not null,
  next_no   bigint not null default 1,
  primary key (tenant_id, branch_id, prefix)
);
alter table public.doc_counters enable row level security;

create or replace function public._doc_no(p_tenant uuid, p_branch uuid, p_prefix text) returns text
language plpgsql security definer set search_path = public as $$
declare v_no bigint;
begin
  insert into doc_counters(tenant_id, branch_id, prefix, next_no) values (p_tenant, p_branch, p_prefix, 2)
  on conflict (tenant_id, branch_id, prefix) do update set next_no = doc_counters.next_no + 1
  returning next_no - 1 into v_no;
  return (select code from branches where id = p_branch) || '-' || p_prefix || '-' || lpad(v_no::text, 5, '0');
end $$;

-- ================================================================ cash in / cash out
create table public.cash_moves (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id),
  shift_id    uuid not null references public.shifts(id),
  kind        text not null check (kind in ('in','out')),
  amount      bigint not null check (amount > 0),
  counter     text not null check (counter in ('safe','bank','expense','owner','exchange')),
  account_id  uuid references public.accounts(id),
  reason      text not null,
  sale_id     uuid references public.sales(id),
  approved_by uuid,
  created_by  uuid,
  created_at  timestamptz not null default now()
);
create index on public.cash_moves(shift_id);
alter table public.cash_moves enable row level security;
create policy cm_read on public.cash_moves for select using (can_see_branch(tenant_id, branch_id));
grant select on public.cash_moves to authenticated;

/** Cash put into or taken out of the drawer during a shift. Out: to the safe, the bank, or paid for an expense. In: from the safe, the bank or the owner. */
create or replace function public.cash_move(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s shifts%rowtype; v_kind text := p->>'kind'; v_amt bigint := (p->>'amount')::bigint; v_counter text := coalesce(p->>'counter','safe');
        v_reason text := nullif(trim(coalesce(p->>'reason','')),''); v_acct uuid; a accounts%rowtype; v_appr uuid; v_id uuid := gen_random_uuid(); v_key text;
begin
  select * into s from shifts where id = (p->>'shift_id')::uuid for update;
  if not found or not can_see_branch(s.tenant_id, s.branch_id) then raise exception 'shift not found'; end if;
  if s.closed_at is not null then raise exception 'the shift is closed' using errcode = 'ZT422'; end if;
  if v_kind not in ('in','out') then raise exception 'choose cash in or cash out' using errcode = 'ZT422'; end if;
  if v_amt is null or v_amt <= 0 then raise exception 'amount must be positive' using errcode = 'ZT422'; end if;
  if v_reason is null then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  if v_counter not in ('safe','bank','expense','owner') then raise exception 'unknown destination' using errcode = 'ZT422'; end if;
  if v_counter = 'expense' and v_kind <> 'out' then raise exception 'expenses are paid out of the drawer' using errcode = 'ZT422'; end if;
  v_appr := _require(s.tenant_id, 'drawer.cash_move', v_amt, p->>'approver_pin');
  if v_kind = 'out' and v_amt > s.opening_float + coalesce((select sum(amount) from payments where shift_id = s.id and tender = 'cash' and status = 'captured'), 0)
       + coalesce((select sum(case when kind = 'in' then amount else -amount end) from cash_moves where shift_id = s.id), 0) then
    raise exception 'there is not that much cash in the drawer' using errcode = 'ZT422'; end if;
  if v_counter = 'expense' then
    select * into a from accounts where id = (p->>'account_id')::uuid and tenant_id = s.tenant_id and is_active;
    if not found or a.section not in ('operating_expense','other_expense','cogs') then raise exception 'choose an expense account' using errcode = 'ZT422'; end if;
    v_acct := a.id;
  end if;
  v_key := case v_counter when 'safe' then 'cash_safe' when 'bank' then 'bank' when 'owner' then 'equity' else null end;
  insert into cash_moves(id, tenant_id, branch_id, shift_id, kind, amount, counter, account_id, reason, approved_by, created_by)
  values (v_id, s.tenant_id, s.branch_id, s.id, v_kind, v_amt, v_counter, v_acct, v_reason, v_appr, auth.uid());
  perform _post(s.tenant_id, s.branch_id, 'cash_move', v_id, v_reason, case when v_kind = 'out'
    then jsonb_build_array(case when v_acct is not null then jsonb_build_object('account_id', v_acct, 'debit', v_amt) else jsonb_build_object('key', v_key, 'debit', v_amt) end,
                           jsonb_build_object('key','cash','credit', v_amt))
    else jsonb_build_array(jsonb_build_object('key','cash','debit', v_amt), jsonb_build_object('key', v_key, 'credit', v_amt)) end);
  perform _audit(s.tenant_id, s.branch_id, 'drawer.cash_' || v_kind, 'shift', s.id, v_amt, v_reason, v_appr, jsonb_build_object('to', v_counter));
  return shift_summary(s.id);
end $$;
grant execute on function public.cash_move(jsonb) to authenticated;

/** Cash the drawer should hold: float + cash sales and refunds + cash in − cash out. */
create or replace function public._expected_cash(p_shift uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select s.opening_float
       + coalesce((select sum(amount) from payments where shift_id = s.id and tender = 'cash' and status = 'captured'), 0)
       + coalesce((select sum(case when kind = 'in' then amount else -amount end) from cash_moves where shift_id = s.id), 0)
  from shifts s where s.id = p_shift;
$$;

create or replace function public.shift_summary(p_shift uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s shifts%rowtype; v jsonb; v_show boolean;
begin
  select * into s from shifts where id = p_shift;
  if not found or not can_see_branch(s.tenant_id, s.branch_id) then raise exception 'shift not found'; end if;
  v_show := s.closed_at is not null or has_perm(s.tenant_id, 'shift.view_expected');
  select jsonb_build_object(
    'shift', to_jsonb(s) - case when v_show then 'x' else 'expected_cash' end,
    'invoices', (select count(*) from sales where shift_id = s.id and doc_type='invoice'),
    'credit_notes', (select count(*) from sales where shift_id = s.id and doc_type='credit_note'),
    'sales_total', (select coalesce(sum(total),0) from sales where shift_id = s.id and doc_type='invoice'),
    'refunds_total', (select coalesce(sum(total),0) from sales where shift_id = s.id and doc_type='credit_note'),
    'discounts_total', (select coalesce(sum(discount_total),0) from sales where shift_id = s.id and doc_type='invoice'),
    'tax_total', (select coalesce(sum(case when doc_type='invoice' then tax_total else -tax_total end),0) from sales where shift_id = s.id),
    'tenders', (select coalesce(jsonb_object_agg(tender, amt),'{}') from
                 (select p.tender, sum(p.amount) amt from payments p where p.shift_id = s.id group by p.tender) t),
    'methods', (select coalesce(jsonb_object_agg(m, amt),'{}') from
                 (select coalesce(p.method, p.tender::text) m, sum(p.amount) amt from payments p where p.shift_id = s.id and p.tender = 'card' group by 1) t),
    'cash_in', (select coalesce(sum(amount),0) from cash_moves where shift_id = s.id and kind = 'in'),
    'cash_out', (select coalesce(sum(amount),0) from cash_moves where shift_id = s.id and kind = 'out'),
    'moves', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'amount', amount, 'counter', counter, 'reason', reason, 'at', created_at) order by created_at), '[]')
                from cash_moves where shift_id = s.id),
    'expected_cash', case when v_show then _expected_cash(s.id) end,
    'printed_at', now()
  ) into v;
  return v;
end $$;

create or replace function public.close_shift(p_shift uuid, p_counted bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s shifts%rowtype; v_expected bigint; v_var bigint;
begin
  select * into s from shifts where id = p_shift for update;
  if not found or not can_see_branch(s.tenant_id, s.branch_id) then raise exception 'shift not found'; end if;
  if s.closed_at is not null then raise exception 'shift already closed'; end if;
  if s.opened_by <> auth.uid() then perform _require(s.tenant_id, 'shift.view_expected', null, null); end if;

  v_expected := _expected_cash(s.id);
  v_var := p_counted - v_expected;
  update shifts set closed_at = now(), closed_by = auth.uid(), expected_cash = v_expected,
                    counted_cash = p_counted, variance = v_var where id = s.id;
  if v_var <> 0 then
    perform _post(s.tenant_id, s.branch_id, 'shift_variance', s.id, 'Cash over/short',
      case when v_var > 0
        then jsonb_build_array(jsonb_build_object('key','cash','debit',v_var), jsonb_build_object('key','cash_over_short','credit',v_var))
        else jsonb_build_array(jsonb_build_object('key','cash_over_short','debit',-v_var), jsonb_build_object('key','cash','credit',-v_var)) end);
    perform _audit(s.tenant_id, s.branch_id, 'shift.variance', 'shift', s.id, v_var, null, null);
  end if;
  return shift_summary(s.id);
end $$;

-- ================================================================ selling price per customer (price lists, see 0021) — placeholder that 0021 replaces
create or replace function public._list_price(p_tenant uuid, p_customer uuid, p_item uuid) returns bigint
language sql stable security definer set search_path = public as $$ select null::bigint $$;

-- ================================================================ statements of account
/** Customer (AR) or supplier (AP) statement: opening balance, every posting with a running balance. */
create or replace function public.party_statement(p_tenant uuid, p_kind text, p_party uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_acct uuid; v_open bigint; v_rows jsonb; v_sign int := case when p_kind = 'ar' then 1 else -1 end;
begin
  if not is_member(p_tenant) then raise exception 'not a member of this business' using errcode = '42501'; end if;
  if p_kind = 'ar' then
    if not (has_perm(p_tenant, 'payments.receive') or has_perm(p_tenant, 'customers.manage') or has_perm(p_tenant, 'finance.view')) then raise exception 'not allowed' using errcode = '42501'; end if;
  elsif p_kind = 'ap' then
    if not (has_perm(p_tenant, 'payables.pay') or has_perm(p_tenant, 'suppliers.manage') or has_perm(p_tenant, 'finance.view')) then raise exception 'not allowed' using errcode = '42501'; end if;
  else raise exception 'kind is ar or ap'; end if;
  v_acct := _acct(p_tenant, p_kind);
  select coalesce(sum(l.debit - l.credit), 0) * v_sign into v_open
    from journal_lines l join journal_entries e on e.id = l.entry_id
   where l.tenant_id = p_tenant and l.account_id = v_acct and e.entry_date < p_from
     and (case when p_kind = 'ar' then l.customer_id else l.supplier_id end) = p_party;
  select coalesce(jsonb_agg(r order by r.date, r.entry_no), '[]') into v_rows from (
    select e.entry_date as date, e.entry_no, e.source_type as source, coalesce(e.reference, e.memo) as ref, e.memo,
           l.debit, l.credit,
           v_open + sum((l.debit - l.credit) * v_sign) over (order by e.entry_date, e.entry_no, l.id) as balance
      from journal_lines l join journal_entries e on e.id = l.entry_id
     where l.tenant_id = p_tenant and l.account_id = v_acct and e.entry_date between p_from and p_to
       and (case when p_kind = 'ar' then l.customer_id else l.supplier_id end) = p_party) r;
  return jsonb_build_object('opening', v_open, 'rows', v_rows,
    'closing', v_open + coalesce((select sum(((x->>'debit')::bigint - (x->>'credit')::bigint) * v_sign) from jsonb_array_elements(v_rows) x), 0));
end $$;
grant execute on function public.party_statement(uuid, text, uuid, date, date) to authenticated;

-- ================================================================ purchase requests
create table public.purchase_requests (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  branch_id    uuid not null references public.branches(id),
  number       text not null,
  lines        jsonb not null,           -- [{item_id, qty, note}]
  note         text,
  status       text not null default 'pending' check (status in ('pending','approved','rejected','ordered')),
  po_id        uuid references public.purchase_orders(id),
  requested_by uuid,
  decided_by   uuid,
  decided_at   timestamptz,
  created_at   timestamptz not null default now()
);
alter table public.purchase_requests enable row level security;
create policy pr_read on public.purchase_requests for select using (can_see_branch(tenant_id, branch_id));
grant select on public.purchase_requests to authenticated;

create or replace function public.save_purchase_request(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (p->>'tenant_id')::uuid; v_branch uuid := (p->>'branch_id')::uuid; v_id uuid := gen_random_uuid(); e jsonb;
begin
  if not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  if not (has_perm(v_tenant, 'purchase.request') or has_perm(v_tenant, 'purchase.create')) then raise exception 'not allowed' using errcode = '42501'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]')) = 0 then raise exception 'add at least one item' using errcode = 'ZT422'; end if;
  for e in select * from jsonb_array_elements(p->'lines') loop
    if not exists (select 1 from items where id = (e->>'item_id')::uuid and tenant_id = v_tenant) or coalesce((e->>'qty')::numeric, 0) <= 0 then
      raise exception 'check the items and quantities' using errcode = 'ZT422'; end if;
  end loop;
  insert into purchase_requests(id, tenant_id, branch_id, number, lines, note, requested_by)
  values (v_id, v_tenant, v_branch, _doc_no(v_tenant, v_branch, 'REQ'), p->'lines', nullif(p->>'note',''), auth.uid());
  return v_id;
end $$;
grant execute on function public.save_purchase_request(jsonb) to authenticated;

create or replace function public.decide_purchase_request(p_id uuid, p_status text, p_po uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare r purchase_requests%rowtype;
begin
  select * into r from purchase_requests where id = p_id for update;
  if not found or not can_see_branch(r.tenant_id, r.branch_id) then raise exception 'request not found'; end if;
  perform _require(r.tenant_id, 'purchase.create', null, null);
  if p_status not in ('approved','rejected','ordered') then raise exception 'unknown status'; end if;
  if r.status in ('rejected','ordered') then raise exception 'this request is closed' using errcode = 'ZT422'; end if;
  update purchase_requests set status = p_status, decided_by = auth.uid(), decided_at = now(),
         po_id = coalesce(p_po, po_id) where id = r.id;
end $$;
grant execute on function public.decide_purchase_request(uuid, text, uuid) to authenticated;

-- ================================================================ supplier invoices with three-way matching
alter table public.purchase_order_lines add column if not exists billed_qty numeric(14,3) not null default 0;

create table public.supplier_invoices (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  branch_id    uuid not null references public.branches(id),
  supplier_id  uuid not null references public.suppliers(id),
  po_id        uuid references public.purchase_orders(id),
  number       text not null,             -- our reference
  supplier_no  text not null,             -- the supplier's invoice number
  invoice_date date not null,
  due_date     date,
  subtotal     bigint not null,
  vat          bigint not null default 0,
  total        bigint not null,
  expected     bigint not null,             -- billed qty × PO price
  variance     bigint not null default 0,   -- subtotal − expected
  match_status text not null check (match_status in ('matched','variance')),
  lines        jsonb not null,             -- [{po_line_id, item_id, name, qty, unit_cost, ordered, received, billed_before, po_cost}]
  approved_by  uuid,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  unique (tenant_id, supplier_id, supplier_no)
);
alter table public.supplier_invoices enable row level security;
create policy si_read on public.supplier_invoices for select using (can_see_branch(tenant_id, branch_id));
grant select on public.supplier_invoices to authenticated;

/**
 * The supplier's bill for a purchase order. Each line is checked against what was ordered (price) and what was received (quantity).
 * Stock and the payable were booked at the goods receipt at the order price, so the bill only adds VAT and any price difference.
 * A bill that does not match needs someone who can approve purchases.
 */
create or replace function public.record_supplier_invoice(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o purchase_orders%rowtype; ol purchase_order_lines%rowtype; e jsonb; v_qty numeric; v_cost bigint;
        v_sub bigint := 0; v_exp bigint := 0; v_vat bigint := greatest(coalesce((p->>'vat')::bigint, 0), 0); v_lines jsonb := '[]';
        v_bad boolean := false; v_id uuid := gen_random_uuid(); v_appr uuid; v_no text; v_var bigint;
begin
  select * into o from purchase_orders where id = (p->>'po_id')::uuid for update;
  if not found or not can_see_branch(o.tenant_id, o.branch_id) then raise exception 'purchase order not found'; end if;
  if not (has_perm(o.tenant_id, 'payables.pay') or has_perm(o.tenant_id, 'purchase.create') or has_perm(o.tenant_id, 'finance.journal')) then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(trim(p->>'supplier_no'),'') = '' then raise exception 'enter the supplier''s invoice number' using errcode = 'ZT422'; end if;
  if exists (select 1 from supplier_invoices where tenant_id = o.tenant_id and supplier_id = o.supplier_id and supplier_no = trim(p->>'supplier_no')) then
    raise exception 'this supplier invoice is already recorded' using errcode = 'ZT422'; end if;

  for e in select * from jsonb_array_elements(coalesce(p->'lines','[]')) loop
    v_qty := (e->>'qty')::numeric; v_cost := (e->>'unit_cost')::bigint;
    if v_qty is null or v_qty <= 0 then continue; end if;
    if v_cost is null or v_cost < 0 then raise exception 'enter the billed price' using errcode = 'ZT422'; end if;
    select * into ol from purchase_order_lines where id = (e->>'po_line_id')::uuid and po_id = o.id for update;
    if not found then raise exception 'line not on this order'; end if;
    if ol.billed_qty + v_qty > ol.received_qty or v_cost <> ol.unit_cost then v_bad := true; end if;
    v_sub := v_sub + round(v_qty * v_cost)::bigint; v_exp := v_exp + round(v_qty * ol.unit_cost)::bigint;
    v_lines := v_lines || jsonb_build_object('po_line_id', ol.id, 'item_id', ol.item_id, 'name', (select name from items where id = ol.item_id),
      'qty', v_qty, 'unit_cost', v_cost, 'ordered', ol.qty, 'received', ol.received_qty, 'billed_before', ol.billed_qty, 'po_cost', ol.unit_cost);
    update purchase_order_lines set billed_qty = billed_qty + v_qty where id = ol.id;
  end loop;
  if jsonb_array_length(v_lines) = 0 then raise exception 'enter at least one billed quantity' using errcode = 'ZT422'; end if;
  if v_bad then v_appr := _require(o.tenant_id, 'purchase.approve', null, p->>'approver_pin'); end if;
  v_var := v_sub - v_exp;
  v_no := _doc_no(o.tenant_id, o.branch_id, 'BILL');
  insert into supplier_invoices(id, tenant_id, branch_id, supplier_id, po_id, number, supplier_no, invoice_date, due_date, subtotal, vat, total,
                                expected, variance, match_status, lines, approved_by, created_by)
  values (v_id, o.tenant_id, o.branch_id, o.supplier_id, o.id, v_no, trim(p->>'supplier_no'), coalesce(nullif(p->>'invoice_date','')::date, current_date),
          coalesce(nullif(p->>'due_date','')::date, coalesce(nullif(p->>'invoice_date','')::date, current_date) + coalesce((select payment_terms_days from suppliers where id = o.supplier_id), 0)),
          v_sub, v_vat, v_sub + v_vat, v_exp, v_var, case when v_bad then 'variance' else 'matched' end, v_lines, v_appr, auth.uid());
  -- the receipt booked qty × order price; the bill adds VAT and the price difference
  perform _post_ex(o.tenant_id, o.branch_id, 'supplier_invoice', v_id, v_no || ' · ' || trim(p->>'supplier_no'), jsonb_build_array(
      jsonb_build_object('key','vat_input','debit', v_vat),
      jsonb_build_object('key','purchase_variance','debit', greatest(v_var, 0)),
      jsonb_build_object('key','purchase_variance','credit', greatest(-v_var, 0)),
      jsonb_build_object('key','ap','credit', v_vat + greatest(v_var, 0), 'supplier_id', o.supplier_id),
      jsonb_build_object('key','ap','debit', greatest(-v_var, 0), 'supplier_id', o.supplier_id)),
    coalesce(nullif(p->>'invoice_date','')::date, current_date), trim(p->>'supplier_no'));
  if v_bad then perform _audit(o.tenant_id, o.branch_id, 'purchase.bill_variance', 'purchase_order', o.id, v_var, trim(p->>'supplier_no'), v_appr); end if;
  return jsonb_build_object('id', v_id, 'number', v_no, 'match_status', case when v_bad then 'variance' else 'matched' end, 'variance', v_var);
end $$;
grant execute on function public.record_supplier_invoice(jsonb) to authenticated;

-- ================================================================ returns to suppliers
alter table public.stock_movements drop constraint if exists stock_movements_reason_check;
alter table public.stock_movements add constraint stock_movements_reason_check
  check (reason in ('sale','refund','adjustment','receipt','count','transfer_in','transfer_out','production','supplier_return'));

create table public.purchase_returns (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id),
  supplier_id uuid not null references public.suppliers(id),
  po_id       uuid references public.purchase_orders(id),
  number      text not null,
  reason      text not null,
  lines       jsonb not null,          -- [{item_id, name, qty, unit_cost, stock_cost}]
  total       bigint not null,
  vat         bigint not null default 0,
  created_by  uuid,
  created_at  timestamptz not null default now()
);
alter table public.purchase_returns enable row level security;
create policy prt_read on public.purchase_returns for select using (can_see_branch(tenant_id, branch_id));
grant select on public.purchase_returns to authenticated;

/** Goods sent back to the supplier: stock out at its average cost, the supplier owes us (debit note), price difference to purchase variance. */
create or replace function public.return_to_supplier(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (p->>'tenant_id')::uuid; v_branch uuid := (p->>'branch_id')::uuid; v_sup uuid := (p->>'supplier_id')::uuid;
        e jsonb; it items%rowtype; v_qty numeric; v_cost bigint; v_onhand numeric; v_val bigint := 0; v_stock bigint := 0;
        v_vat bigint := greatest(coalesce((p->>'vat')::bigint, 0), 0); v_lines jsonb := '[]'; v_id uuid := gen_random_uuid(); v_no text;
        v_reason text := nullif(trim(coalesce(p->>'reason','')),''); v_n int;
begin
  if not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(v_tenant, 'inventory.adjust', null, null);
  if not exists (select 1 from suppliers where id = v_sup and tenant_id = v_tenant) then raise exception 'unknown supplier'; end if;
  if v_reason is null then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  v_no := _doc_no(v_tenant, v_branch, 'RTV');
  for e in select * from jsonb_array_elements(coalesce(p->'lines','[]')) loop
    v_qty := (e->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then continue; end if;
    select * into it from items where id = (e->>'item_id')::uuid and tenant_id = v_tenant for update;
    if not found or not it.track_stock then raise exception 'only stock items can be returned to a supplier' using errcode = 'ZT422'; end if;
    select coalesce(sum(qty),0) into v_onhand from stock_movements where item_id = it.id and branch_id = v_branch;
    if v_qty > v_onhand then raise exception 'only % of % in stock', v_onhand, it.name using errcode = 'ZT422'; end if;
    v_cost := coalesce((e->>'unit_cost')::bigint, it.cost);
    insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, ref_id, unit_cost, note, created_by)
    values (v_tenant, v_branch, it.id, -v_qty, 'supplier_return', v_id, it.cost, v_no, auth.uid());
    if coalesce(it.track_serial, false) then
      if jsonb_array_length(coalesce(e->'serials','[]')) <> v_qty then raise exception 'enter one serial number per unit of %', it.name using errcode = 'ZT422'; end if;
      update item_serials set status = 'returned', source = v_no
       where tenant_id = v_tenant and item_id = it.id and status = 'in_stock' and upper(serial) in (select upper(trim(x)) from jsonb_array_elements_text(e->'serials') x);
      get diagnostics v_n = row_count;
      if v_n <> v_qty then raise exception 'a serial number of % is not in stock', it.name using errcode = 'ZT422'; end if;
    end if;
    v_val := v_val + round(v_qty * v_cost)::bigint; v_stock := v_stock + round(v_qty * it.cost)::bigint;
    v_lines := v_lines || jsonb_build_object('item_id', it.id, 'name', it.name, 'qty', v_qty, 'unit_cost', v_cost, 'stock_cost', it.cost);
  end loop;
  if jsonb_array_length(v_lines) = 0 then raise exception 'enter at least one quantity' using errcode = 'ZT422'; end if;
  insert into purchase_returns(id, tenant_id, branch_id, supplier_id, po_id, number, reason, lines, total, vat, created_by)
  values (v_id, v_tenant, v_branch, v_sup, nullif(p->>'po_id','')::uuid, v_no, v_reason, v_lines, v_val + v_vat, v_vat, auth.uid());
  perform _post(v_tenant, v_branch, 'purchase_return', v_id, v_no, jsonb_build_array(
    jsonb_build_object('key','ap','debit', v_val + v_vat, 'supplier_id', v_sup),
    jsonb_build_object('key','inventory','credit', v_stock),
    jsonb_build_object('key','vat_input','credit', v_vat),
    jsonb_build_object('key','purchase_variance','credit', greatest(v_val - v_stock, 0)),
    jsonb_build_object('key','purchase_variance','debit', greatest(v_stock - v_val, 0))));
  perform _audit(v_tenant, v_branch, 'purchase.return', 'supplier', v_sup, v_val + v_vat, v_reason, null, jsonb_build_object('number', v_no));
  return jsonb_build_object('id', v_id, 'number', v_no, 'total', v_val + v_vat);
end $$;
grant execute on function public.return_to_supplier(jsonb) to authenticated;

-- ================================================================ exchanges
/**
 * Return some lines of an invoice and sell new items in one step. The returned value pays for the new sale
 * (tender "exchange"); if the customer is owed more, the difference leaves the drawer as cash.
 * p = {refund: {refund_sale payload}, sale: {complete_sale payload incl. an "exchange" payment}}
 */
create or replace function public.exchange_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_cn jsonb; v_sale jsonb; v_ret bigint; v_used bigint; v_sid uuid; s shifts%rowtype;
begin
  v_cn := refund_sale((p->'refund') || jsonb_build_object('tender','exchange','cancel',false));
  v_ret := (v_cn->>'total')::bigint;
  v_used := coalesce((select sum((x->>'amount')::bigint) from jsonb_array_elements(p->'sale'->'payments') x where x->>'tender' = 'exchange'), 0);
  v_sale := complete_sale(p->'sale');
  if v_used <> least(v_ret, (v_sale->>'total')::bigint) then
    raise exception 'the exchange credit must be % (returned %, new sale %)', least(v_ret, (v_sale->>'total')::bigint), v_ret, v_sale->>'total' using errcode = 'ZT422'; end if;
  if v_ret > v_used then
    v_sid := nullif(p->'sale'->>'shift_id','')::uuid;
    select * into s from shifts where id = v_sid and closed_at is null;
    if not found then raise exception 'open a shift to pay the difference in cash' using errcode = 'ZT422'; end if;
    insert into cash_moves(tenant_id, branch_id, shift_id, kind, amount, counter, reason, sale_id, created_by)
    values (s.tenant_id, s.branch_id, s.id, 'out', v_ret - v_used, 'exchange', 'Exchange ' || (v_cn->>'number') || ' → ' || (v_sale->>'number'), (v_sale->>'id')::uuid, auth.uid());
    perform _post(s.tenant_id, s.branch_id, 'exchange_payout', (v_sale->>'id')::uuid, 'Exchange difference ' || (v_sale->>'number'), jsonb_build_array(
      jsonb_build_object('key','exchange_clearing','debit', v_ret - v_used), jsonb_build_object('key','cash','credit', v_ret - v_used)));
  end if;
  return jsonb_build_object('credit_note', v_cn, 'sale', v_sale, 'cash_back', greatest(v_ret - v_used, 0));
end $$;
grant execute on function public.exchange_sale(jsonb) to authenticated;


-- ===================================================== 20261118000021_p2_erp.sql
-- Z Trust · P2: price lists, quotations → sales orders → delivery notes → invoice, serial / IMEI numbers,
--   customer debit notes, cash flow statement, bank reconciliation, petty cash top-ups,
--   account hierarchy and cost centres. complete_sale / refund_sale / receive_po are re-issued at the end.

-- ================================================================ price lists
create table public.price_lists (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  name         text not null,
  name_ar      text,
  discount_pct numeric(5,2) not null default 0 check (discount_pct between 0 and 100),  -- for items without their own price
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);
create table public.price_list_items (
  list_id   uuid not null references public.price_lists(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  item_id   uuid not null references public.items(id) on delete cascade,
  price     bigint not null check (price >= 0),
  primary key (list_id, item_id)
);
alter table public.customers add column if not exists price_list_id uuid references public.price_lists(id) on delete set null;
alter table public.price_lists enable row level security;
alter table public.price_list_items enable row level security;
create policy pl_read on public.price_lists for select using (is_member(tenant_id));
create policy pli_read on public.price_list_items for select using (is_member(tenant_id));
grant select on public.price_lists, public.price_list_items to authenticated;

create or replace function public._list_price(p_tenant uuid, p_customer uuid, p_item uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(pli.price, case when pl.discount_pct > 0 then round(i.price * (100 - pl.discount_pct) / 100)::bigint end)
    from customers c join price_lists pl on pl.id = c.price_list_id and pl.is_active
    join items i on i.id = p_item and i.tenant_id = p_tenant
    left join price_list_items pli on pli.list_id = pl.id and pli.item_id = p_item
   where c.id = p_customer and c.tenant_id = p_tenant;
$$;

/** Create or update a price list and its item prices: p = {id?, tenant_id, name, name_ar, discount_pct, is_active, items: [{item_id, price}]} */
create or replace function public.save_price_list(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (p->>'tenant_id')::uuid; v_id uuid := coalesce(nullif(p->>'id','')::uuid, gen_random_uuid());
begin
  perform _require(v_tenant, 'catalog.manage', null, null);
  if coalesce(trim(p->>'name'),'') = '' then raise exception 'enter a name' using errcode = 'ZT422'; end if;
  insert into price_lists(id, tenant_id, name, name_ar, discount_pct, is_active)
  values (v_id, v_tenant, trim(p->>'name'), nullif(trim(p->>'name_ar'),''), coalesce((p->>'discount_pct')::numeric, 0), coalesce((p->>'is_active')::boolean, true))
  on conflict (id) do update set name = excluded.name, name_ar = excluded.name_ar, discount_pct = excluded.discount_pct, is_active = excluded.is_active
  where price_lists.tenant_id = v_tenant;
  if p ? 'items' then
    delete from price_list_items where list_id = v_id;
    insert into price_list_items(list_id, tenant_id, item_id, price)
    select v_id, v_tenant, (x->>'item_id')::uuid, (x->>'price')::bigint from jsonb_array_elements(p->'items') x
      join items i on i.id = (x->>'item_id')::uuid and i.tenant_id = v_tenant where (x->>'price') is not null;
  end if;
  return v_id;
end $$;
grant execute on function public.save_price_list(jsonb) to authenticated;

create or replace function public.set_customer_price_list(p_customer uuid, p_list uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c customers%rowtype;
begin
  select * into c from customers where id = p_customer;
  if not found then raise exception 'customer not found'; end if;
  perform _require(c.tenant_id, 'customers.manage', null, null);
  if p_list is not null and not exists (select 1 from price_lists where id = p_list and tenant_id = c.tenant_id) then raise exception 'unknown price list'; end if;
  update customers set price_list_id = p_list where id = c.id;
end $$;
grant execute on function public.set_customer_price_list(uuid, uuid) to authenticated;

-- ================================================================ quotations, sales orders, delivery notes
create table public.sales_docs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id),
  kind        text not null check (kind in ('quotation','order','delivery')),
  number      text not null,
  customer_id uuid references public.customers(id),
  status      text not null default 'draft' check (status in ('draft','sent','accepted','rejected','expired','open','delivered','invoiced','cancelled')),
  valid_until date,
  lines       jsonb not null,     -- [{item_id, name, name_ar, qty, unit_price, discount, tax_rate, net, tax, total}]
  subtotal    bigint not null default 0,
  discount    bigint not null default 0,
  tax         bigint not null default 0,
  total       bigint not null default 0,
  note        text,
  source_id   uuid references public.sales_docs(id),
  sale_id     uuid references public.sales(id),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index on public.sales_docs(tenant_id, kind, created_at desc);
alter table public.sales_docs enable row level security;
create policy sd_read on public.sales_docs for select using (can_see_branch(tenant_id, branch_id));
grant select on public.sales_docs to authenticated;

/** Quotation, sales order or delivery note (draft). Prices come from the customer's price list unless typed; totals are worked out here. */
create or replace function public.save_sales_doc(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t tenants%rowtype; v_branch uuid := (p->>'branch_id')::uuid; v_id uuid := nullif(p->>'id','')::uuid; d sales_docs%rowtype;
        v_kind text := coalesce(p->>'kind','quotation'); v_cust uuid := nullif(p->>'customer_id','')::uuid;
        l jsonb; it items%rowtype; v_qty numeric; v_price bigint; v_disc bigint; v_rate numeric; v_gross bigint; v_tax bigint; v_net bigint; v_tot bigint;
        v_lines jsonb := '[]'; v_sub bigint := 0; v_dsum bigint := 0; v_tsum bigint := 0; v_total bigint := 0;
begin
  select * into t from tenants where id = (p->>'tenant_id')::uuid;
  if not found or not can_see_branch(t.id, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(t.id, 'sale.create', null, null);
  if v_kind not in ('quotation','order','delivery') then raise exception 'unknown document'; end if;
  if v_cust is not null and not exists (select 1 from customers where id = v_cust and tenant_id = t.id) then raise exception 'unknown customer'; end if;
  if v_kind <> 'quotation' and v_cust is null then raise exception 'choose the customer' using errcode = 'ZT422'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]')) = 0 then raise exception 'add at least one item' using errcode = 'ZT422'; end if;
  for l in select * from jsonb_array_elements(p->'lines') loop
    select * into it from items where id = (l->>'item_id')::uuid and tenant_id = t.id;
    if not found then raise exception 'unknown item'; end if;
    v_qty := (l->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'quantity must be positive' using errcode = 'ZT422'; end if;
    v_price := coalesce((l->>'unit_price')::bigint, _list_price(t.id, v_cust, it.id), it.price);
    v_disc := greatest(coalesce((l->>'discount')::bigint, 0), 0);
    v_rate := coalesce(it.tax_rate, t.vat_rate);
    v_gross := round(v_qty * v_price)::bigint - v_disc;
    if v_gross < 0 then raise exception 'discount larger than line' using errcode = 'ZT422'; end if;
    if t.prices_include_tax then v_tax := round(v_gross * v_rate / (100 + v_rate))::bigint; v_net := v_gross - v_tax; v_tot := v_gross;
    else v_net := v_gross; v_tax := round(v_net * v_rate / 100)::bigint; v_tot := v_net + v_tax; end if;
    v_sub := v_sub + v_net; v_dsum := v_dsum + v_disc; v_tsum := v_tsum + v_tax; v_total := v_total + v_tot;
    v_lines := v_lines || jsonb_build_object('item_id', it.id, 'name', it.name, 'name_ar', it.name_ar, 'qty', v_qty, 'unit_price', v_price,
                 'discount', v_disc, 'tax_rate', v_rate, 'net', v_net, 'tax', v_tax, 'total', v_tot, 'note', nullif(l->>'note',''));
  end loop;
  if v_id is not null then
    select * into d from sales_docs where id = v_id and tenant_id = t.id for update;
    if not found then raise exception 'document not found'; end if;
    if d.status not in ('draft','sent','open') then raise exception 'this document can no longer be changed' using errcode = 'ZT422'; end if;
    update sales_docs set customer_id = v_cust, lines = v_lines, subtotal = v_sub, discount = v_dsum, tax = v_tsum, total = v_total,
           valid_until = nullif(p->>'valid_until','')::date, note = nullif(p->>'note',''), updated_at = now() where id = v_id;
  else
    v_id := gen_random_uuid();
    insert into sales_docs(id, tenant_id, branch_id, kind, number, customer_id, status, valid_until, lines, subtotal, discount, tax, total, note, source_id, created_by)
    values (v_id, t.id, v_branch, v_kind, _doc_no(t.id, v_branch, case v_kind when 'quotation' then 'QT' when 'order' then 'SO' else 'DN' end),
            v_cust, case when v_kind = 'quotation' then 'draft' else 'open' end,
            coalesce(nullif(p->>'valid_until','')::date, case when v_kind = 'quotation' then current_date + coalesce((t.settings->>'quote_valid_days')::int, 14) end),
            v_lines, v_sub, v_dsum, v_tsum, v_total, nullif(p->>'note',''), nullif(p->>'source_id','')::uuid, auth.uid());
  end if;
  return (select to_jsonb(x) from sales_docs x where id = v_id);
end $$;
grant execute on function public.save_sales_doc(jsonb) to authenticated;

/** Move a document forward: quotation → order, order → delivery note; or set its status (sent, accepted, rejected, cancelled, delivered). */
create or replace function public.advance_sales_doc(p_id uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d sales_docs%rowtype; v_new jsonb;
begin
  select * into d from sales_docs where id = p_id for update;
  if not found or not can_see_branch(d.tenant_id, d.branch_id) then raise exception 'document not found'; end if;
  perform _require(d.tenant_id, 'sale.create', null, null);
  if d.status in ('invoiced','cancelled','rejected') then raise exception 'this document is closed' using errcode = 'ZT422'; end if;
  if p_action = 'to_order' then
    if d.kind <> 'quotation' then raise exception 'only a quotation becomes an order'; end if;
    if d.customer_id is null then raise exception 'choose the customer on the quotation first' using errcode = 'ZT422'; end if;
    v_new := save_sales_doc(jsonb_build_object('tenant_id', d.tenant_id, 'branch_id', d.branch_id, 'kind', 'order', 'customer_id', d.customer_id,
               'lines', d.lines, 'note', d.note, 'source_id', d.id));
    update sales_docs set status = 'accepted', updated_at = now() where id = d.id;
    return v_new;
  elsif p_action = 'to_delivery' then
    if d.kind <> 'order' then raise exception 'only an order gets a delivery note'; end if;
    v_new := save_sales_doc(jsonb_build_object('tenant_id', d.tenant_id, 'branch_id', d.branch_id, 'kind', 'delivery', 'customer_id', d.customer_id,
               'lines', d.lines, 'note', d.note, 'source_id', d.id));
    update sales_docs set status = 'delivered', updated_at = now() where id = d.id;
    return v_new;
  elsif p_action in ('sent','accepted','rejected','cancelled','delivered') then
    update sales_docs set status = p_action, updated_at = now() where id = d.id;
    return (select to_jsonb(x) from sales_docs x where id = d.id);
  end if;
  raise exception 'unknown action';
end $$;
grant execute on function public.advance_sales_doc(uuid, text) to authenticated;

-- ================================================================ serial / IMEI numbers
alter table public.items add column if not exists track_serial boolean not null default false;
alter table public.items add column if not exists warranty_months int;
create table public.item_serials (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  item_id        uuid not null references public.items(id) on delete cascade,
  serial         text not null,
  branch_id      uuid references public.branches(id),
  status         text not null default 'in_stock' check (status in ('in_stock','sold','returned')),
  source         text,              -- goods receipt number, "opening stock", credit note
  sale_id        uuid references public.sales(id),
  sale_line_id   uuid,
  sold_at        timestamptz,
  warranty_until date,
  created_at     timestamptz not null default now(),
  unique (tenant_id, item_id, serial)
);
create index on public.item_serials(tenant_id, serial);
alter table public.item_serials enable row level security;
create policy ser_read on public.item_serials for select using (is_member(tenant_id));
grant select on public.item_serials to authenticated;

/** Register serial numbers already on the shelf (opening stock). Receipts register theirs automatically. */
create or replace function public.register_serials(p_item uuid, p_branch uuid, p_serials text[]) returns int
language plpgsql security definer set search_path = public as $$
declare it items%rowtype; v_n int;
begin
  select * into it from items where id = p_item;
  if not found or not can_see_branch(it.tenant_id, p_branch) then raise exception 'item not found'; end if;
  perform _require(it.tenant_id, 'inventory.adjust', null, null);
  insert into item_serials(tenant_id, item_id, serial, branch_id, source)
  select it.tenant_id, it.id, s, p_branch, 'opening stock' from (select distinct nullif(trim(x), '') s from unnest(p_serials) x) q where s is not null
  on conflict (tenant_id, item_id, serial) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
grant execute on function public.register_serials(uuid, uuid, text[]) to authenticated;

-- ================================================================ customer debit notes
create table public.debit_notes (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id),
  customer_id uuid not null references public.customers(id),
  number      text not null,
  reason      text not null,
  amount      bigint not null check (amount > 0),
  vat         bigint not null default 0,
  total       bigint not null,
  sale_id     uuid references public.sales(id),
  created_by  uuid,
  created_at  timestamptz not null default now()
);
alter table public.debit_notes enable row level security;
create policy dn_read on public.debit_notes for select using (can_see_branch(tenant_id, branch_id));
grant select on public.debit_notes to authenticated;

/** An extra charge to a customer's account after the invoice (price correction, delivery, late fee). */
create or replace function public.customer_debit_note(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (p->>'tenant_id')::uuid; v_branch uuid := (p->>'branch_id')::uuid; v_cust uuid := (p->>'customer_id')::uuid;
        v_amt bigint := (p->>'amount')::bigint; v_vat bigint := greatest(coalesce((p->>'vat')::bigint, 0), 0); v_id uuid := gen_random_uuid(); v_no text;
        v_reason text := nullif(trim(coalesce(p->>'reason','')),'');
begin
  if not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(v_tenant, 'finance.journal', null, null);
  if not exists (select 1 from customers where id = v_cust and tenant_id = v_tenant) then raise exception 'unknown customer'; end if;
  if v_amt is null or v_amt <= 0 then raise exception 'amount must be positive' using errcode = 'ZT422'; end if;
  if v_reason is null then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  v_no := _doc_no(v_tenant, v_branch, 'DBN');
  insert into debit_notes(id, tenant_id, branch_id, customer_id, number, reason, amount, vat, total, sale_id, created_by)
  values (v_id, v_tenant, v_branch, v_cust, v_no, v_reason, v_amt, v_vat, v_amt + v_vat, nullif(p->>'sale_id','')::uuid, auth.uid());
  perform _post_ex(v_tenant, v_branch, 'debit_note', v_id, v_reason, jsonb_build_array(
    jsonb_build_object('key','ar','debit', v_amt + v_vat, 'customer_id', v_cust),
    jsonb_build_object('key', case when coalesce(p->>'kind','income') = 'sales' then 'sales' else 'other_income' end, 'credit', v_amt),
    jsonb_build_object('key','vat_payable','credit', v_vat)), current_date, v_no);
  perform _audit(v_tenant, v_branch, 'customer.debit_note', 'customer', v_cust, v_amt + v_vat, v_reason, null, jsonb_build_object('number', v_no));
  return jsonb_build_object('id', v_id, 'number', v_no, 'total', v_amt + v_vat);
end $$;
grant execute on function public.customer_debit_note(jsonb) to authenticated;

-- ================================================================ account hierarchy and cost centres
alter table public.accounts add column if not exists parent_id uuid references public.accounts(id);
create or replace function public.guard_account_parent() returns trigger
language plpgsql as $$
declare v uuid := new.parent_id; n int := 0;
begin
  if new.parent_id is null then return new; end if;
  if not exists (select 1 from accounts where id = new.parent_id and tenant_id = new.tenant_id and type = new.type) then
    raise exception 'the parent account must be of the same type' using errcode = 'ZT422'; end if;
  while v is not null and n < 20 loop
    if v = new.id then raise exception 'an account cannot be under itself' using errcode = 'ZT422'; end if;
    select parent_id into v from accounts where id = v; n := n + 1;
  end loop;
  return new;
end $$;
drop trigger if exists accounts_parent on public.accounts;
create trigger accounts_parent before insert or update of parent_id on public.accounts for each row execute function public.guard_account_parent();

create table public.cost_centers (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  code       text not null,
  name       text not null,
  name_ar    text,
  branch_id  uuid references public.branches(id),
  is_active  boolean not null default true,
  unique (tenant_id, code)
);
alter table public.cost_centers enable row level security;
create policy cc_read on public.cost_centers for select using (is_member(tenant_id));
create policy cc_write on public.cost_centers for all using (has_perm(tenant_id, 'finance.manage')) with check (has_perm(tenant_id, 'finance.manage'));
grant select, insert, update on public.cost_centers to authenticated;
alter table public.journal_lines add column if not exists cost_center_id uuid references public.cost_centers(id);

/** Same as before, plus an optional cost centre per line ("cost_center_id"); a line without one takes the branch's cost centre. */
create or replace function public._post_ex(p_tenant uuid, p_branch uuid, p_source text, p_source_id uuid, p_memo text, p_lines jsonb,
  p_date date default null, p_reference text default null, p_approved_by uuid default null, p_reversal_of bigint default null)
returns bigint language plpgsql security definer set search_path = public, extensions as $$
declare v_dr bigint; v_cr bigint; v_prev text; v_no bigint; v_id bigint; l jsonb; v_acct uuid; v_cc uuid; v_branch uuid;
begin
  select coalesce(sum((x->>'debit')::bigint),0), coalesce(sum((x->>'credit')::bigint),0) into v_dr, v_cr
    from jsonb_array_elements(p_lines) x;
  if v_dr <> v_cr then raise exception 'unbalanced journal: debit % credit %', v_dr, v_cr; end if;
  if v_dr = 0 then return null; end if;

  perform pg_advisory_xact_lock(hashtext('je:' || p_tenant::text));
  select hash, entry_no into v_prev, v_no from journal_entries where tenant_id = p_tenant order by entry_no desc limit 1;
  insert into journal_entries(tenant_id, branch_id, entry_no, entry_date, source_type, source_id, memo, reference, approved_by,
                              reversal_of, prev_hash, hash, created_by)
  values (p_tenant, p_branch, coalesce(v_no, 0) + 1, coalesce(p_date, current_date), p_source, p_source_id, p_memo, p_reference,
          p_approved_by, p_reversal_of, v_prev, null, auth.uid())
  returning id into v_id;

  for l in select * from jsonb_array_elements(p_lines) loop
    if coalesce((l->>'debit')::bigint,0) = 0 and coalesce((l->>'credit')::bigint,0) = 0 then continue; end if;
    if (l->>'debit')::bigint < 0 or (l->>'credit')::bigint < 0 then raise exception 'negative journal amount'; end if;
    if l ? 'account_id' then
      select id into v_acct from accounts where id = (l->>'account_id')::uuid and tenant_id = p_tenant;
      if v_acct is null then raise exception 'unknown account'; end if;
    else
      v_acct := _acct(p_tenant, l->>'key');
    end if;
    v_branch := coalesce(nullif(l->>'branch_id','')::uuid, p_branch);
    v_cc := nullif(l->>'cost_center_id','')::uuid;
    if v_cc is not null and not exists (select 1 from cost_centers where id = v_cc and tenant_id = p_tenant) then raise exception 'unknown cost centre'; end if;
    if v_cc is null and v_branch is not null then
      select id into v_cc from cost_centers where tenant_id = p_tenant and branch_id = v_branch and is_active order by code limit 1;
    end if;
    insert into journal_lines(tenant_id, entry_id, account_id, branch_id, debit, credit, customer_id, supplier_id, cost_center_id)
    values (p_tenant, v_id, v_acct, v_branch,
            coalesce((l->>'debit')::bigint,0), coalesce((l->>'credit')::bigint,0),
            nullif(l->>'customer_id','')::uuid, nullif(l->>'supplier_id','')::uuid, v_cc);
  end loop;
  update journal_entries set hash = _entry_digest(v_id) where id = v_id;
  return v_id;
end $$;

/** Profit and loss for one cost centre (income − expenses of the lines tagged with it). */
create or replace function public.fin_income_statement_cc(p_tenant uuid, p_from date, p_to date, p_cost_center uuid)
returns table(section text, code text, name_en text, name_ar text, amount bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not has_perm(p_tenant, 'finance.view') then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
  select a.section, a.code, a.name_en, a.name_ar,
         sum(case when a.section in ('revenue','other_income') then l.credit - l.debit else l.debit - l.credit end)::bigint
    from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
   where l.tenant_id = p_tenant and e.entry_date between p_from and p_to and l.cost_center_id = p_cost_center
     and a.section in ('revenue','other_income','cogs','operating_expense','other_expense')
   group by 1,2,3,4 having sum(l.debit - l.credit) <> 0 order by 2;
end $$;
grant execute on function public.fin_income_statement_cc(uuid, date, date, uuid) to authenticated;

-- record_expense: optional cost centre on the expense line
create or replace function public.record_expense(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (p->>'tenant_id')::uuid; v_branch uuid := (p->>'branch_id')::uuid; a accounts%rowtype;
        v_amt bigint := (p->>'amount')::bigint; v_vat bigint := coalesce((p->>'vat')::bigint, 0); v_from text := p->>'paid_from';
        v_sup uuid := nullif(p->>'supplier_id','')::uuid; v_id uuid := gen_random_uuid(); v_entry bigint;
begin
  if not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(v_tenant, 'expenses.create', null, null);
  select * into a from accounts where id = (p->>'account_id')::uuid and tenant_id = v_tenant and is_active;
  if not found or a.section not in ('operating_expense','other_expense','cogs','non_current_asset','current_asset') or a.system_key in ('cash','bank','ar','inventory','card_clearing','gateway_clearing','other_clearing','petty_cash','vat_input','cash_safe','exchange_clearing') then
    raise exception 'choose an expense or asset account' using errcode = 'ZT422'; end if;
  if coalesce(trim(p->>'description'),'') = '' then raise exception 'a description is required' using errcode = 'ZT422'; end if;
  if v_amt is null or v_amt <= 0 then raise exception 'amount must be positive' using errcode = 'ZT422'; end if;
  if v_from not in ('cash','petty_cash','bank','ap') then raise exception 'unknown payment source' using errcode = 'ZT422'; end if;
  if v_from = 'ap' and v_sup is null then raise exception 'choose the supplier for an unpaid bill' using errcode = 'ZT422'; end if;
  if v_sup is not null and not exists (select 1 from suppliers where id = v_sup and tenant_id = v_tenant) then raise exception 'unknown supplier'; end if;

  v_entry := _post_ex(v_tenant, v_branch, 'expense', v_id, p->>'description', jsonb_build_array(
      jsonb_build_object('account_id', a.id, 'debit', v_amt, 'cost_center_id', nullif(p->>'cost_center_id','')),
      jsonb_build_object('key', 'vat_input', 'debit', v_vat),
      jsonb_build_object('key', v_from, 'credit', v_amt + v_vat, 'supplier_id', case when v_from = 'ap' then v_sup end)),
    coalesce(nullif(p->>'entry_date','')::date, current_date), nullif(p->>'reference',''));
  insert into expenses(id, tenant_id, branch_id, entry_date, account_id, supplier_id, description, amount, vat, total, paid_from, reference, entry_id, created_by)
  values (v_id, v_tenant, v_branch, coalesce(nullif(p->>'entry_date','')::date, current_date), a.id, v_sup, p->>'description', v_amt, v_vat,
          v_amt + v_vat, v_from, nullif(p->>'reference',''), v_entry, auth.uid());
  perform _audit(v_tenant, v_branch, 'expense.record', 'expense', v_id, v_amt + v_vat, p->>'description', null);
  return v_id;
end $$;

-- ================================================================ petty cash
/** Top up the petty cash box from the bank or the safe; spending from it is recorded as an expense paid from petty cash. */
create or replace function public.petty_topup(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (p->>'tenant_id')::uuid; v_branch uuid := (p->>'branch_id')::uuid; v_amt bigint := (p->>'amount')::bigint; v_from text := coalesce(p->>'from','bank');
begin
  if not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(v_tenant, 'payables.pay', null, null);
  if v_amt is null or v_amt <= 0 then raise exception 'amount must be positive' using errcode = 'ZT422'; end if;
  if v_from not in ('bank','cash_safe') then raise exception 'top up from the bank or the safe' using errcode = 'ZT422'; end if;
  return _post_ex(v_tenant, v_branch, 'petty_topup', null, coalesce(nullif(p->>'note',''), 'Petty cash top-up'), jsonb_build_array(
    jsonb_build_object('key','petty_cash','debit', v_amt), jsonb_build_object('key', v_from, 'credit', v_amt)), current_date, nullif(p->>'reference',''));
end $$;
grant execute on function public.petty_topup(jsonb) to authenticated;

-- ================================================================ cash flow statement (direct method)
/**
 * Every movement of cash and bank, classified by what was on the other side of the entry:
 * operating (sales, expenses, customers, suppliers, VAT, stock, salaries), investing (non-current assets), financing (equity, loans).
 * When an entry has several non-cash lines, the cash is shared between them in proportion.
 */
create or replace function public.fin_cash_flow(p_tenant uuid, p_from date, p_to date, p_branch uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_cash text[] := array['cash','cash_safe','petty_cash','bank']; v_open bigint; v_close bigint; v_rows jsonb;
begin
  if not has_perm(p_tenant, 'finance.view') then raise exception 'not allowed' using errcode = '42501'; end if;
  select coalesce(sum(l.debit - l.credit), 0) into v_open from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
   where l.tenant_id = p_tenant and a.system_key = any(v_cash) and e.entry_date < p_from and (p_branch is null or l.branch_id = p_branch);
  with ent as (
    select e.id, sum(case when a.system_key = any(v_cash) then l.debit - l.credit else 0 end) as cash
      from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
     where e.tenant_id = p_tenant and e.entry_date between p_from and p_to and (p_branch is null or l.branch_id = p_branch)
     group by e.id having sum(case when a.system_key = any(v_cash) then l.debit - l.credit else 0 end) <> 0
  ), other as (
    select ent.id, ent.cash, a.section, a.system_key, a.code, a.name_en, a.name_ar, (l.credit - l.debit) as amt,
           sum(abs(l.credit - l.debit)) over (partition by ent.id) as tot
      from ent join journal_lines l on l.entry_id = ent.id join accounts a on a.id = l.account_id
     where (a.system_key is null or not (a.system_key = any(v_cash))) and (l.credit - l.debit) * sign(ent.cash) > 0
  ), alloc as (
    select case when section in ('non_current_asset','contra_asset') then 'investing'
                when section in ('equity','non_current_liability') then 'financing' else 'operating' end as activity,
           code, name_en, name_ar,
           round(cash::numeric * abs(amt) / nullif(tot, 0))::bigint as flow
      from other where tot <> 0
  )
  select coalesce(jsonb_agg(jsonb_build_object('activity', activity, 'code', code, 'name_en', name_en, 'name_ar', name_ar, 'amount', amount) order by activity, code), '[]')
    into v_rows from (select activity, code, name_en, name_ar, sum(flow)::bigint amount from alloc group by 1,2,3,4 having sum(flow) <> 0) x;
  select coalesce(sum(l.debit - l.credit), 0) into v_close from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
   where l.tenant_id = p_tenant and a.system_key = any(v_cash) and e.entry_date <= p_to and (p_branch is null or l.branch_id = p_branch);
  return jsonb_build_object('opening', v_open, 'closing', v_close, 'rows', v_rows);
end $$;
grant execute on function public.fin_cash_flow(uuid, date, date, uuid) to authenticated;

-- ================================================================ bank reconciliation
create table public.bank_statement_lines (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  account_id      uuid not null references public.accounts(id),
  line_date       date not null,
  description     text,
  reference       text,
  amount          bigint not null,          -- + money in, − money out
  journal_line_id bigint unique references public.journal_lines(id),
  matched_by      uuid,
  matched_at      timestamptz,
  created_at      timestamptz not null default now()
);
create index on public.bank_statement_lines(tenant_id, account_id, line_date);
alter table public.bank_statement_lines enable row level security;
create policy bsl_read on public.bank_statement_lines for select using (has_perm(tenant_id, 'finance.view'));
grant select on public.bank_statement_lines to authenticated;

/** Import statement lines (from the bank's CSV) and match them to the ledger: same amount, within 3 days, one to one. */
create or replace function public.import_bank_lines(p_tenant uuid, p_account uuid, p_lines jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_in int := 0; v_m int;
begin
  perform _require(p_tenant, 'finance.journal', null, null);
  if not exists (select 1 from accounts where id = p_account and tenant_id = p_tenant and section = 'current_asset') then raise exception 'choose a bank account'; end if;
  insert into bank_statement_lines(tenant_id, account_id, line_date, description, reference, amount)
  select p_tenant, p_account, (x->>'date')::date, nullif(x->>'description',''), nullif(x->>'reference',''), (x->>'amount')::bigint
    from jsonb_array_elements(p_lines) x where (x->>'amount')::bigint <> 0;
  get diagnostics v_in = row_count;
  v_m := bank_auto_match(p_tenant, p_account);
  return jsonb_build_object('imported', v_in, 'matched', v_m);
end $$;

create or replace function public.bank_auto_match(p_tenant uuid, p_account uuid) returns int
language plpgsql security definer set search_path = public as $$
declare s record; v_jl bigint; v_n int := 0;
begin
  perform _require(p_tenant, 'finance.journal', null, null);
  for s in select * from bank_statement_lines where tenant_id = p_tenant and account_id = p_account and journal_line_id is null order by line_date loop
    select l.id into v_jl from journal_lines l join journal_entries e on e.id = l.entry_id
     where l.tenant_id = p_tenant and l.account_id = p_account and (l.debit - l.credit) = s.amount
       and e.entry_date between s.line_date - 3 and s.line_date + 3
       and not exists (select 1 from bank_statement_lines b where b.journal_line_id = l.id)
     order by abs(e.entry_date - s.line_date), l.id limit 1;
    if v_jl is not null then
      update bank_statement_lines set journal_line_id = v_jl, matched_by = auth.uid(), matched_at = now() where id = s.id; v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

create or replace function public.bank_match(p_line uuid, p_journal_line bigint) returns void
language plpgsql security definer set search_path = public as $$
declare s bank_statement_lines%rowtype;
begin
  select * into s from bank_statement_lines where id = p_line for update;
  if not found then raise exception 'line not found'; end if;
  perform _require(s.tenant_id, 'finance.journal', null, null);
  if p_journal_line is not null and not exists (select 1 from journal_lines where id = p_journal_line and tenant_id = s.tenant_id and account_id = s.account_id and debit - credit = s.amount) then
    raise exception 'the ledger line must be on the same account with the same amount' using errcode = 'ZT422'; end if;
  update bank_statement_lines set journal_line_id = p_journal_line, matched_by = auth.uid(), matched_at = now() where id = s.id;
end $$;

/** Reconciliation as of a date: ledger balance, statement total, and what is still open on each side. */
create or replace function public.bank_reconciliation(p_tenant uuid, p_account uuid, p_as_of date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not has_perm(p_tenant, 'finance.view') then raise exception 'not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'book_balance', (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join journal_entries e on e.id = l.entry_id
                      where l.tenant_id = p_tenant and l.account_id = p_account and e.entry_date <= p_as_of),
    'statement_total', (select coalesce(sum(amount), 0) from bank_statement_lines where tenant_id = p_tenant and account_id = p_account and line_date <= p_as_of),
    'unmatched_statement', (select coalesce(jsonb_agg(to_jsonb(b) order by b.line_date), '[]') from bank_statement_lines b
                             where b.tenant_id = p_tenant and b.account_id = p_account and b.journal_line_id is null and b.line_date <= p_as_of),
    'unmatched_book', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'date', e.entry_date, 'entry_no', e.entry_no, 'memo', e.memo, 'reference', e.reference, 'amount', l.debit - l.credit) order by e.entry_date), '[]')
                        from journal_lines l join journal_entries e on e.id = l.entry_id
                       where l.tenant_id = p_tenant and l.account_id = p_account and e.entry_date <= p_as_of
                         and not exists (select 1 from bank_statement_lines b where b.journal_line_id = l.id)),
    'matched', (select count(*) from bank_statement_lines where tenant_id = p_tenant and account_id = p_account and journal_line_id is not null));
end $$;
grant execute on function public.import_bank_lines(uuid, uuid, jsonb), public.bank_auto_match(uuid, uuid), public.bank_match(uuid, bigint),
                          public.bank_reconciliation(uuid, uuid, date) to authenticated;

-- serials / quotations modules are now built
update public.feature_modules set built = true where key in ('serials','quotations');

-- ================================================================ checkout, refunds and receipts re-issued
-- complete_sale: price lists, price change permission (sale.price), cash ceiling, serial numbers, invoicing a sales document
CREATE OR REPLACE FUNCTION public.complete_sale(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  t tenants%rowtype;
  v_branch uuid := (p->>'branch_id')::uuid;
  v_shift uuid := nullif(p->>'shift_id','')::uuid;
  v_client uuid := (p->>'client_id')::uuid;
  v_customer uuid := nullif(p->>'customer_id','')::uuid;
  v_at timestamptz := coalesce(nullif(p->>'device_created_at','')::timestamptz, now());
  v_existing uuid; v_sale uuid; v_number text; v_appr uuid;
  l jsonb; it items%rowtype; pay jsonb; cp customer_packages%rowtype; w work_orders%rowtype; oo open_orders%rowtype;
  v_qty numeric; v_price bigint; v_list_price bigint; v_disc bigint; v_promo bigint; v_pkg_disc bigint; v_rate numeric; v_gross bigint; v_tax bigint; v_net bigint; v_total_line bigint;
  v_list bigint := 0; v_manual bigint := 0; v_promo_total bigint := 0; v_pkg_total bigint := 0;
  v_sub bigint := 0; v_sub_deferred bigint := 0; v_taxsum bigint := 0; v_total bigint := 0; v_cogs bigint := 0;
  v_paysum bigint := 0; v_captured bigint := 0; v_credit_use bigint := 0; v_sc_use bigint := 0; v_loyalty bigint := 0; v_dep bigint := 0;
  v_lines jsonb := '[]'; v_je jsonb := '[]'; v_pid uuid; v_tender tender_type; v_amt bigint; v_ucost bigint; v_track boolean;
  v_pre jsonb := '[]'; v_allow jsonb; v_idx int := 0; v_mods jsonb; v_mod_add bigint; v_mod_cost bigint; v_mod_names text; v_mod_ar text;
  v_pkg_value bigint; v_tender_list jsonb := '[]'; v_point_value numeric; v_points int; v_earn_base bigint; g record; v_cnt int;
  v_sub_gift bigint := 0; gc gift_cards%rowtype; v_gift_use jsonb := '[]'; v_cod bigint := 0; v_code text; oq online_orders%rowtype;
  v_override boolean := false; v_cashsum bigint := 0; v_slid uuid; v_ser text[]; v_n int;
begin
  select * into t from tenants where id = (p->>'tenant_id')::uuid;
  if not found or not is_member(t.id) then raise exception 'not a member of this business' using errcode = '42501'; end if;
  if not can_see_branch(t.id, v_branch) or not exists (select 1 from branches where id = v_branch and tenant_id = t.id) then
    raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(t.id, 'sale.create', null, null);

  -- idempotency: replays from the offline outbox return the original sale
  select id into v_existing from sales where tenant_id = t.id and client_id = v_client;
  if v_existing is not null then return sale_json(v_existing); end if;

  if v_shift is not null and not exists (select 1 from shifts where id = v_shift and branch_id = v_branch and closed_at is null) then v_shift := null; end if;
  if v_customer is not null and not exists (select 1 from customers where id = v_customer and tenant_id = t.id) then raise exception 'unknown customer'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]')) = 0 then raise exception 'empty sale'; end if;

  -- ---- pass 1: list prices with add-ons, for the promotion engine
  for l in select * from jsonb_array_elements(p->'lines') loop
    v_idx := v_idx + 1;
    select coalesce(sum(o.price), 0) into v_mod_add from modifier_options o
     where o.tenant_id = t.id and o.id in (select jsonb_array_elements_text((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end))::uuid);
    select * into it from items where id = nullif(l->>'item_id','')::uuid and tenant_id = t.id;
    v_pre := v_pre || jsonb_build_object('idx', v_idx, 'item_id', it.id, 'qty', (l->>'qty')::numeric,
              'gross', round((l->>'qty')::numeric * coalesce((l->>'unit_price')::bigint, coalesce(_list_price(t.id, v_customer, it.id), it.price, 0) + v_mod_add)));
  end loop;
  v_allow := case when has_feature(t.id, 'promotions') then promo_allowance(t.id, v_at, v_pre, p->>'coupon') else '[]' end;

  -- ---- pass 2: price every line
  v_idx := 0;
  for l in select * from jsonb_array_elements(p->'lines') loop
    v_idx := v_idx + 1;
    it := null; cp := null;
    if nullif(l->>'item_id','') is not null then
      select * into it from items where id = (l->>'item_id')::uuid and tenant_id = t.id;
      if not found then raise exception 'unknown item %', l->>'item_id'; end if;
    end if;
    if it.item_type = 'ingredient' then raise exception 'ingredients are not sold directly: %', it.name using errcode = 'ZT422'; end if;
    if it.is_template then raise exception 'choose a size or colour for %', it.name using errcode = 'ZT422'; end if;
    if it.item_type = 'package' and v_customer is null then raise exception 'choose the customer who buys the package' using errcode = 'ZT422'; end if;
    if it.item_type = 'gift_card' then
      perform _require_feature(t.id, 'gift_cards');
      if coalesce((l->>'unit_price')::bigint, 0) <= 0 then raise exception 'enter the gift card amount' using errcode = 'ZT422'; end if;
    end if;
    v_qty := (l->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'quantity must be positive'; end if;

    -- add-ons: valid options of this item's groups; required groups must be answered
    select coalesce(jsonb_agg(jsonb_build_object('option_id', o.id, 'name', o.name, 'name_ar', o.name_ar, 'price', o.price) order by g2.sort, o.sort), '[]'),
           coalesce(sum(o.price), 0), coalesce(sum(round(o.qty * coalesce(oi.cost, 0))), 0),
           string_agg(o.name, ', ' order by g2.sort, o.sort), string_agg(coalesce(o.name_ar, o.name), '، ' order by g2.sort, o.sort)
      into v_mods, v_mod_add, v_mod_cost, v_mod_names, v_mod_ar
      from modifier_options o join modifier_groups g2 on g2.id = o.group_id
      join item_modifier_groups ig on ig.group_id = g2.id and ig.item_id = it.id
      left join items oi on oi.id = o.item_id
     where o.tenant_id = t.id and o.is_active and o.id in (select jsonb_array_elements_text((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end))::uuid);
    if jsonb_array_length(v_mods) < jsonb_array_length((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end)) then raise exception 'an add-on does not belong to %', it.name using errcode = 'ZT422'; end if;
    for g in select g3.name, g3.min_select, g3.max_select, (select count(*) from jsonb_array_elements(v_mods) m join modifier_options mo on mo.id = (m->>'option_id')::uuid where mo.group_id = g3.id) as n
               from item_modifier_groups ig2 join modifier_groups g3 on g3.id = ig2.group_id where ig2.item_id = it.id loop
      if g.n < g.min_select or g.n > g.max_select then raise exception 'choose % for %', g.name, it.name using errcode = 'ZT422'; end if;
    end loop;

    v_ucost := case when it.item_type = 'recipe' then recipe_cost(it.id) else coalesce(it.cost, 0) end + v_mod_cost;
    v_track := coalesce(it.track_stock, false) and coalesce(it.item_type, 'standard') = 'standard';
    v_list_price := coalesce(_list_price(t.id, v_customer, it.id), it.price, 0) + v_mod_add;
    v_price := coalesce((l->>'unit_price')::bigint, v_list_price);
    -- a typed price on a catalogue item is a price change (gift cards and open items are priced at the till)
    if it.id is not null and it.item_type <> 'gift_card' and v_price <> v_list_price then v_override := true; end if;
    -- serial / IMEI: one in-stock number per unit
    v_ser := null;
    if coalesce(it.track_serial, false) then
      v_ser := array(select upper(trim(x)) from jsonb_array_elements_text(case when jsonb_typeof(l->'serials') = 'array' then l->'serials' else '[]'::jsonb end) x where trim(x) <> '');
      if v_qty <> floor(v_qty) or coalesce(array_length(v_ser, 1), 0) <> v_qty or (select count(distinct x) from unnest(v_ser) x) <> v_qty then
        raise exception 'scan one serial number per unit of %', it.name using errcode = 'ZT422'; end if;
      if (select count(*) from item_serials where tenant_id = t.id and item_id = it.id and status = 'in_stock' and upper(serial) = any(v_ser)) <> v_qty then
        raise exception 'serial number not in stock for %', it.name using errcode = 'ZT422'; end if;
    end if;
    v_disc  := coalesce((l->>'discount')::bigint, 0);
    if v_price < 0 or v_disc < 0 then raise exception 'negative price or discount'; end if;
    -- promotion: what the POS claims, capped at what the rules allow for this line
    v_promo := least(greatest(coalesce((l->>'promo_discount')::bigint, 0), 0),
                     coalesce((select (x->>'discount')::bigint from jsonb_array_elements(v_allow) x where (x->>'idx')::int = v_idx), 0));
    v_rate  := coalesce(it.tax_rate, t.vat_rate);
    -- a gift card is a voucher for later purchases: no VAT now, the money is owed to the holder
    if it.item_type = 'gift_card' then v_rate := 0; v_promo := 0; end if;

    -- a session from a prepaid package: the line is valued at the package's price per session, VAT was charged when it was sold
    v_pkg_disc := 0; v_pkg_value := null;
    if nullif(l->>'customer_package_id','') is not null then
      select * into cp from customer_packages where id = (l->>'customer_package_id')::uuid and tenant_id = t.id for update;
      if not found or cp.customer_id is distinct from v_customer then raise exception 'this package belongs to another customer' using errcode = 'ZT422'; end if;
      if cp.status <> 'active' or cp.expires_on < v_at::date then raise exception 'the package has expired or is used up' using errcode = 'ZT422'; end if;
      if cp.covers is not null and not (it.id = any(cp.covers)) then raise exception 'the package does not cover %', it.name using errcode = 'ZT422'; end if;
      if cp.kind <> 'sessions' or v_qty <> floor(v_qty) or cp.sessions_used + v_qty > cp.sessions_total then
        raise exception 'not enough sessions left in the package' using errcode = 'ZT422'; end if;
      v_pkg_value := least(package_session_value(cp.id, v_qty::int), round(v_qty * v_price)::bigint);
      v_pkg_disc := round(v_qty * v_price)::bigint - v_pkg_value; v_promo := 0; v_disc := 0; v_rate := 0;
      update customer_packages set sessions_used = sessions_used + v_qty::int, released = released + v_pkg_value,
             status = case when sessions_used + v_qty::int >= sessions_total then 'used' else status end where id = cp.id;
      v_pkg_total := v_pkg_total + v_pkg_value;
    end if;

    v_gross := round(v_qty * v_price)::bigint - v_disc - v_promo - v_pkg_disc;
    if v_gross < 0 then raise exception 'discount larger than line'; end if;
    if t.prices_include_tax then
      v_tax := round(v_gross * v_rate / (100 + v_rate))::bigint; v_net := v_gross - v_tax; v_total_line := v_gross;
    else
      v_net := v_gross; v_tax := round(v_net * v_rate / 100)::bigint; v_total_line := v_net + v_tax;
    end if;
    v_list := v_list + round(v_qty * v_list_price)::bigint;
    v_manual := v_manual + v_disc + greatest(round(v_qty * (v_list_price - v_price))::bigint, 0);
    v_promo_total := v_promo_total + v_promo;
    v_sub := v_sub + v_net; v_taxsum := v_taxsum + v_tax; v_total := v_total + v_total_line;
    if it.item_type = 'package' then v_sub_deferred := v_sub_deferred + v_net; end if;
    if it.item_type = 'gift_card' then v_sub_gift := v_sub_gift + v_net; end if;
    if it.id is not null and (v_track or it.item_type = 'recipe' or v_mod_cost > 0) then v_cogs := v_cogs + round(v_qty * v_ucost)::bigint; end if;
    if nullif(l->>'staff_id','') is not null and not exists (select 1 from memberships where tenant_id = t.id and user_id = (l->>'staff_id')::uuid) then
      raise exception 'unknown staff member'; end if;
    v_lines := v_lines || jsonb_build_object('item_id', it.id, 'item_type', it.item_type,
      'name', coalesce(nullif(l->>'name',''), it.name, 'Item') || coalesce(' (' || v_mod_names || ')', ''),
      'qty', v_qty, 'unit_price', v_price, 'discount', v_disc + v_pkg_disc, 'tax_rate', v_rate, 'net', v_net, 'tax', v_tax,
      'total', v_total_line, 'unit_cost', v_ucost, 'track', v_track, 'note', nullif(l->>'note',''), 'modifiers', case when jsonb_array_length(v_mods) > 0 then v_mods end,
      'staff_id', nullif(l->>'staff_id',''), 'promo_id', case when v_promo > 0 then (select x->>'promo_id' from jsonb_array_elements(v_allow) x where (x->>'idx')::int = v_idx) end,
      'promo_discount', v_promo, 'customer_package_id', cp.id, 'pkg_value', v_pkg_value, 'gift_code', nullif(upper(trim(l->>'gift_code')),''), 'serials', to_jsonb(v_ser), 'warranty', it.warranty_months);
  end loop;

  -- ---- manual discount / price override approval (promotions and package sessions need none)
  if v_manual > 0 then
    v_appr := _require(t.id, 'sale.discount', round(v_manual * 100.0 / nullif(v_list,0), 2), p->>'approver_pin');
  end if;

  if v_override then
    v_appr := coalesce(_require(t.id, 'sale.price', null, p->>'approver_pin'), v_appr);
  end if;

  -- ---- server-side tenders: package sessions, then the deposit of the job / pre-order
  if v_pkg_total > 0 then v_tender_list := v_tender_list || jsonb_build_object('tender', 'package', 'amount', v_pkg_total); end if;
  if nullif(p->>'work_order_id','') is not null then
    select * into w from work_orders where id = (p->>'work_order_id')::uuid and tenant_id = t.id for update;
    if not found or w.status in ('collected','cancelled') then raise exception 'this order is closed' using errcode = 'ZT422'; end if;
    v_dep := least(w.deposit_paid - w.deposit_used, v_total - v_pkg_total);
    if v_dep > 0 then v_tender_list := v_tender_list || jsonb_build_object('tender', 'deposit', 'amount', v_dep); end if;
  end if;

  -- ---- tenders from the POS
  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    v_tender := (pay->>'tender')::tender_type; v_amt := (pay->>'amount')::bigint;
    if v_amt is null or v_amt <= 0 then raise exception 'payment amounts must be positive'; end if;
    if v_tender in ('package','deposit') then raise exception 'package and deposit amounts are applied automatically' using errcode = 'ZT422'; end if;
    v_paysum := v_paysum + v_amt;
    if v_tender = 'cash' then v_cashsum := v_cashsum + v_amt; end if;
    if v_tender in ('on_account','payment_link','store_credit','loyalty') and v_customer is null then
      raise exception 'choose a customer for % payments', v_tender; end if;
    if v_tender = 'on_account' then v_credit_use := v_credit_use + v_amt; end if;
    if v_tender = 'store_credit' then v_sc_use := v_sc_use + v_amt; end if;
    if v_tender = 'loyalty' then v_loyalty := v_loyalty + v_amt; end if;
    if v_tender = 'gift_card' then
      v_code := upper(trim(coalesce(pay->>'reference','')));
      select * into gc from gift_cards where tenant_id = t.id and code = v_code for update;
      if not found or gc.status <> 'active' or (gc.expires_on is not null and gc.expires_on < v_at::date) then raise exception 'gift card % is not valid', v_code using errcode = 'ZT422'; end if;
      if gc.balance - coalesce((select sum((x->>'amount')::bigint) from jsonb_array_elements(v_gift_use) x where x->>'id' = gc.id::text), 0) < v_amt then
        raise exception 'gift card % has only %', v_code, gc.balance using errcode = 'ZT422'; end if;
      v_gift_use := v_gift_use || jsonb_build_object('id', gc.id, 'amount', v_amt);
    end if;
    if v_tender = 'cod' then
      perform _require_feature(t.id, 'own_delivery');
      if jsonb_typeof(p->'delivery') <> 'object' then raise exception 'cash on delivery needs a delivery address' using errcode = 'ZT422'; end if;
      v_cod := v_cod + v_amt;
    end if;
    v_tender_list := v_tender_list || jsonb_build_object('tender', v_tender, 'amount', v_amt, 'reference', pay->>'reference', 'method', left(nullif(pay->>'method',''), 40));
  end loop;
  if v_paysum + v_pkg_total + v_dep <> v_total then
    raise exception 'payments (%) must equal the total (%)', v_paysum, v_total - v_pkg_total - v_dep using errcode = 'ZT422'; end if;
  -- cash ceiling per invoice (a setting: off / warn on the till / block here)
  if coalesce(t.settings->>'cash_limit_mode', 'off') = 'block' and coalesce((t.settings->>'cash_limit')::bigint, 0) > 0
     and v_cashsum > (t.settings->>'cash_limit')::bigint then
    raise exception 'CASH_LIMIT: cash above % is not accepted on one invoice; use card or K-Net for the rest', (t.settings->>'cash_limit') using errcode = 'ZT422'; end if;
  if v_credit_use > 0 and customer_balance(v_customer) + v_credit_use > (select credit_limit from customers where id = v_customer) then
    v_appr := coalesce(_require(t.id, 'sale.over_credit', null, p->>'approver_pin'), v_appr);
  end if;
  if v_sc_use > customer_store_credit(v_customer) then raise exception 'not enough store credit'; end if;
  if v_loyalty > 0 then
    perform _require_feature(t.id, 'loyalty');
    v_point_value := coalesce((t.settings->>'loyalty_point_value')::numeric, 0);
    if v_point_value <= 0 then raise exception 'set the value of a point in Settings first' using errcode = 'ZT422'; end if;
    v_points := ceil(v_loyalty / v_point_value);
    if v_points > customer_points(v_customer) then raise exception 'not enough points' using errcode = 'ZT422'; end if;
    if v_points < coalesce((t.settings->>'loyalty_min_points')::int, 0) then
      raise exception 'redeem at least % points', (t.settings->>'loyalty_min_points') using errcode = 'ZT422'; end if;
  end if;

  -- ---- write documents
  v_number := _next_number(t.id, v_branch, 'invoice');
  insert into sales(tenant_id, branch_id, shift_id, client_id, doc_type, number, customer_id, subtotal, discount_total,
                    tax_total, total, paid_total, approved_by, created_by, device_created_at, reason, channel_id, external_ref)
  values (t.id, v_branch, v_shift, v_client, 'invoice', v_number, v_customer, v_sub, v_manual + v_promo_total, v_taxsum, v_total, 0,
          v_appr, auth.uid(), nullif(p->>'device_created_at','')::timestamptz, nullif(p->>'note',''),
          (select id from delivery_channels where id = nullif(p->>'channel_id','')::uuid and tenant_id = t.id),
          case when nullif(p->>'channel_id','') is not null then nullif(p->>'external_ref','') end)
  returning id into v_sale;

  for l in select * from jsonb_array_elements(v_lines) loop
    insert into sale_lines(tenant_id, sale_id, item_id, name, qty, unit_price, discount, tax_rate, net_amount, tax_amount, line_total, unit_cost, note,
                           modifiers, staff_id, promo_id, promo_discount, customer_package_id)
    values (t.id, v_sale, nullif(l->>'item_id','')::uuid, l->>'name', (l->>'qty')::numeric, (l->>'unit_price')::bigint,
            (l->>'discount')::bigint, (l->>'tax_rate')::numeric, (l->>'net')::bigint, (l->>'tax')::bigint, (l->>'total')::bigint,
            (l->>'unit_cost')::bigint, nullif(l->>'note',''), nullif(l->'modifiers', 'null'::jsonb), nullif(l->>'staff_id','')::uuid,
            nullif(l->>'promo_id','')::uuid, (l->>'promo_discount')::bigint, nullif(l->>'customer_package_id','')::uuid)
    returning id into v_slid;
    if jsonb_typeof(l->'serials') = 'array' then
      update item_serials set status = 'sold', sale_id = v_sale, sale_line_id = v_slid, sold_at = now(), branch_id = v_branch,
             warranty_until = case when (l->>'warranty')::int > 0 then current_date + make_interval(months => (l->>'warranty')::int) end
       where tenant_id = t.id and item_id = (l->>'item_id')::uuid and status = 'in_stock'
         and upper(serial) in (select jsonb_array_elements_text(l->'serials'));
    end if;
    if (l->>'track')::boolean then
      insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, ref_id, unit_cost, created_by)
      values (t.id, v_branch, (l->>'item_id')::uuid, -(l->>'qty')::numeric, 'sale', v_sale, (select cost from items where id = (l->>'item_id')::uuid), auth.uid());
    end if;
    -- add-ons that use stock (oat milk, extra cheese)
    insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, ref_id, unit_cost, note, created_by)
    select t.id, v_branch, o.item_id, -(o.qty * (l->>'qty')::numeric), 'sale', v_sale, oi.cost, 'add-on', auth.uid()
      from jsonb_array_elements((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end)) m join modifier_options o on o.id = (m->>'option_id')::uuid
      join items oi on oi.id = o.item_id and oi.track_stock
     where o.qty > 0;
    if nullif(l->>'customer_package_id','') is not null then
      insert into package_uses(tenant_id, package_id, sale_id, sessions, amount, used_by)
      values (t.id, (l->>'customer_package_id')::uuid, v_sale, (l->>'qty')::numeric::int, (l->>'pkg_value')::bigint, auth.uid());
    end if;
    -- a package sold: the customer gets it; its net value waits in deferred revenue
    if l->>'item_type' = 'package' then
      insert into customer_packages(tenant_id, customer_id, item_id, name, kind, sessions_total, price_paid, covers, sale_id, starts_on, expires_on)
      select t.id, v_customer, d.item_id, l->>'name', d.kind, case when d.kind = 'sessions' then d.sessions * (l->>'qty')::numeric::int end,
             (l->>'net')::bigint, d.covers, v_sale, v_at::date, v_at::date + d.validity_days
        from package_defs d where d.item_id = (l->>'item_id')::uuid;
      if not found then raise exception 'set up what the package % includes first', l->>'name' using errcode = 'ZT422'; end if;
    end if;
    -- a gift card sold: one card per unit, with the code on the pre-printed card or a new one
    if l->>'item_type' = 'gift_card' then
      for v_cnt in 1 .. greatest((l->>'qty')::numeric::int, 1) loop
        v_code := case when v_cnt = 1 and l->>'gift_code' is not null then l->>'gift_code' else 'GC' || upper(encode(gen_random_bytes(5), 'hex')) end;
        begin
          insert into gift_cards(tenant_id, code, initial, balance, customer_id, sale_id, expires_on)
          values (t.id, v_code, (l->>'total')::bigint / greatest((l->>'qty')::numeric::int, 1), (l->>'total')::bigint / greatest((l->>'qty')::numeric::int, 1), v_customer, v_sale,
                  case when coalesce((t.settings->>'gift_card_months')::int, 0) > 0 then v_at::date + make_interval(months => (t.settings->>'gift_card_months')::int) end)
          returning * into gc;
        exception when unique_violation then raise exception 'gift card code % is already used', v_code using errcode = 'ZT422'; end;
        insert into gift_card_moves(tenant_id, card_id, sale_id, amount, kind) values (t.id, gc.id, v_sale, gc.initial, 'issue');
      end loop;
    end if;
  end loop;

  for pay in select * from jsonb_array_elements(v_tender_list) loop
    v_tender := (pay->>'tender')::tender_type; v_amt := (pay->>'amount')::bigint;
    insert into payments(tenant_id, sale_id, tender, amount, reference, method, status, shift_id, created_by)
    values (t.id, v_sale, v_tender, v_amt, nullif(pay->>'reference',''), pay->>'method',
            case when v_tender in ('payment_link','cod') then 'pending' else 'captured' end, v_shift, auth.uid())
    returning id into v_pid;
    if v_tender = 'payment_link' then insert into payment_links(tenant_id, sale_id, payment_id, amount) values (t.id, v_sale, v_pid, v_amt); end if;
    if v_tender not in ('on_account','payment_link','cod') then v_captured := v_captured + v_amt; end if;
    v_je := v_je || jsonb_build_object('key', _tender_account(v_tender), 'debit', v_amt,
              'customer_id', case when v_tender in ('on_account','payment_link','store_credit','deposit') then v_customer end);
  end loop;
  update sales set paid_total = v_captured where id = v_sale;

  v_je := v_je || jsonb_build_array(
    jsonb_build_object('key','sales','credit', v_sub - v_sub_deferred - v_sub_gift),
    jsonb_build_object('key','gift_cards','credit', v_sub_gift),
    jsonb_build_object('key','deferred_revenue','credit', v_sub_deferred),
    jsonb_build_object('key','vat_payable','credit', v_taxsum),
    jsonb_build_object('key','cogs','debit', v_cogs),
    jsonb_build_object('key','inventory','credit', v_cogs));
  perform _post(t.id, v_branch, 'sale', v_sale, v_number, v_je);

  if v_manual > 0 then
    perform _audit(t.id, v_branch, 'sale.discount', 'sale', v_sale, v_manual, nullif(p->>'note',''), v_appr,
                   jsonb_build_object('percent', round(v_manual * 100.0 / nullif(v_list,0), 2)));
  end if;

  -- ---- gift card redemptions
  for pay in select * from jsonb_array_elements(v_gift_use) loop
    update gift_cards set balance = balance - (pay->>'amount')::bigint where id = (pay->>'id')::uuid;
    insert into gift_card_moves(tenant_id, card_id, sale_id, amount, kind) values (t.id, (pay->>'id')::uuid, v_sale, -(pay->>'amount')::bigint, 'redeem');
  end loop;

  -- ---- loyalty: redeem, then earn on what was paid with money
  if v_loyalty > 0 then
    insert into loyalty_ledger(tenant_id, customer_id, sale_id, points, kind, created_by) values (t.id, v_customer, v_sale, -v_points, 'redeem', auth.uid());
  end if;
  if v_customer is not null and has_feature(t.id, 'loyalty') and coalesce((t.settings->>'loyalty_earn')::numeric, 0) > 0 then
    v_earn_base := v_total - v_loyalty - v_pkg_total - v_dep - v_sc_use - v_sub_gift - coalesce((select sum((x->>'amount')::bigint) from jsonb_array_elements(v_gift_use) x), 0);
    v_points := floor(v_earn_base / (10 ^ t.currency_decimals) * (t.settings->>'loyalty_earn')::numeric);
    if v_points > 0 then
      insert into loyalty_ledger(tenant_id, customer_id, sale_id, points, kind, created_by) values (t.id, v_customer, v_sale, v_points, 'earn', auth.uid());
    end if;
  end if;

  -- ---- what this sale closes
  if w.id is not null then
    update work_orders set deposit_used = deposit_used + v_dep, status = 'collected', collected_at = now(), sale_id = v_sale where id = w.id;
  end if;
  if nullif(p->>'appointment_id','') is not null then
    update appointments set status = 'completed', sale_id = v_sale, updated_at = now()
     where id = (p->>'appointment_id')::uuid and tenant_id = t.id and status not in ('cancelled','completed');
  end if;
  if nullif(p->>'open_order_id','') is not null then
    select * into oo from open_orders where id = (p->>'open_order_id')::uuid and tenant_id = t.id and status = 'open' for update;
    if found then
      update open_orders set
        lines = case when p ? 'open_order_keys'
                     then coalesce((select jsonb_agg(x) from jsonb_array_elements(lines) x where not (x->>'key') in (select jsonb_array_elements_text(p->'open_order_keys'))), '[]')
                     else '[]' end,
        sale_ids = sale_ids || v_sale, updated_at = now()
       where id = oo.id;
      update open_orders set status = 'closed', closed_at = now() where id = oo.id and jsonb_array_length(lines) = 0;
    end if;
  end if;

  -- a quotation, sales order or delivery note invoiced from the till
  if nullif(p->>'sales_doc_id','') is not null then
    update sales_docs set status = 'invoiced', sale_id = v_sale, updated_at = now()
     where tenant_id = t.id and status not in ('invoiced','cancelled','rejected')
       and (id = (p->>'sales_doc_id')::uuid or id = (select source_id from sales_docs where id = (p->>'sales_doc_id')::uuid));
  end if;

  if nullif(p->>'online_order_id','') is not null then
    update online_orders set status = 'paid', sale_id = v_sale where id = (p->>'online_order_id')::uuid and tenant_id = t.id and status in ('pending','accepted');
  end if;
  -- own delivery: the order goes to a driver; cash on delivery is collected by the driver
  if jsonb_typeof(p->'delivery') = 'object' then
    perform _require_feature(t.id, 'own_delivery');
    insert into deliveries(tenant_id, branch_id, sale_id, customer_id, address, phone, note, driver_id, status, cash_to_collect, assigned_at)
    values (t.id, v_branch, v_sale, v_customer, coalesce(nullif(p->'delivery'->>'address',''), (select address from customers where id = v_customer)),
            coalesce(nullif(p->'delivery'->>'phone',''), (select phone from customers where id = v_customer)), nullif(p->'delivery'->>'note',''),
            nullif(p->'delivery'->>'driver_id','')::uuid, case when nullif(p->'delivery'->>'driver_id','') is not null then 'assigned' else 'pending' end, v_cod,
            case when nullif(p->'delivery'->>'driver_id','') is not null then now() end);
  end if;

  perform _consume_recipes(v_sale);
  if nullif(p->>'open_order_id','') is null then perform _kitchen_from_sale(v_sale, p); end if;
  return sale_json(v_sale);
end $function$;

-- refund_sale: refunded serial numbers return to stock
CREATE OR REPLACE FUNCTION public.refund_sale(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o sales%rowtype; ol sale_lines%rowtype;
  v_cancel boolean := coalesce((p->>'cancel')::boolean, false);
  v_tender tender_type := coalesce(nullif(p->>'tender',''),'cash')::tender_type;
  v_reason text := nullif(trim(coalesce(p->>'reason','')),'');
  v_shift uuid := nullif(p->>'shift_id','')::uuid;
  v_existing uuid; v_cn uuid; v_number text; v_appr uuid;
  v_req numeric; v_done numeric; v_q numeric;
  v_net bigint; v_tax bigint; v_tot bigint;
  v_sub bigint := 0; v_taxsum bigint := 0; v_total bigint := 0; v_cogs bigint := 0;
  v_rows jsonb := '[]'; r jsonb;
begin
  select * into o from sales where id = (p->>'sale_id')::uuid for update;
  if not found or not can_see_branch(o.tenant_id, o.branch_id) then raise exception 'sale not found'; end if;
  if o.doc_type <> 'invoice' then raise exception 'only invoices can be refunded'; end if;
  if v_reason is null then raise exception 'a reason is required' using errcode = 'ZT422'; end if;

  select id into v_existing from sales where tenant_id = o.tenant_id and client_id = (p->>'client_id')::uuid;
  if v_existing is not null then return sale_json(v_existing); end if;

  if v_tender = 'payment_link' then raise exception 'refunds cannot go to a payment link'; end if;
  if v_tender in ('on_account','store_credit') and o.customer_id is null then
    raise exception 'this sale has no customer; refund in cash or card'; end if;
  if o.paid_total < o.total and v_tender <> 'on_account' then
    raise exception 'the sale is not fully paid; refund to the customer account' using errcode = 'ZT422'; end if;
  if v_shift is not null and not exists (select 1 from shifts where id = v_shift and closed_at is null) then v_shift := null; end if;

  for ol in select * from sale_lines where sale_id = o.id loop
    select coalesce(sum(x.qty),0) into v_done from sale_lines x where x.original_line_id = ol.id;
    if p ? 'lines' and not v_cancel then
      select (e->>'qty')::numeric into v_req from jsonb_array_elements(p->'lines') e where (e->>'line_id')::uuid = ol.id;
      if v_req is null then continue; end if;
    else
      v_req := ol.qty - v_done;
    end if;
    if v_req <= 0 then continue; end if;
    if v_req > ol.qty - v_done then raise exception 'cannot refund more than sold for %', ol.name; end if;
    v_q := v_req / ol.qty;
    v_net := round(ol.net_amount * v_q)::bigint; v_tax := round(ol.tax_amount * v_q)::bigint; v_tot := v_net + v_tax;
    v_sub := v_sub + v_net; v_taxsum := v_taxsum + v_tax; v_total := v_total + v_tot;
    if ol.item_id is not null and exists (select 1 from items where id = ol.item_id and track_stock) then
      v_cogs := v_cogs + round(v_req * ol.unit_cost)::bigint;
    end if;
    v_rows := v_rows || jsonb_build_object('line', to_jsonb(ol), 'qty', v_req, 'net', v_net, 'tax', v_tax, 'total', v_tot);
  end loop;
  if v_total <= 0 then raise exception 'nothing left to refund'; end if;

  v_appr := _require(o.tenant_id, case when v_cancel then 'sale.cancel' else 'sale.refund' end, v_total, p->>'approver_pin');

  v_number := _next_number(o.tenant_id, o.branch_id, 'credit_note');
  insert into sales(tenant_id, branch_id, shift_id, client_id, doc_type, number, original_sale_id, customer_id,
                    subtotal, discount_total, tax_total, total, paid_total, reason, approved_by, created_by)
  values (o.tenant_id, o.branch_id, v_shift, (p->>'client_id')::uuid, 'credit_note', v_number, o.id, o.customer_id,
          v_sub, 0, v_taxsum, v_total, case when v_tender = 'on_account' then 0 else v_total end, v_reason, v_appr, auth.uid())
  returning id into v_cn;

  for r in select * from jsonb_array_elements(v_rows) loop
    insert into sale_lines(tenant_id, sale_id, original_line_id, item_id, name, qty, unit_price, discount, tax_rate,
                           net_amount, tax_amount, line_total, unit_cost)
    values (o.tenant_id, v_cn, (r->'line'->>'id')::uuid, nullif(r->'line'->>'item_id','')::uuid, r->'line'->>'name',
            (r->>'qty')::numeric, (r->'line'->>'unit_price')::bigint, 0, (r->'line'->>'tax_rate')::numeric,
            (r->>'net')::bigint, (r->>'tax')::bigint, (r->>'total')::bigint, (r->'line'->>'unit_cost')::bigint);
    if nullif(r->'line'->>'item_id','') is not null and exists (select 1 from items where id = (r->'line'->>'item_id')::uuid and track_stock) then
      insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, ref_id, unit_cost, created_by)
      values (o.tenant_id, o.branch_id, (r->'line'->>'item_id')::uuid, (r->>'qty')::numeric, 'refund', v_cn,
              (r->'line'->>'unit_cost')::bigint, auth.uid());
    end if;
    -- serial numbers go back on the shelf
    update item_serials set status = 'in_stock', sale_id = null, sale_line_id = null, sold_at = null, warranty_until = null, source = v_number
     where id in (select id from item_serials where sale_line_id = (r->'line'->>'id')::uuid and status = 'sold' order by serial limit ceil((r->>'qty')::numeric)::int);
  end loop;

  insert into payments(tenant_id, sale_id, tender, amount, status, shift_id, created_by)
  values (o.tenant_id, v_cn, v_tender, -v_total, 'captured', v_shift, auth.uid());

  perform _post(o.tenant_id, o.branch_id, case when v_cancel then 'cancel' else 'refund' end, v_cn, v_number,
    jsonb_build_array(
      jsonb_build_object('key','sales','debit', v_sub),
      jsonb_build_object('key','vat_payable','debit', v_taxsum),
      jsonb_build_object('key', _tender_account(v_tender), 'credit', v_total,
                         'customer_id', case when v_tender in ('on_account','store_credit') then o.customer_id end),
      jsonb_build_object('key','inventory','debit', v_cogs),
      jsonb_build_object('key','cogs','credit', v_cogs)));

  update sales set refunded_total = refunded_total + v_total,
                   status = case when v_cancel then 'cancelled'
                                 when refunded_total + v_total >= total then 'refunded'
                                 else 'partially_refunded' end
   where id = o.id;

  perform _audit(o.tenant_id, o.branch_id, case when v_cancel then 'sale.cancel' else 'sale.refund' end, 'sale', o.id,
                 v_total, v_reason, v_appr, jsonb_build_object('credit_note', v_number, 'tender', v_tender,
                 'same_shift', o.shift_id is not distinct from v_shift));
  return sale_json(v_cn);
end $function$;

-- receive_po: serial numbers are scanned at receipt
CREATE OR REPLACE FUNCTION public.receive_po(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o purchase_orders%rowtype; ol purchase_order_lines%rowtype; it items%rowtype;
  e jsonb; v_qty numeric; v_onhand numeric; v_gr uuid; v_total bigint := 0; v_any boolean := false;
begin
  select * into o from purchase_orders where id = (p->>'po_id')::uuid for update;
  if not found or not can_see_branch(o.tenant_id, o.branch_id) then raise exception 'purchase order not found'; end if;
  perform _require(o.tenant_id, 'inventory.receive', null, null);
  if o.status not in ('approved','partially_received') then raise exception 'the order must be approved before receiving' using errcode = 'ZT422'; end if;

  insert into goods_receipts(tenant_id, po_id, branch_id, supplier_ref, note, total, received_by)
  values (o.tenant_id, o.id, o.branch_id, nullif(p->>'supplier_ref',''), nullif(p->>'note',''), 0, auth.uid())
  returning id into v_gr;

  for e in select * from jsonb_array_elements(coalesce(p->'lines','[]')) loop
    v_qty := (e->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then continue; end if;
    select * into ol from purchase_order_lines where id = (e->>'line_id')::uuid and po_id = o.id for update;
    if not found then raise exception 'line not on this order'; end if;
    if v_qty > ol.qty - ol.received_qty then raise exception 'cannot receive more than ordered' using errcode = 'ZT422'; end if;
    select * into it from items where id = ol.item_id for update;
    select coalesce(sum(qty),0) into v_onhand from stock_movements where item_id = it.id;
    update items set cost = case when greatest(v_onhand,0) + v_qty = 0 then ol.unit_cost
                     else round((greatest(v_onhand,0) * it.cost + v_qty * ol.unit_cost) / (greatest(v_onhand,0) + v_qty)) end
     where id = it.id;
    insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, ref_id, unit_cost, note, created_by)
    values (o.tenant_id, o.branch_id, it.id, v_qty, 'receipt', v_gr, ol.unit_cost, o.number, auth.uid());
    if coalesce(it.track_serial, false) then
      if jsonb_array_length(coalesce(e->'serials','[]')) <> v_qty then raise exception 'scan one serial number per unit of %', it.name using errcode = 'ZT422'; end if;
      begin
        insert into item_serials(tenant_id, item_id, serial, branch_id, source)
        select o.tenant_id, it.id, upper(trim(x)), o.branch_id, o.number from jsonb_array_elements_text(e->'serials') x;
      exception when unique_violation then raise exception 'a serial number of % is already registered', it.name using errcode = 'ZT422'; end;
    end if;
    update purchase_order_lines set received_qty = received_qty + v_qty where id = ol.id;
    v_total := v_total + round(v_qty * ol.unit_cost)::bigint; v_any := true;
  end loop;
  if not v_any then raise exception 'enter at least one received quantity' using errcode = 'ZT422'; end if;

  update goods_receipts set total = v_total where id = v_gr;
  update purchase_orders set status = case when exists (select 1 from purchase_order_lines where po_id = o.id and received_qty < qty)
                                           then 'partially_received' else 'received' end where id = o.id;
  perform _post(o.tenant_id, o.branch_id, 'goods_receipt', v_gr, o.number, jsonb_build_array(
    jsonb_build_object('key','inventory','debit', v_total),
    jsonb_build_object('key','ap','credit', v_total, 'supplier_id', o.supplier_id)));
  return v_gr;
end $function$;


-- ===================================================== 20261118000022_hr_payroll.sql
-- Z Trust · simple HR & payroll
--   employee file with document expiry, leave (annual / sick / emergency / unpaid), salary advances,
--   monthly payroll (basic + allowances + POS commissions + overtime − advances − unpaid leave − deductions),
--   posting to the ledger, payment from the bank, and an end-of-service estimate whose rules are settings.
-- Legal values (leave days, indemnity days, days per month) are tenant settings with defaults, to be confirmed
-- against the labour law that applies to each business before relying on them.

insert into public.coa_template(system_key, code, name_en, name_ar, type, section) values
  ('employee_advances', '1310', 'Employee advances', 'سلف الموظفين', 'asset', 'current_asset')
on conflict (system_key) do nothing;
insert into public.accounts(tenant_id, code, name_en, name_ar, type, system_key)
select t.id, c.code, c.name_en, c.name_ar, c.type, c.system_key from public.tenants t cross join public.coa_template c
 where c.system_key = 'employee_advances' on conflict do nothing;

insert into public.permission_catalog(key, module, name_en, name_ar, limit_kind, sort) values
  ('hr.manage',   'admin', 'Manage employees, documents and leave', 'إدارة الموظفين والوثائق والإجازات', null, 92),
  ('payroll.run', 'admin', 'Prepare, post and pay payroll', 'إعداد الرواتب وترحيلها وصرفها', null, 93)
on conflict (key) do nothing;
update public.role_templates set perms = perms || '{"hr.manage":null}' where key in ('hr','manager');
update public.role_templates set perms = perms || '{"payroll.run":null}' where key in ('hr','accountant');
insert into public.role_permissions(tenant_id, role, permission, limit_value)
select r.tenant_id, r.key, x.perm, null from public.roles r
  join (values ('hr','hr.manage'),('manager','hr.manage'),('hr','payroll.run'),('accountant','payroll.run')) x(role, perm) on x.role = r.key
on conflict do nothing;

create table public.employees (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  branch_id          uuid references public.branches(id),
  user_id            uuid,                    -- the staff login, so POS commissions flow into payroll
  name               text not null,
  name_ar            text,
  job_title          text,
  nationality        text,
  phone              text,
  civil_id           text,
  civil_id_expiry    date,
  passport_no        text,
  passport_expiry    date,
  residency_expiry   date,
  health_card_expiry date,
  license_expiry     date,
  join_date          date not null default current_date,
  end_date           date,
  basic_salary       bigint not null default 0 check (basic_salary >= 0),
  allowances         bigint not null default 0 check (allowances >= 0),
  bank_name          text,
  iban               text,
  annual_leave_days  numeric(5,1),            -- null = the business default
  is_active          boolean not null default true,
  created_at         timestamptz not null default now()
);
create table public.leave_requests (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  kind        text not null check (kind in ('annual','sick','emergency','unpaid')),
  from_date   date not null,
  to_date     date not null check (to_date >= from_date),
  days        numeric(5,1) not null check (days > 0),
  status      text not null default 'approved' check (status in ('pending','approved','rejected')),
  note        text,
  decided_by  uuid,
  created_at  timestamptz not null default now()
);
create table public.employee_advances (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  employee_id      uuid not null references public.employees(id) on delete cascade,
  amount           bigint not null check (amount > 0),
  monthly_deduction bigint not null check (monthly_deduction > 0),
  recovered        bigint not null default 0,
  given_on         date not null default current_date,
  paid_from        text not null check (paid_from in ('cash_safe','bank','petty_cash')),
  note             text,
  created_by       uuid,
  created_at       timestamptz not null default now()
);
create table public.payroll_runs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  month       date not null,                 -- first day of the month
  status      text not null default 'draft' check (status in ('draft','posted','paid')),
  gross       bigint not null default 0,
  deductions  bigint not null default 0,
  net         bigint not null default 0,
  created_by  uuid,
  posted_by   uuid,
  posted_at   timestamptz,
  paid_at     timestamptz,
  created_at  timestamptz not null default now(),
  unique (tenant_id, month)
);
create table public.payroll_lines (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  run_id          uuid not null references public.payroll_runs(id) on delete cascade,
  employee_id     uuid not null references public.employees(id),
  basic           bigint not null default 0,
  allowances      bigint not null default 0,
  commission      bigint not null default 0,
  overtime        bigint not null default 0,
  other_additions bigint not null default 0,
  unpaid_days     numeric(5,1) not null default 0,
  absence         bigint not null default 0,
  advance         bigint not null default 0,
  other_deductions bigint not null default 0,
  net             bigint not null default 0,
  note            text,
  unique (run_id, employee_id)
);
alter table public.employees enable row level security;
alter table public.leave_requests enable row level security;
alter table public.employee_advances enable row level security;
alter table public.payroll_runs enable row level security;
alter table public.payroll_lines enable row level security;
create policy emp_read on public.employees for select using (has_perm(tenant_id, 'hr.manage') or has_perm(tenant_id, 'payroll.run'));
create policy emp_write on public.employees for all using (has_perm(tenant_id, 'hr.manage')) with check (has_perm(tenant_id, 'hr.manage'));
create policy lv_read on public.leave_requests for select using (has_perm(tenant_id, 'hr.manage') or has_perm(tenant_id, 'payroll.run'));
create policy lv_write on public.leave_requests for all using (has_perm(tenant_id, 'hr.manage')) with check (has_perm(tenant_id, 'hr.manage'));
create policy adv_read on public.employee_advances for select using (has_perm(tenant_id, 'hr.manage') or has_perm(tenant_id, 'payroll.run'));
create policy pr_read on public.payroll_runs for select using (has_perm(tenant_id, 'payroll.run'));
create policy pl_read on public.payroll_lines for select using (has_perm(tenant_id, 'payroll.run'));
grant select, insert, update, delete on public.employees, public.leave_requests to authenticated;
grant select on public.employee_advances, public.payroll_runs, public.payroll_lines to authenticated;

/** HR rules for this business: defaults, editable in Settings. */
create or replace function public._hr(p_tenant uuid, p_key text) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((settings->>('hr_' || p_key))::numeric, case p_key
    when 'annual_leave_days' then 30 when 'days_per_month' then 26
    when 'indemnity_first_days' then 15 when 'indemnity_first_years' then 5 when 'indemnity_after_days' then 30 when 'indemnity_cap_months' then 18 end)
  from tenants where id = p_tenant;
$$;

/** Per employee: annual leave earned since joining, taken, balance; years of service; end-of-service estimate; next document to expire. */
create or replace function public.hr_overview(p_tenant uuid, p_as_of date default current_date)
returns table(employee_id uuid, name text, years numeric, leave_earned numeric, leave_taken numeric, leave_balance numeric,
              indemnity bigint, next_expiry date, next_expiry_doc text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (has_perm(p_tenant, 'hr.manage') or has_perm(p_tenant, 'payroll.run')) then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
  select e.id, e.name,
         round(((coalesce(e.end_date, p_as_of) - e.join_date) / 365.0)::numeric, 2),
         round(((coalesce(e.end_date, p_as_of) - e.join_date) / 365.0 * coalesce(e.annual_leave_days, _hr(p_tenant, 'annual_leave_days')))::numeric, 1),
         coalesce((select sum(l.days) from leave_requests l where l.employee_id = e.id and l.kind = 'annual' and l.status = 'approved'), 0),
         round(((coalesce(e.end_date, p_as_of) - e.join_date) / 365.0 * coalesce(e.annual_leave_days, _hr(p_tenant, 'annual_leave_days')))::numeric, 1)
           - coalesce((select sum(l.days) from leave_requests l where l.employee_id = e.id and l.kind = 'annual' and l.status = 'approved'), 0),
         least(
           round((e.basic_salary / _hr(p_tenant, 'days_per_month')) *
             ( least((coalesce(e.end_date, p_as_of) - e.join_date) / 365.0, _hr(p_tenant, 'indemnity_first_years')) * _hr(p_tenant, 'indemnity_first_days')
             + greatest((coalesce(e.end_date, p_as_of) - e.join_date) / 365.0 - _hr(p_tenant, 'indemnity_first_years'), 0) * _hr(p_tenant, 'indemnity_after_days'))),
           e.basic_salary * _hr(p_tenant, 'indemnity_cap_months'))::bigint,
         d.dt, d.doc
    from employees e
    left join lateral (select x.dt, x.doc from (values (e.civil_id_expiry, 'civil_id'), (e.passport_expiry, 'passport'), (e.residency_expiry, 'residency'),
                                                        (e.health_card_expiry, 'health_card'), (e.license_expiry, 'license')) x(dt, doc)
                        where x.dt is not null order by x.dt limit 1) d on true
   where e.tenant_id = p_tenant and e.is_active
   order by e.name;
end $$;
grant execute on function public.hr_overview(uuid, date) to authenticated;

create or replace function public.give_advance(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare e employees%rowtype; v_amt bigint := (p->>'amount')::bigint; v_ded bigint := coalesce((p->>'monthly_deduction')::bigint, (p->>'amount')::bigint);
        v_from text := coalesce(p->>'paid_from','bank'); v_id uuid := gen_random_uuid();
begin
  select * into e from employees where id = (p->>'employee_id')::uuid;
  if not found then raise exception 'employee not found'; end if;
  perform _require(e.tenant_id, 'payroll.run', null, null);
  if v_amt is null or v_amt <= 0 or v_ded <= 0 then raise exception 'amount must be positive' using errcode = 'ZT422'; end if;
  if v_from not in ('cash_safe','bank','petty_cash') then raise exception 'pay the advance from the bank, the safe or petty cash' using errcode = 'ZT422'; end if;
  insert into employee_advances(id, tenant_id, employee_id, amount, monthly_deduction, given_on, paid_from, note, created_by)
  values (v_id, e.tenant_id, e.id, v_amt, least(v_ded, v_amt), coalesce(nullif(p->>'given_on','')::date, current_date), v_from, nullif(p->>'note',''), auth.uid());
  perform _post_ex(e.tenant_id, e.branch_id, 'employee_advance', v_id, 'Advance · ' || e.name, jsonb_build_array(
    jsonb_build_object('key','employee_advances','debit', v_amt), jsonb_build_object('key', v_from, 'credit', v_amt)),
    coalesce(nullif(p->>'given_on','')::date, current_date));
  return v_id;
end $$;
grant execute on function public.give_advance(jsonb) to authenticated;

/** Draft payroll for a month: one line per active employee, commissions from the POS, advance instalments, unpaid leave in the month. */
create or replace function public.prepare_payroll(p_tenant uuid, p_month date) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_m date := date_trunc('month', p_month)::date; v_end date; r payroll_runs%rowtype; e employees%rowtype;
        v_comm bigint; v_adv bigint; v_unpaid numeric; v_abs bigint;
begin
  perform _require(p_tenant, 'payroll.run', null, null);
  v_end := (v_m + interval '1 month - 1 day')::date;
  select * into r from payroll_runs where tenant_id = p_tenant and month = v_m for update;
  if found and r.status <> 'draft' then raise exception 'this month''s payroll is already posted' using errcode = 'ZT422'; end if;
  if not found then
    insert into payroll_runs(tenant_id, month, created_by) values (p_tenant, v_m, auth.uid()) returning * into r;
  end if;
  delete from payroll_lines where run_id = r.id;
  for e in select * from employees where tenant_id = p_tenant and is_active and join_date <= v_end and (end_date is null or end_date >= v_m) loop
    v_comm := case when e.user_id is null then 0 else coalesce((select sum(c.commission) from v_commissions c
                where c.tenant_id = p_tenant and c.staff_id = e.user_id and c.day between v_m and v_end), 0) end;
    v_adv := coalesce((select sum(least(a.monthly_deduction, a.amount - a.recovered)) from employee_advances a where a.employee_id = e.id and a.recovered < a.amount), 0);
    v_unpaid := coalesce((select sum(least(l.to_date, v_end) - greatest(l.from_date, v_m) + 1) from leave_requests l
                 where l.employee_id = e.id and l.kind = 'unpaid' and l.status = 'approved' and l.from_date <= v_end and l.to_date >= v_m), 0);
    v_abs := round(e.basic_salary / _hr(p_tenant, 'days_per_month') * v_unpaid)::bigint;
    insert into payroll_lines(tenant_id, run_id, employee_id, basic, allowances, commission, unpaid_days, absence, advance, net)
    values (p_tenant, r.id, e.id, e.basic_salary, e.allowances, v_comm, v_unpaid, least(v_abs, e.basic_salary),
            least(v_adv, greatest(e.basic_salary + e.allowances + v_comm - least(v_abs, e.basic_salary), 0)), 0);
  end loop;
  perform _payroll_totals(r.id);
  return r.id;
end $$;

create or replace function public._payroll_totals(p_run uuid) returns void
language sql security definer set search_path = public as $$
  update payroll_lines set net = basic + allowances + commission + overtime + other_additions - absence - advance - other_deductions where run_id = p_run;
  update payroll_runs r set gross = x.g, deductions = x.d, net = x.n
    from (select coalesce(sum(basic + allowances + commission + overtime + other_additions), 0) g,
                 coalesce(sum(absence + advance + other_deductions), 0) d, coalesce(sum(net), 0) n from payroll_lines where run_id = p_run) x
   where r.id = p_run;
$$;

/** Edit one line of a draft: overtime, other additions and deductions, note. */
create or replace function public.update_payroll_line(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare l payroll_lines%rowtype; r payroll_runs%rowtype;
begin
  select * into l from payroll_lines where id = (p->>'id')::uuid for update;
  if not found then raise exception 'line not found'; end if;
  select * into r from payroll_runs where id = l.run_id;
  perform _require(r.tenant_id, 'payroll.run', null, null);
  if r.status <> 'draft' then raise exception 'the payroll is already posted' using errcode = 'ZT422'; end if;
  update payroll_lines set overtime = greatest(coalesce((p->>'overtime')::bigint, overtime), 0),
         other_additions = greatest(coalesce((p->>'other_additions')::bigint, other_additions), 0),
         other_deductions = greatest(coalesce((p->>'other_deductions')::bigint, other_deductions), 0),
         advance = greatest(least(coalesce((p->>'advance')::bigint, advance), advance), 0),
         note = coalesce(p->>'note', note) where id = l.id;
  perform _payroll_totals(r.id);
  if exists (select 1 from payroll_lines where run_id = r.id and net < 0) then raise exception 'deductions are larger than the salary' using errcode = 'ZT422'; end if;
end $$;

/** Post: salaries expense (gross − absence − deductions), advances recovered, salaries payable (net). */
create or replace function public.post_payroll(p_run uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r payroll_runs%rowtype; v_adv bigint; v_cost bigint; l payroll_lines%rowtype; a employee_advances%rowtype; v_left bigint;
begin
  select * into r from payroll_runs where id = p_run for update;
  if not found then raise exception 'payroll not found'; end if;
  perform _require(r.tenant_id, 'payroll.run', null, null);
  if r.status <> 'draft' then raise exception 'already posted' using errcode = 'ZT422'; end if;
  perform _payroll_totals(r.id);
  select coalesce(sum(advance), 0), coalesce(sum(basic + allowances + commission + overtime + other_additions - absence - other_deductions), 0)
    into v_adv, v_cost from payroll_lines where run_id = r.id;
  perform _post_ex(r.tenant_id, null, 'payroll', r.id, 'Payroll ' || to_char(r.month, 'YYYY-MM'), jsonb_build_array(
    jsonb_build_object('key','exp_salaries','debit', v_cost),
    jsonb_build_object('key','employee_advances','credit', v_adv),
    jsonb_build_object('key','salaries_payable','credit', v_cost - v_adv)), (r.month + interval '1 month - 1 day')::date);
  -- advance instalments, oldest first
  for l in select * from payroll_lines where run_id = r.id and advance > 0 loop
    v_left := l.advance;
    for a in select * from employee_advances where employee_id = l.employee_id and recovered < amount order by given_on, created_at for update loop
      exit when v_left <= 0;
      update employee_advances set recovered = recovered + least(v_left, amount - recovered) where id = a.id;
      v_left := v_left - least(v_left, a.amount - a.recovered);
    end loop;
  end loop;
  update payroll_runs set status = 'posted', posted_by = auth.uid(), posted_at = now() where id = r.id;
  perform _audit(r.tenant_id, null, 'payroll.post', 'payroll', r.id, r.net, to_char(r.month, 'YYYY-MM'), null);
end $$;

create or replace function public.pay_payroll(p_run uuid, p_from text default 'bank') returns void
language plpgsql security definer set search_path = public as $$
declare r payroll_runs%rowtype;
begin
  select * into r from payroll_runs where id = p_run for update;
  if not found then raise exception 'payroll not found'; end if;
  perform _require(r.tenant_id, 'payroll.run', null, null);
  if r.status <> 'posted' then raise exception 'post the payroll first' using errcode = 'ZT422'; end if;
  if p_from not in ('bank','cash_safe') then raise exception 'pay salaries from the bank or the safe' using errcode = 'ZT422'; end if;
  perform _post_ex(r.tenant_id, null, 'payroll_payment', r.id, 'Salaries paid ' || to_char(r.month, 'YYYY-MM'), jsonb_build_array(
    jsonb_build_object('key','salaries_payable','debit', r.net), jsonb_build_object('key', p_from, 'credit', r.net)));
  update payroll_runs set status = 'paid', paid_at = now() where id = r.id;
end $$;
grant execute on function public.prepare_payroll(uuid, date), public.update_payroll_line(jsonb), public.post_payroll(uuid), public.pay_payroll(uuid, text) to authenticated;


-- ===================================================== 20261118000023_lockdown_execute.sql
-- Z Trust · security fix (P0): function EXECUTE privileges
-- 0006 ran "alter default privileges in schema public revoke execute on functions from public, ...".
-- A schema-level default can only ADD privileges; it never removes the global default (EXECUTE to PUBLIC),
-- so every function created after 0006 was callable by PUBLIC, including the anonymous API key.
-- Most of them check membership and permissions inside, but internal helpers (_doc_no, _list_price,
-- _expected_cash, _payroll_totals, …) did not. This migration:
--   1. keeps every API function the app uses callable by signed-in users (explicit grant),
--   2. removes PUBLIC / anon execute everywhere,
--   3. re-grants anon only the public-page, hub, webhook and API-key entry points,
--   4. makes internal helpers (_name) uncallable from the API,
--   5. fixes the default for future functions at the global level.

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
              and p.proname !~ '^_' and has_function_privilege('authenticated', p.oid, 'EXECUTE') loop
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;

revoke execute on all functions in schema public from public, anon;

-- internal helpers: only other functions (running as owner) call them
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.proname ~ '^_' loop
    execute format('revoke execute on function %s from authenticated', f.sig);
  end loop;
end $$;
-- used inside security-invoker report views
grant execute on function public._voucher_total(uuid) to authenticated;

-- anonymous entry points (each validates a slug, token, key or link itself)
grant execute on function public.payment_link_info(text) to anon;
grant execute on function public.hub_config(text, text), public.hub_sync(text, jsonb) to anon;
grant execute on function public.ingest_delivery_order(text, jsonb) to anon;
grant execute on function public.api_query(text, text, jsonb) to anon;
grant execute on function public.booking_info(text), public.booking_slots(text, uuid, uuid[], date, uuid), public.book_online(text, jsonb) to anon;
grant execute on function public.menu_info(text, text), public.place_order(text, jsonb), public.order_status(uuid) to anon;
-- row-level-security helpers (return false for anonymous callers)
grant execute on function public.is_member(uuid), public.can_see_branch(uuid, uuid), public.has_perm(uuid, text),
                          public.has_feature(uuid, text), public.module_allowed(text, text) to anon;

-- future functions: no implicit EXECUTE for PUBLIC (global default, which a schema-level default cannot override)
alter default privileges revoke execute on functions from public;


-- ===================================================== 20261118000024_local_business_dates.sql
-- Z Trust · business dates in local time
-- The database clock is UTC. Journal entries without an explicit date used current_date, so a sale at 01:30 in
-- Kuwait (22:30 UTC) was booked on the previous day, and on the 1st of a month into the previous (possibly closed) period.
-- Business "today" is now the branch's time zone, else the country's, else UTC.

create or replace function public._today(p_tenant uuid, p_branch uuid default null) returns date
language sql stable security definer set search_path = public as $$
  select (now() at time zone coalesce(
            (select nullif(b.timezone, 'UTC') from branches b where b.id = p_branch),
            (select c.timezone from tenants t join countries c on c.code = t.country_code where t.id = p_tenant),
            'UTC'))::date;
$$;
revoke execute on function public._today(uuid, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public._post_ex(p_tenant uuid, p_branch uuid, p_source text, p_source_id uuid, p_memo text, p_lines jsonb, p_date date DEFAULT NULL::date, p_reference text DEFAULT NULL::text, p_approved_by uuid DEFAULT NULL::uuid, p_reversal_of bigint DEFAULT NULL::bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_dr bigint; v_cr bigint; v_prev text; v_no bigint; v_id bigint; l jsonb; v_acct uuid; v_cc uuid; v_branch uuid;
begin
  select coalesce(sum((x->>'debit')::bigint),0), coalesce(sum((x->>'credit')::bigint),0) into v_dr, v_cr
    from jsonb_array_elements(p_lines) x;
  if v_dr <> v_cr then raise exception 'unbalanced journal: debit % credit %', v_dr, v_cr; end if;
  if v_dr = 0 then return null; end if;

  perform pg_advisory_xact_lock(hashtext('je:' || p_tenant::text));
  select hash, entry_no into v_prev, v_no from journal_entries where tenant_id = p_tenant order by entry_no desc limit 1;
  insert into journal_entries(tenant_id, branch_id, entry_no, entry_date, source_type, source_id, memo, reference, approved_by,
                              reversal_of, prev_hash, hash, created_by)
  values (p_tenant, p_branch, coalesce(v_no, 0) + 1, coalesce(p_date, _today(p_tenant, p_branch)), p_source, p_source_id, p_memo, p_reference,
          p_approved_by, p_reversal_of, v_prev, null, auth.uid())
  returning id into v_id;

  for l in select * from jsonb_array_elements(p_lines) loop
    if coalesce((l->>'debit')::bigint,0) = 0 and coalesce((l->>'credit')::bigint,0) = 0 then continue; end if;
    if (l->>'debit')::bigint < 0 or (l->>'credit')::bigint < 0 then raise exception 'negative journal amount'; end if;
    if l ? 'account_id' then
      select id into v_acct from accounts where id = (l->>'account_id')::uuid and tenant_id = p_tenant;
      if v_acct is null then raise exception 'unknown account'; end if;
    else
      v_acct := _acct(p_tenant, l->>'key');
    end if;
    v_branch := coalesce(nullif(l->>'branch_id','')::uuid, p_branch);
    v_cc := nullif(l->>'cost_center_id','')::uuid;
    if v_cc is not null and not exists (select 1 from cost_centers where id = v_cc and tenant_id = p_tenant) then raise exception 'unknown cost centre'; end if;
    if v_cc is null and v_branch is not null then
      select id into v_cc from cost_centers where tenant_id = p_tenant and branch_id = v_branch and is_active order by code limit 1;
    end if;
    insert into journal_lines(tenant_id, entry_id, account_id, branch_id, debit, credit, customer_id, supplier_id, cost_center_id)
    values (p_tenant, v_id, v_acct, v_branch,
            coalesce((l->>'debit')::bigint,0), coalesce((l->>'credit')::bigint,0),
            nullif(l->>'customer_id','')::uuid, nullif(l->>'supplier_id','')::uuid, v_cc);
  end loop;
  update journal_entries set hash = _entry_digest(v_id) where id = v_id;
  return v_id;
end $function$;


-- ===================================================== 20261118000025_dashboard_alerts.sql
-- Z Trust · "Needs attention" in one call (P0 performance)
-- The dashboard used to download up to 1,000 invoices and several lists to count them in the browser.
-- This returns only the counts (and the unpaid amount), each part gated by the module and the user's permissions.

create or replace function public.dashboard_alerts(p_tenant uuid, p_branch uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_today date; v jsonb := '{}';
begin
  if not can_see_branch(p_tenant, p_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  v_today := _today(p_tenant, p_branch);
  if has_perm(p_tenant, 'inventory.view') or has_perm(p_tenant, 'catalog.manage') or has_perm(p_tenant, 'reports.all') then
    select v || jsonb_build_object(
             'out', count(*) filter (where on_hand <= 0),
             'low', count(*) filter (where on_hand > 0 and reorder_point is not null and on_hand <= reorder_point))
      into v from v_inventory where tenant_id = p_tenant and branch_id = p_branch;
    if has_feature(p_tenant, 'batches') then
      v := v || jsonb_build_object('exp', (select count(*) from v_batches where tenant_id = p_tenant and branch_id = p_branch and on_hand > 0 and days_left <= 7));
    end if;
  end if;
  if has_perm(p_tenant, 'reports.all') or has_perm(p_tenant, 'payments.receive') then
    select v || jsonb_build_object('unpaid', count(*), 'unpaid_amount', coalesce(sum(total - paid_total - refunded_total), 0))
      into v from sales where tenant_id = p_tenant and branch_id = p_branch and doc_type = 'invoice' and status <> 'cancelled' and total - paid_total - refunded_total > 0;
  end if;
  if has_feature(p_tenant, 'qr_ordering') then
    v := v || jsonb_build_object('online', (select count(*) from online_orders where tenant_id = p_tenant and branch_id = p_branch and status = 'pending'));
  end if;
  if has_feature(p_tenant, 'tables') then
    v := v || jsonb_build_object('tables', (select count(*) from open_orders where tenant_id = p_tenant and branch_id = p_branch and status = 'open'));
  end if;
  if has_feature(p_tenant, 'job_cards') or has_feature(p_tenant, 'preorders') then
    select v || jsonb_build_object('ready', count(*) filter (where status = 'ready'),
                                   'late', count(*) filter (where status <> 'ready' and due_at < now()))
      into v from work_orders where tenant_id = p_tenant and branch_id = p_branch and status in ('received','in_progress','ready');
  end if;
  if has_feature(p_tenant, 'appointments') then
    v := v || jsonb_build_object('appts', (select count(*) from appointments a join branches b on b.id = a.branch_id
            where a.tenant_id = p_tenant and a.branch_id = p_branch and (a.starts_at at time zone coalesce(nullif(b.timezone, 'UTC'), 'UTC'))::date = v_today
              and a.status in ('booked','confirmed','arrived')));
  end if;
  if has_feature(p_tenant, 'own_delivery') then
    v := v || jsonb_build_object('deliv', (select count(*) from deliveries where tenant_id = p_tenant and branch_id = p_branch and status in ('pending','assigned','picked_up')));
  end if;
  if has_perm(p_tenant, 'hr.manage') then
    v := v || jsonb_build_object('docs', (select count(*) from employees e where e.tenant_id = p_tenant and e.is_active and
            least(e.civil_id_expiry, e.passport_expiry, e.residency_expiry, e.health_card_expiry, e.license_expiry) <= v_today + 30));
  end if;
  if has_perm(p_tenant, 'payables.pay') or has_perm(p_tenant, 'purchase.create') then
    v := v || jsonb_build_object('requests', (select count(*) from purchase_requests where tenant_id = p_tenant and branch_id = p_branch and status = 'pending'));
  end if;
  return v;
end $$;
revoke execute on function public.dashboard_alerts(uuid, uuid) from public, anon;
grant execute on function public.dashboard_alerts(uuid, uuid) to authenticated;


-- ===================================================== 20261118000026_payroll_deductions.sql
-- Z Trust · payroll deductions
-- Social insurance per employee (employee share deducted from pay, employer share as a cost; both owed to the authority),
-- a fixed monthly deduction per employee, and total deductions on the payroll report.
-- Rates are per employee (e.g. nationals vs expatriates) and the base is a setting (basic or basic + allowances).

insert into public.coa_template(system_key, code, name_en, name_ar, type, section) values
  ('social_insurance_payable', '2410', 'Social insurance payable', 'تأمينات اجتماعية مستحقة', 'liability', 'current_liability'),
  ('exp_social_insurance',     '6010', 'Social insurance (employer share)', 'التأمينات الاجتماعية (حصة صاحب العمل)', 'expense', 'operating_expense')
on conflict (system_key) do nothing;
insert into public.accounts(tenant_id, code, name_en, name_ar, type, system_key)
select t.id, c.code, c.name_en, c.name_ar, c.type, c.system_key from public.tenants t cross join public.coa_template c
 where c.system_key in ('social_insurance_payable','exp_social_insurance') on conflict do nothing;

alter table public.employees add column if not exists insurance_pct numeric(5,2) not null default 0 check (insurance_pct between 0 and 100);
alter table public.employees add column if not exists insurance_employer_pct numeric(5,2) not null default 0 check (insurance_employer_pct between 0 and 100);
alter table public.employees add column if not exists fixed_deduction bigint not null default 0 check (fixed_deduction >= 0);
alter table public.employees add column if not exists fixed_deduction_label text;
alter table public.payroll_lines add column if not exists insurance bigint not null default 0;
alter table public.payroll_lines add column if not exists insurance_employer bigint not null default 0;
alter table public.payroll_lines add column if not exists fixed_deduction bigint not null default 0;

create or replace function public.prepare_payroll(p_tenant uuid, p_month date) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_m date := date_trunc('month', p_month)::date; v_end date; r payroll_runs%rowtype; e employees%rowtype;
        v_comm bigint; v_adv bigint; v_unpaid numeric; v_abs bigint; v_base bigint;
begin
  perform _require(p_tenant, 'payroll.run', null, null);
  v_end := (v_m + interval '1 month - 1 day')::date;
  select * into r from payroll_runs where tenant_id = p_tenant and month = v_m for update;
  if found and r.status <> 'draft' then raise exception 'this month''s payroll is already posted' using errcode = 'ZT422'; end if;
  if not found then
    insert into payroll_runs(tenant_id, month, created_by) values (p_tenant, v_m, auth.uid()) returning * into r;
  end if;
  delete from payroll_lines where run_id = r.id;
  for e in select * from employees where tenant_id = p_tenant and is_active and join_date <= v_end and (end_date is null or end_date >= v_m) loop
    v_comm := case when e.user_id is null then 0 else coalesce((select sum(c.commission) from v_commissions c
                where c.tenant_id = p_tenant and c.staff_id = e.user_id and c.day between v_m and v_end), 0) end;
    v_adv := coalesce((select sum(least(a.monthly_deduction, a.amount - a.recovered)) from employee_advances a where a.employee_id = e.id and a.recovered < a.amount), 0);
    v_unpaid := coalesce((select sum(least(l.to_date, v_end) - greatest(l.from_date, v_m) + 1) from leave_requests l
                 where l.employee_id = e.id and l.kind = 'unpaid' and l.status = 'approved' and l.from_date <= v_end and l.to_date >= v_m), 0);
    v_abs := round(e.basic_salary / _hr(p_tenant, 'days_per_month') * v_unpaid)::bigint;
    -- social insurance on the basic salary, or on basic + allowances (setting hr_insurance_base = 'gross')
    v_base := case when coalesce((select settings->>'hr_insurance_base' from tenants where id = p_tenant), 'basic') = 'gross' then e.basic_salary + e.allowances else e.basic_salary end;
    insert into payroll_lines(tenant_id, run_id, employee_id, basic, allowances, commission, unpaid_days, absence, advance, insurance, insurance_employer, fixed_deduction, net)
    values (p_tenant, r.id, e.id, e.basic_salary, e.allowances, v_comm, v_unpaid, least(v_abs, e.basic_salary),
            least(v_adv, greatest(e.basic_salary + e.allowances + v_comm - least(v_abs, e.basic_salary), 0)),
            round(v_base * coalesce(e.insurance_pct, 0) / 100)::bigint, round(v_base * coalesce(e.insurance_employer_pct, 0) / 100)::bigint,
            coalesce(e.fixed_deduction, 0), 0);
  end loop;
  perform _payroll_totals(r.id);
  return r.id;
end $$;

create or replace function public._payroll_totals(p_run uuid) returns void
language sql security definer set search_path = public as $$
  update payroll_lines set net = basic + allowances + commission + overtime + other_additions - absence - advance - other_deductions - insurance - fixed_deduction where run_id = p_run;
  update payroll_runs r set gross = x.g, deductions = x.d, net = x.n
    from (select coalesce(sum(basic + allowances + commission + overtime + other_additions), 0) g,
                 coalesce(sum(absence + advance + other_deductions + insurance + fixed_deduction), 0) d, coalesce(sum(net), 0) n from payroll_lines where run_id = p_run) x
   where r.id = p_run;
$$;

create or replace function public.update_payroll_line(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare l payroll_lines%rowtype; r payroll_runs%rowtype;
begin
  select * into l from payroll_lines where id = (p->>'id')::uuid for update;
  if not found then raise exception 'line not found'; end if;
  select * into r from payroll_runs where id = l.run_id;
  perform _require(r.tenant_id, 'payroll.run', null, null);
  if r.status <> 'draft' then raise exception 'the payroll is already posted' using errcode = 'ZT422'; end if;
  update payroll_lines set overtime = greatest(coalesce((p->>'overtime')::bigint, overtime), 0),
         other_additions = greatest(coalesce((p->>'other_additions')::bigint, other_additions), 0),
         other_deductions = greatest(coalesce((p->>'other_deductions')::bigint, other_deductions), 0),
         insurance = greatest(coalesce((p->>'insurance')::bigint, insurance), 0),
         fixed_deduction = greatest(coalesce((p->>'fixed_deduction')::bigint, fixed_deduction), 0),
         advance = greatest(least(coalesce((p->>'advance')::bigint, advance), advance), 0),
         note = coalesce(p->>'note', note) where id = l.id;
  perform _payroll_totals(r.id);
  if exists (select 1 from payroll_lines where run_id = r.id and net < 0) then raise exception 'deductions are larger than the salary' using errcode = 'ZT422'; end if;
end $$;

create or replace function public.post_payroll(p_run uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r payroll_runs%rowtype; v_adv bigint; v_cost bigint; v_ins bigint; v_emp bigint; l payroll_lines%rowtype; a employee_advances%rowtype; v_left bigint;
begin
  select * into r from payroll_runs where id = p_run for update;
  if not found then raise exception 'payroll not found'; end if;
  perform _require(r.tenant_id, 'payroll.run', null, null);
  if r.status <> 'draft' then raise exception 'already posted' using errcode = 'ZT422'; end if;
  perform _payroll_totals(r.id);
  -- salary cost = gross − unpaid leave − other deductions − fixed deductions; the employee's insurance share is part of the cost but owed to the authority
  select coalesce(sum(advance), 0), coalesce(sum(basic + allowances + commission + overtime + other_additions - absence - other_deductions - fixed_deduction), 0),
         coalesce(sum(insurance), 0), coalesce(sum(insurance_employer), 0)
    into v_adv, v_cost, v_ins, v_emp from payroll_lines where run_id = r.id;
  perform _post_ex(r.tenant_id, null, 'payroll', r.id, 'Payroll ' || to_char(r.month, 'YYYY-MM'), jsonb_build_array(
    jsonb_build_object('key','exp_salaries','debit', v_cost),
    jsonb_build_object('key','exp_social_insurance','debit', v_emp),
    jsonb_build_object('key','employee_advances','credit', v_adv),
    jsonb_build_object('key','social_insurance_payable','credit', v_ins + v_emp),
    jsonb_build_object('key','salaries_payable','credit', v_cost - v_adv - v_ins)), (r.month + interval '1 month - 1 day')::date);
  -- advance instalments, oldest first
  for l in select * from payroll_lines where run_id = r.id and advance > 0 loop
    v_left := l.advance;
    for a in select * from employee_advances where employee_id = l.employee_id and recovered < amount order by given_on, created_at for update loop
      exit when v_left <= 0;
      update employee_advances set recovered = recovered + least(v_left, amount - recovered) where id = a.id;
      v_left := v_left - least(v_left, a.amount - a.recovered);
    end loop;
  end loop;
  update payroll_runs set status = 'posted', posted_by = auth.uid(), posted_at = now() where id = r.id;
  perform _audit(r.tenant_id, null, 'payroll.post', 'payroll', r.id, r.net, to_char(r.month, 'YYYY-MM'), null);
end $$;


-- ===================================================== 20261118000027_restaurant_retail.sql
-- Z Trust · restaurants (Foodics-level) and retail (Dynamics 365 Commerce-level) features
--   discounts: quantity tiers and spend thresholds (mix-and-match "cheapest free" is the existing buy X get Y)
--   loyalty tiers (earning multiplier by spend in the last 12 months), punch cards (buy N, the reward is free)
--   coursing (later courses held in the kitchen until fired), delivery zones (fee + minimum order)
--   digital receipt link, brands (multi-brand / cloud kitchen), clienteling (birthday, tags, notes), store checklists

-- ================================================================ discounts
alter table public.promotions drop constraint if exists promotions_kind_check;
alter table public.promotions add constraint promotions_kind_check check (kind in ('percent','amount','bxgy','bundle','qty_tier','threshold'));

-- ================================================================ loyalty tiers
create table public.loyalty_tiers (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  name            text not null,
  name_ar         text,
  min_spend       bigint not null default 0,      -- net purchases in the last 12 months
  earn_multiplier numeric(5,2) not null default 1 check (earn_multiplier > 0),
  color           text
);
alter table public.loyalty_tiers enable row level security;
create policy lt_read on public.loyalty_tiers for select using (is_member(tenant_id));
create policy lt_write on public.loyalty_tiers for all using (has_perm(tenant_id, 'catalog.manage')) with check (has_perm(tenant_id, 'catalog.manage'));
grant select, insert, update, delete on public.loyalty_tiers to authenticated;

create or replace function public.customer_tier(p_customer uuid)
returns table(id uuid, name text, name_ar text, earn_multiplier numeric, spend bigint, next_name text, next_min bigint)
language sql stable security definer set search_path = public as $$
  with c as (select c.id, c.tenant_id from customers c where c.id = p_customer and is_member(c.tenant_id)),
  s as (select coalesce(sum(case when x.doc_type = 'invoice' then x.total else -x.total end), 0)::bigint spend
          from sales x join c on x.customer_id = c.id where x.created_at > now() - interval '12 months' and x.status <> 'cancelled')
  select t.id, t.name, t.name_ar, t.earn_multiplier, s.spend,
         (select n.name from loyalty_tiers n join c on n.tenant_id = c.tenant_id where n.min_spend > s.spend order by n.min_spend limit 1),
         (select n.min_spend from loyalty_tiers n join c on n.tenant_id = c.tenant_id where n.min_spend > s.spend order by n.min_spend limit 1)
    from s left join lateral (select lt.* from loyalty_tiers lt join c on lt.tenant_id = c.tenant_id where lt.min_spend <= s.spend order by lt.min_spend desc limit 1) t on true;
$$;
grant execute on function public.customer_tier(uuid) to authenticated;

-- ================================================================ punch cards
create table public.punch_programs (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  name           text not null,
  name_ar        text,
  item_ids       uuid[],
  category_ids   uuid[],
  punches_needed int not null check (punches_needed between 2 and 100),
  reward_item_id uuid not null references public.items(id),
  is_active      boolean not null default true
);
create table public.punch_moves (
  id         bigint generated always as identity primary key,
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  program_id uuid not null references public.punch_programs(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  sale_id    uuid references public.sales(id),
  punches    int not null,
  created_at timestamptz not null default now()
);
create index on public.punch_moves(customer_id, program_id);
alter table public.punch_programs enable row level security;
alter table public.punch_moves enable row level security;
create policy pp_read on public.punch_programs for select using (is_member(tenant_id));
create policy pp_write on public.punch_programs for all using (has_perm(tenant_id, 'catalog.manage')) with check (has_perm(tenant_id, 'catalog.manage'));
create policy pm_read on public.punch_moves for select using (is_member(tenant_id));
grant select, insert, update, delete on public.punch_programs to authenticated;
grant select on public.punch_moves to authenticated;

create or replace function public.customer_punches(p_customer uuid)
returns table(program_id uuid, name text, name_ar text, punches bigint, punches_needed int, reward_item_id uuid)
language sql stable security definer set search_path = public as $$
  select pp.id, pp.name, pp.name_ar, coalesce((select sum(m.punches) from punch_moves m where m.program_id = pp.id and m.customer_id = p_customer), 0),
         pp.punches_needed, pp.reward_item_id
    from punch_programs pp join customers c on c.tenant_id = pp.tenant_id
   where c.id = p_customer and pp.is_active and is_member(c.tenant_id);
$$;
grant execute on function public.customer_punches(uuid) to authenticated;

/** After a sale: redeem the rewards claimed (checking the balance) and earn one punch per qualifying unit. */
create or replace function public._punch_apply(p_tenant uuid, p_sale uuid, p_customer uuid, p_lines jsonb, p_used jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare u jsonb; pp punch_programs%rowtype; v_have bigint; v_earn numeric;
begin
  for u in select * from jsonb_array_elements(p_used) loop
    select * into pp from punch_programs where id = (u->>'program')::uuid;
    select coalesce(sum(punches), 0) into v_have from punch_moves where program_id = pp.id and customer_id = p_customer;
    if v_have < pp.punches_needed * (u->>'qty')::numeric then raise exception 'not enough punches on the % card', pp.name using errcode = 'ZT422'; end if;
    insert into punch_moves(tenant_id, program_id, customer_id, sale_id, punches) values (p_tenant, pp.id, p_customer, p_sale, -(pp.punches_needed * (u->>'qty')::numeric)::int);
  end loop;
  if p_customer is null then return; end if;
  for pp in select * from punch_programs where tenant_id = p_tenant and is_active loop
    select coalesce(sum(floor((x->>'qty')::numeric)), 0) into v_earn
      from jsonb_array_elements(p_lines) x left join items i on i.id = (x->>'item_id')::uuid
     where x->>'punch_program_id' is null and i.id is not null
       and (i.id = any(coalesce(pp.item_ids, '{}')) or i.parent_id = any(coalesce(pp.item_ids, '{}')) or i.category_id = any(coalesce(pp.category_ids, '{}')));
    if v_earn > 0 then insert into punch_moves(tenant_id, program_id, customer_id, sale_id, punches) values (p_tenant, pp.id, p_customer, p_sale, v_earn::int); end if;
  end loop;
end $$;
revoke execute on function public._punch_apply(uuid, uuid, uuid, jsonb, jsonb) from public, anon, authenticated;

-- ================================================================ coursing
alter table public.items add column if not exists course smallint check (course between 1 and 5);
alter table public.kitchen_ticket_items add column if not exists course smallint;
alter table public.kitchen_ticket_items add column if not exists held boolean not null default false;

/** Fire the next course of an order: its held items appear on the kitchen screens. */
create or replace function public.fire_course(p_branch uuid, p_order_ref text, p_course smallint) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int; v_tenant uuid := (select tenant_id from branches where id = p_branch);
begin
  if not can_see_branch(v_tenant, p_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  if not (has_perm(v_tenant, 'kds.bump') or has_perm(v_tenant, 'sale.create')) then raise exception 'not allowed' using errcode = '42501'; end if;
  update kitchen_ticket_items i set held = false from kitchen_tickets k
   where k.id = i.ticket_id and k.branch_id = p_branch and k.order_ref = p_order_ref and i.course = p_course and i.held;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
grant execute on function public.fire_course(uuid, text, smallint) to authenticated;

-- ================================================================ delivery zones
create table public.delivery_zones (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  branch_id  uuid references public.branches(id),
  name       text not null,
  name_ar    text,
  fee        bigint not null default 0 check (fee >= 0),
  min_order  bigint not null default 0 check (min_order >= 0),
  eta_min    int,
  is_active  boolean not null default true
);
alter table public.delivery_zones enable row level security;
create policy dz_read on public.delivery_zones for select using (is_member(tenant_id));
create policy dz_write on public.delivery_zones for all using (has_perm(tenant_id, 'settings.manage') or my_role(tenant_id) = 'owner') with check (has_perm(tenant_id, 'settings.manage') or my_role(tenant_id) = 'owner');
grant select, insert, update, delete on public.delivery_zones to authenticated;
alter table public.deliveries add column if not exists zone_id uuid references public.delivery_zones(id);
alter table public.deliveries add column if not exists fee bigint not null default 0;

-- ================================================================ digital receipts
alter table public.sales add column if not exists public_token uuid not null default gen_random_uuid();
create unique index if not exists sales_public_token on public.sales(public_token);
/** The receipt behind a link or QR (no login): business name and logo, lines, totals, payments. */
create or replace function public.receipt_public(p_token uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('number', s.number, 'doc_type', s.doc_type, 'created_at', s.created_at, 'subtotal', s.subtotal, 'tax_total', s.tax_total,
           'total', s.total, 'discount_total', s.discount_total, 'note', s.reason,
           'lines', (select coalesce(jsonb_agg(jsonb_build_object('name', l.name, 'qty', l.qty, 'line_total', l.line_total) order by l.name), '[]') from sale_lines l where l.sale_id = s.id),
           'payments', (select coalesce(jsonb_agg(jsonb_build_object('tender', p.tender, 'amount', p.amount, 'method', p.method, 'status', p.status)), '[]') from payments p where p.sale_id = s.id),
           'tenant', jsonb_build_object('name', t.name, 'name_ar', t.name_ar, 'tax_number', t.tax_number, 'logo_url', t.logo_url, 'currency', t.currency,
                                        'currency_decimals', t.currency_decimals, 'country_code', t.country_code, 'settings', t.settings - 'hr_annual_leave_days'),
           'branch', jsonb_build_object('name', b.name, 'name_ar', b.name_ar, 'address', b.address))
    from sales s join tenants t on t.id = s.tenant_id join branches b on b.id = s.branch_id where s.public_token = p_token;
$$;
revoke execute on function public.receipt_public(uuid) from public;
grant execute on function public.receipt_public(uuid) to anon, authenticated;

-- ================================================================ brands (multi-brand / cloud kitchen)
create table public.brands (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name      text not null,
  name_ar   text,
  logo_url  text,
  is_active boolean not null default true
);
alter table public.brands enable row level security;
create policy br_read on public.brands for select using (is_member(tenant_id));
create policy br_write on public.brands for all using (has_perm(tenant_id, 'catalog.manage')) with check (has_perm(tenant_id, 'catalog.manage'));
grant select, insert, update, delete on public.brands to authenticated;
alter table public.items add column if not exists brand_id uuid references public.brands(id) on delete set null;

-- ================================================================ clienteling
alter table public.customers add column if not exists birthday date;
alter table public.customers add column if not exists tags text[];
alter table public.customers add column if not exists preferences text;
create table public.customer_notes (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  note        text not null,
  follow_up   date,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
alter table public.customer_notes enable row level security;
create policy cn_read on public.customer_notes for select using (is_member(tenant_id));
create policy cn_write on public.customer_notes for insert with check (is_member(tenant_id) and (has_perm(tenant_id, 'customers.manage') or has_perm(tenant_id, 'sale.create')));
grant select, insert on public.customer_notes to authenticated;

-- ================================================================ store checklists (opening / closing / custom)
create table public.checklists (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name      text not null,
  name_ar   text,
  items     text[] not null,
  is_active boolean not null default true
);
create table public.checklist_runs (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  branch_id    uuid not null references public.branches(id),
  checklist_id uuid not null references public.checklists(id) on delete cascade,
  run_date     date not null,
  done         jsonb not null default '{}',       -- item index → {by, at}
  completed_at timestamptz,
  unique (checklist_id, branch_id, run_date)
);
alter table public.checklists enable row level security;
alter table public.checklist_runs enable row level security;
create policy ck_read on public.checklists for select using (is_member(tenant_id));
create policy ck_write on public.checklists for all using (has_perm(tenant_id, 'settings.manage') or my_role(tenant_id) = 'owner') with check (has_perm(tenant_id, 'settings.manage') or my_role(tenant_id) = 'owner');
create policy cr_read on public.checklist_runs for select using (can_see_branch(tenant_id, branch_id));
grant select, insert, update, delete on public.checklists to authenticated;
grant select on public.checklist_runs to authenticated;

/** Tick (or untick) one item of today's checklist for this branch. */
create or replace function public.tick_checklist(p_checklist uuid, p_branch uuid, p_index int, p_done boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c checklists%rowtype; r checklist_runs%rowtype; v_day date;
begin
  select * into c from checklists where id = p_checklist;
  if not found or not can_see_branch(c.tenant_id, p_branch) then raise exception 'not allowed' using errcode = '42501'; end if;
  v_day := _today(c.tenant_id, p_branch);
  insert into checklist_runs(tenant_id, branch_id, checklist_id, run_date) values (c.tenant_id, p_branch, c.id, v_day)
  on conflict (checklist_id, branch_id, run_date) do nothing;
  update checklist_runs set done = case when p_done then done || jsonb_build_object(p_index::text, jsonb_build_object('by', (select display_name from memberships where tenant_id = c.tenant_id and user_id = auth.uid()), 'at', now()))
                                        else done - p_index::text end
   where checklist_id = c.id and branch_id = p_branch and run_date = v_day returning * into r;
  update checklist_runs set completed_at = case when (select count(*) from jsonb_object_keys(r.done)) >= array_length(c.items, 1) then now() end where id = r.id returning * into r;
  return to_jsonb(r);
end $$;
grant execute on function public.tick_checklist(uuid, uuid, int, boolean) to authenticated;

-- ================================================================ re-issued: checkout (tiers, punch cards, delivery zones), promotions engine, kitchen tickets (courses)
CREATE OR REPLACE FUNCTION public.complete_sale(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  t tenants%rowtype;
  v_branch uuid := (p->>'branch_id')::uuid;
  v_shift uuid := nullif(p->>'shift_id','')::uuid;
  v_client uuid := (p->>'client_id')::uuid;
  v_customer uuid := nullif(p->>'customer_id','')::uuid;
  v_at timestamptz := coalesce(nullif(p->>'device_created_at','')::timestamptz, now());
  v_existing uuid; v_sale uuid; v_number text; v_appr uuid;
  l jsonb; it items%rowtype; pay jsonb; cp customer_packages%rowtype; w work_orders%rowtype; oo open_orders%rowtype;
  v_qty numeric; v_price bigint; v_list_price bigint; v_disc bigint; v_promo bigint; v_pkg_disc bigint; v_rate numeric; v_gross bigint; v_tax bigint; v_net bigint; v_total_line bigint;
  v_list bigint := 0; v_manual bigint := 0; v_promo_total bigint := 0; v_pkg_total bigint := 0;
  v_sub bigint := 0; v_sub_deferred bigint := 0; v_taxsum bigint := 0; v_total bigint := 0; v_cogs bigint := 0;
  v_paysum bigint := 0; v_captured bigint := 0; v_credit_use bigint := 0; v_sc_use bigint := 0; v_loyalty bigint := 0; v_dep bigint := 0;
  v_lines jsonb := '[]'; v_je jsonb := '[]'; v_pid uuid; v_tender tender_type; v_amt bigint; v_ucost bigint; v_track boolean;
  v_pre jsonb := '[]'; v_allow jsonb; v_idx int := 0; v_mods jsonb; v_mod_add bigint; v_mod_cost bigint; v_mod_names text; v_mod_ar text;
  v_pkg_value bigint; v_tender_list jsonb := '[]'; v_point_value numeric; v_points int; v_earn_base bigint; g record; v_cnt int;
  v_sub_gift bigint := 0; gc gift_cards%rowtype; v_gift_use jsonb := '[]'; v_cod bigint := 0; v_code text; oq online_orders%rowtype;
  v_punch jsonb := '[]'; v_mult numeric := 1; v_zone delivery_zones%rowtype;
  v_override boolean := false; v_cashsum bigint := 0; v_slid uuid; v_ser text[]; v_n int;
begin
  select * into t from tenants where id = (p->>'tenant_id')::uuid;
  if not found or not is_member(t.id) then raise exception 'not a member of this business' using errcode = '42501'; end if;
  if not can_see_branch(t.id, v_branch) or not exists (select 1 from branches where id = v_branch and tenant_id = t.id) then
    raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(t.id, 'sale.create', null, null);

  -- idempotency: replays from the offline outbox return the original sale
  select id into v_existing from sales where tenant_id = t.id and client_id = v_client;
  if v_existing is not null then return sale_json(v_existing); end if;

  if v_shift is not null and not exists (select 1 from shifts where id = v_shift and branch_id = v_branch and closed_at is null) then v_shift := null; end if;
  if v_customer is not null and not exists (select 1 from customers where id = v_customer and tenant_id = t.id) then raise exception 'unknown customer'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]')) = 0 then raise exception 'empty sale'; end if;

  -- ---- pass 1: list prices with add-ons, for the promotion engine
  for l in select * from jsonb_array_elements(p->'lines') loop
    v_idx := v_idx + 1;
    select coalesce(sum(o.price), 0) into v_mod_add from modifier_options o
     where o.tenant_id = t.id and o.id in (select jsonb_array_elements_text((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end))::uuid);
    select * into it from items where id = nullif(l->>'item_id','')::uuid and tenant_id = t.id;
    v_pre := v_pre || jsonb_build_object('idx', v_idx, 'item_id', it.id, 'qty', (l->>'qty')::numeric,
              'gross', round((l->>'qty')::numeric * coalesce((l->>'unit_price')::bigint, coalesce(_list_price(t.id, v_customer, it.id), it.price, 0) + v_mod_add)));
  end loop;
  v_allow := case when has_feature(t.id, 'promotions') then promo_allowance(t.id, v_at, v_pre, p->>'coupon') else '[]' end;

  -- ---- pass 2: price every line
  v_idx := 0;
  for l in select * from jsonb_array_elements(p->'lines') loop
    v_idx := v_idx + 1;
    it := null; cp := null;
    if nullif(l->>'item_id','') is not null then
      select * into it from items where id = (l->>'item_id')::uuid and tenant_id = t.id;
      if not found then raise exception 'unknown item %', l->>'item_id'; end if;
    end if;
    if it.item_type = 'ingredient' then raise exception 'ingredients are not sold directly: %', it.name using errcode = 'ZT422'; end if;
    if it.is_template then raise exception 'choose a size or colour for %', it.name using errcode = 'ZT422'; end if;
    if it.item_type = 'package' and v_customer is null then raise exception 'choose the customer who buys the package' using errcode = 'ZT422'; end if;
    if it.item_type = 'gift_card' then
      perform _require_feature(t.id, 'gift_cards');
      if coalesce((l->>'unit_price')::bigint, 0) <= 0 then raise exception 'enter the gift card amount' using errcode = 'ZT422'; end if;
    end if;
    v_qty := (l->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'quantity must be positive'; end if;

    -- add-ons: valid options of this item's groups; required groups must be answered
    select coalesce(jsonb_agg(jsonb_build_object('option_id', o.id, 'name', o.name, 'name_ar', o.name_ar, 'price', o.price) order by g2.sort, o.sort), '[]'),
           coalesce(sum(o.price), 0), coalesce(sum(round(o.qty * coalesce(oi.cost, 0))), 0),
           string_agg(o.name, ', ' order by g2.sort, o.sort), string_agg(coalesce(o.name_ar, o.name), '، ' order by g2.sort, o.sort)
      into v_mods, v_mod_add, v_mod_cost, v_mod_names, v_mod_ar
      from modifier_options o join modifier_groups g2 on g2.id = o.group_id
      join item_modifier_groups ig on ig.group_id = g2.id and ig.item_id = it.id
      left join items oi on oi.id = o.item_id
     where o.tenant_id = t.id and o.is_active and o.id in (select jsonb_array_elements_text((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end))::uuid);
    if jsonb_array_length(v_mods) < jsonb_array_length((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end)) then raise exception 'an add-on does not belong to %', it.name using errcode = 'ZT422'; end if;
    for g in select g3.name, g3.min_select, g3.max_select, (select count(*) from jsonb_array_elements(v_mods) m join modifier_options mo on mo.id = (m->>'option_id')::uuid where mo.group_id = g3.id) as n
               from item_modifier_groups ig2 join modifier_groups g3 on g3.id = ig2.group_id where ig2.item_id = it.id loop
      if g.n < g.min_select or g.n > g.max_select then raise exception 'choose % for %', g.name, it.name using errcode = 'ZT422'; end if;
    end loop;

    v_ucost := case when it.item_type = 'recipe' then recipe_cost(it.id) else coalesce(it.cost, 0) end + v_mod_cost;
    v_track := coalesce(it.track_stock, false) and coalesce(it.item_type, 'standard') = 'standard';
    v_list_price := coalesce(_list_price(t.id, v_customer, it.id), it.price, 0) + v_mod_add;
    v_price := coalesce((l->>'unit_price')::bigint, v_list_price);
    -- a typed price on a catalogue item is a price change (gift cards and open items are priced at the till)
    if it.id is not null and it.item_type <> 'gift_card' and v_price <> v_list_price then v_override := true; end if;
    -- serial / IMEI: one in-stock number per unit
    v_ser := null;
    if coalesce(it.track_serial, false) then
      v_ser := array(select upper(trim(x)) from jsonb_array_elements_text(case when jsonb_typeof(l->'serials') = 'array' then l->'serials' else '[]'::jsonb end) x where trim(x) <> '');
      if v_qty <> floor(v_qty) or coalesce(array_length(v_ser, 1), 0) <> v_qty or (select count(distinct x) from unnest(v_ser) x) <> v_qty then
        raise exception 'scan one serial number per unit of %', it.name using errcode = 'ZT422'; end if;
      if (select count(*) from item_serials where tenant_id = t.id and item_id = it.id and status = 'in_stock' and upper(serial) = any(v_ser)) <> v_qty then
        raise exception 'serial number not in stock for %', it.name using errcode = 'ZT422'; end if;
    end if;
    v_disc  := coalesce((l->>'discount')::bigint, 0);
    if v_price < 0 or v_disc < 0 then raise exception 'negative price or discount'; end if;
    -- promotion: what the POS claims, capped at what the rules allow for this line
    v_promo := least(greatest(coalesce((l->>'promo_discount')::bigint, 0), 0),
                     coalesce((select (x->>'discount')::bigint from jsonb_array_elements(v_allow) x where (x->>'idx')::int = v_idx), 0));
    v_rate  := coalesce(it.tax_rate, t.vat_rate);
    -- a gift card is a voucher for later purchases: no VAT now, the money is owed to the holder
    if it.item_type = 'gift_card' then v_rate := 0; v_promo := 0; end if;
    -- punch-card reward: the whole line is free; the punches are checked and used after pricing
    if nullif(l->>'punch_program_id','') is not null then
      if v_customer is null then raise exception 'choose the customer whose card is used' using errcode = 'ZT422'; end if;
      if not exists (select 1 from punch_programs pp where pp.id = (l->>'punch_program_id')::uuid and pp.tenant_id = t.id and pp.is_active and pp.reward_item_id = it.id) then
        raise exception 'this item is not the reward of that card' using errcode = 'ZT422'; end if;
      v_promo := round(v_qty * v_price)::bigint - v_disc;
      v_punch := v_punch || jsonb_build_object('program', l->>'punch_program_id', 'qty', v_qty);
    end if;

    -- a session from a prepaid package: the line is valued at the package's price per session, VAT was charged when it was sold
    v_pkg_disc := 0; v_pkg_value := null;
    if nullif(l->>'customer_package_id','') is not null then
      select * into cp from customer_packages where id = (l->>'customer_package_id')::uuid and tenant_id = t.id for update;
      if not found or cp.customer_id is distinct from v_customer then raise exception 'this package belongs to another customer' using errcode = 'ZT422'; end if;
      if cp.status <> 'active' or cp.expires_on < v_at::date then raise exception 'the package has expired or is used up' using errcode = 'ZT422'; end if;
      if cp.covers is not null and not (it.id = any(cp.covers)) then raise exception 'the package does not cover %', it.name using errcode = 'ZT422'; end if;
      if cp.kind <> 'sessions' or v_qty <> floor(v_qty) or cp.sessions_used + v_qty > cp.sessions_total then
        raise exception 'not enough sessions left in the package' using errcode = 'ZT422'; end if;
      v_pkg_value := least(package_session_value(cp.id, v_qty::int), round(v_qty * v_price)::bigint);
      v_pkg_disc := round(v_qty * v_price)::bigint - v_pkg_value; v_promo := 0; v_disc := 0; v_rate := 0;
      update customer_packages set sessions_used = sessions_used + v_qty::int, released = released + v_pkg_value,
             status = case when sessions_used + v_qty::int >= sessions_total then 'used' else status end where id = cp.id;
      v_pkg_total := v_pkg_total + v_pkg_value;
    end if;

    v_gross := round(v_qty * v_price)::bigint - v_disc - v_promo - v_pkg_disc;
    if v_gross < 0 then raise exception 'discount larger than line'; end if;
    if t.prices_include_tax then
      v_tax := round(v_gross * v_rate / (100 + v_rate))::bigint; v_net := v_gross - v_tax; v_total_line := v_gross;
    else
      v_net := v_gross; v_tax := round(v_net * v_rate / 100)::bigint; v_total_line := v_net + v_tax;
    end if;
    v_list := v_list + round(v_qty * v_list_price)::bigint;
    v_manual := v_manual + v_disc + greatest(round(v_qty * (v_list_price - v_price))::bigint, 0);
    v_promo_total := v_promo_total + v_promo;
    v_sub := v_sub + v_net; v_taxsum := v_taxsum + v_tax; v_total := v_total + v_total_line;
    if it.item_type = 'package' then v_sub_deferred := v_sub_deferred + v_net; end if;
    if it.item_type = 'gift_card' then v_sub_gift := v_sub_gift + v_net; end if;
    if it.id is not null and (v_track or it.item_type = 'recipe' or v_mod_cost > 0) then v_cogs := v_cogs + round(v_qty * v_ucost)::bigint; end if;
    if nullif(l->>'staff_id','') is not null and not exists (select 1 from memberships where tenant_id = t.id and user_id = (l->>'staff_id')::uuid) then
      raise exception 'unknown staff member'; end if;
    v_lines := v_lines || jsonb_build_object('item_id', it.id, 'item_type', it.item_type,
      'name', coalesce(nullif(l->>'name',''), it.name, 'Item') || coalesce(' (' || v_mod_names || ')', ''),
      'qty', v_qty, 'unit_price', v_price, 'discount', v_disc + v_pkg_disc, 'tax_rate', v_rate, 'net', v_net, 'tax', v_tax,
      'total', v_total_line, 'unit_cost', v_ucost, 'track', v_track, 'note', nullif(l->>'note',''), 'modifiers', case when jsonb_array_length(v_mods) > 0 then v_mods end,
      'staff_id', nullif(l->>'staff_id',''), 'promo_id', case when v_promo > 0 then (select x->>'promo_id' from jsonb_array_elements(v_allow) x where (x->>'idx')::int = v_idx) end,
      'promo_discount', v_promo, 'customer_package_id', cp.id, 'pkg_value', v_pkg_value, 'gift_code', nullif(upper(trim(l->>'gift_code')),''), 'serials', to_jsonb(v_ser), 'warranty', it.warranty_months, 'punch_program_id', nullif(l->>'punch_program_id',''));
  end loop;

  -- ---- manual discount / price override approval (promotions and package sessions need none)
  if v_manual > 0 then
    v_appr := _require(t.id, 'sale.discount', round(v_manual * 100.0 / nullif(v_list,0), 2), p->>'approver_pin');
  end if;

  if v_override then
    v_appr := coalesce(_require(t.id, 'sale.price', null, p->>'approver_pin'), v_appr);
  end if;

  -- ---- server-side tenders: package sessions, then the deposit of the job / pre-order
  if v_pkg_total > 0 then v_tender_list := v_tender_list || jsonb_build_object('tender', 'package', 'amount', v_pkg_total); end if;
  if nullif(p->>'work_order_id','') is not null then
    select * into w from work_orders where id = (p->>'work_order_id')::uuid and tenant_id = t.id for update;
    if not found or w.status in ('collected','cancelled') then raise exception 'this order is closed' using errcode = 'ZT422'; end if;
    v_dep := least(w.deposit_paid - w.deposit_used, v_total - v_pkg_total);
    if v_dep > 0 then v_tender_list := v_tender_list || jsonb_build_object('tender', 'deposit', 'amount', v_dep); end if;
  end if;

  -- ---- tenders from the POS
  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    v_tender := (pay->>'tender')::tender_type; v_amt := (pay->>'amount')::bigint;
    if v_amt is null or v_amt <= 0 then raise exception 'payment amounts must be positive'; end if;
    if v_tender in ('package','deposit') then raise exception 'package and deposit amounts are applied automatically' using errcode = 'ZT422'; end if;
    v_paysum := v_paysum + v_amt;
    if v_tender = 'cash' then v_cashsum := v_cashsum + v_amt; end if;
    if v_tender in ('on_account','payment_link','store_credit','loyalty') and v_customer is null then
      raise exception 'choose a customer for % payments', v_tender; end if;
    if v_tender = 'on_account' then v_credit_use := v_credit_use + v_amt; end if;
    if v_tender = 'store_credit' then v_sc_use := v_sc_use + v_amt; end if;
    if v_tender = 'loyalty' then v_loyalty := v_loyalty + v_amt; end if;
    if v_tender = 'gift_card' then
      v_code := upper(trim(coalesce(pay->>'reference','')));
      select * into gc from gift_cards where tenant_id = t.id and code = v_code for update;
      if not found or gc.status <> 'active' or (gc.expires_on is not null and gc.expires_on < v_at::date) then raise exception 'gift card % is not valid', v_code using errcode = 'ZT422'; end if;
      if gc.balance - coalesce((select sum((x->>'amount')::bigint) from jsonb_array_elements(v_gift_use) x where x->>'id' = gc.id::text), 0) < v_amt then
        raise exception 'gift card % has only %', v_code, gc.balance using errcode = 'ZT422'; end if;
      v_gift_use := v_gift_use || jsonb_build_object('id', gc.id, 'amount', v_amt);
    end if;
    if v_tender = 'cod' then
      perform _require_feature(t.id, 'own_delivery');
      if jsonb_typeof(p->'delivery') <> 'object' then raise exception 'cash on delivery needs a delivery address' using errcode = 'ZT422'; end if;
      v_cod := v_cod + v_amt;
    end if;
    v_tender_list := v_tender_list || jsonb_build_object('tender', v_tender, 'amount', v_amt, 'reference', pay->>'reference', 'method', left(nullif(pay->>'method',''), 40));
  end loop;
  if v_paysum + v_pkg_total + v_dep <> v_total then
    raise exception 'payments (%) must equal the total (%)', v_paysum, v_total - v_pkg_total - v_dep using errcode = 'ZT422'; end if;
  -- cash ceiling per invoice (a setting: off / warn on the till / block here)
  if coalesce(t.settings->>'cash_limit_mode', 'off') = 'block' and coalesce((t.settings->>'cash_limit')::bigint, 0) > 0
     and v_cashsum > (t.settings->>'cash_limit')::bigint then
    raise exception 'CASH_LIMIT: cash above % is not accepted on one invoice; use card or K-Net for the rest', (t.settings->>'cash_limit') using errcode = 'ZT422'; end if;
  if v_credit_use > 0 and customer_balance(v_customer) + v_credit_use > (select credit_limit from customers where id = v_customer) then
    v_appr := coalesce(_require(t.id, 'sale.over_credit', null, p->>'approver_pin'), v_appr);
  end if;
  if v_sc_use > customer_store_credit(v_customer) then raise exception 'not enough store credit'; end if;
  if v_loyalty > 0 then
    perform _require_feature(t.id, 'loyalty');
    v_point_value := coalesce((t.settings->>'loyalty_point_value')::numeric, 0);
    if v_point_value <= 0 then raise exception 'set the value of a point in Settings first' using errcode = 'ZT422'; end if;
    v_points := ceil(v_loyalty / v_point_value);
    if v_points > customer_points(v_customer) then raise exception 'not enough points' using errcode = 'ZT422'; end if;
    if v_points < coalesce((t.settings->>'loyalty_min_points')::int, 0) then
      raise exception 'redeem at least % points', (t.settings->>'loyalty_min_points') using errcode = 'ZT422'; end if;
  end if;

  -- ---- write documents
  v_number := _next_number(t.id, v_branch, 'invoice');
  insert into sales(tenant_id, branch_id, shift_id, client_id, doc_type, number, customer_id, subtotal, discount_total,
                    tax_total, total, paid_total, approved_by, created_by, device_created_at, reason, channel_id, external_ref)
  values (t.id, v_branch, v_shift, v_client, 'invoice', v_number, v_customer, v_sub, v_manual + v_promo_total, v_taxsum, v_total, 0,
          v_appr, auth.uid(), nullif(p->>'device_created_at','')::timestamptz, nullif(p->>'note',''),
          (select id from delivery_channels where id = nullif(p->>'channel_id','')::uuid and tenant_id = t.id),
          case when nullif(p->>'channel_id','') is not null then nullif(p->>'external_ref','') end)
  returning id into v_sale;

  for l in select * from jsonb_array_elements(v_lines) loop
    insert into sale_lines(tenant_id, sale_id, item_id, name, qty, unit_price, discount, tax_rate, net_amount, tax_amount, line_total, unit_cost, note,
                           modifiers, staff_id, promo_id, promo_discount, customer_package_id)
    values (t.id, v_sale, nullif(l->>'item_id','')::uuid, l->>'name', (l->>'qty')::numeric, (l->>'unit_price')::bigint,
            (l->>'discount')::bigint, (l->>'tax_rate')::numeric, (l->>'net')::bigint, (l->>'tax')::bigint, (l->>'total')::bigint,
            (l->>'unit_cost')::bigint, nullif(l->>'note',''), nullif(l->'modifiers', 'null'::jsonb), nullif(l->>'staff_id','')::uuid,
            nullif(l->>'promo_id','')::uuid, (l->>'promo_discount')::bigint, nullif(l->>'customer_package_id','')::uuid)
    returning id into v_slid;
    if jsonb_typeof(l->'serials') = 'array' then
      update item_serials set status = 'sold', sale_id = v_sale, sale_line_id = v_slid, sold_at = now(), branch_id = v_branch,
             warranty_until = case when (l->>'warranty')::int > 0 then current_date + make_interval(months => (l->>'warranty')::int) end
       where tenant_id = t.id and item_id = (l->>'item_id')::uuid and status = 'in_stock'
         and upper(serial) in (select jsonb_array_elements_text(l->'serials'));
    end if;
    if (l->>'track')::boolean then
      insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, ref_id, unit_cost, created_by)
      values (t.id, v_branch, (l->>'item_id')::uuid, -(l->>'qty')::numeric, 'sale', v_sale, (select cost from items where id = (l->>'item_id')::uuid), auth.uid());
    end if;
    -- add-ons that use stock (oat milk, extra cheese)
    insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, ref_id, unit_cost, note, created_by)
    select t.id, v_branch, o.item_id, -(o.qty * (l->>'qty')::numeric), 'sale', v_sale, oi.cost, 'add-on', auth.uid()
      from jsonb_array_elements((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end)) m join modifier_options o on o.id = (m->>'option_id')::uuid
      join items oi on oi.id = o.item_id and oi.track_stock
     where o.qty > 0;
    if nullif(l->>'customer_package_id','') is not null then
      insert into package_uses(tenant_id, package_id, sale_id, sessions, amount, used_by)
      values (t.id, (l->>'customer_package_id')::uuid, v_sale, (l->>'qty')::numeric::int, (l->>'pkg_value')::bigint, auth.uid());
    end if;
    -- a package sold: the customer gets it; its net value waits in deferred revenue
    if l->>'item_type' = 'package' then
      insert into customer_packages(tenant_id, customer_id, item_id, name, kind, sessions_total, price_paid, covers, sale_id, starts_on, expires_on)
      select t.id, v_customer, d.item_id, l->>'name', d.kind, case when d.kind = 'sessions' then d.sessions * (l->>'qty')::numeric::int end,
             (l->>'net')::bigint, d.covers, v_sale, v_at::date, v_at::date + d.validity_days
        from package_defs d where d.item_id = (l->>'item_id')::uuid;
      if not found then raise exception 'set up what the package % includes first', l->>'name' using errcode = 'ZT422'; end if;
    end if;
    -- a gift card sold: one card per unit, with the code on the pre-printed card or a new one
    if l->>'item_type' = 'gift_card' then
      for v_cnt in 1 .. greatest((l->>'qty')::numeric::int, 1) loop
        v_code := case when v_cnt = 1 and l->>'gift_code' is not null then l->>'gift_code' else 'GC' || upper(encode(gen_random_bytes(5), 'hex')) end;
        begin
          insert into gift_cards(tenant_id, code, initial, balance, customer_id, sale_id, expires_on)
          values (t.id, v_code, (l->>'total')::bigint / greatest((l->>'qty')::numeric::int, 1), (l->>'total')::bigint / greatest((l->>'qty')::numeric::int, 1), v_customer, v_sale,
                  case when coalesce((t.settings->>'gift_card_months')::int, 0) > 0 then v_at::date + make_interval(months => (t.settings->>'gift_card_months')::int) end)
          returning * into gc;
        exception when unique_violation then raise exception 'gift card code % is already used', v_code using errcode = 'ZT422'; end;
        insert into gift_card_moves(tenant_id, card_id, sale_id, amount, kind) values (t.id, gc.id, v_sale, gc.initial, 'issue');
      end loop;
    end if;
  end loop;

  for pay in select * from jsonb_array_elements(v_tender_list) loop
    v_tender := (pay->>'tender')::tender_type; v_amt := (pay->>'amount')::bigint;
    insert into payments(tenant_id, sale_id, tender, amount, reference, method, status, shift_id, created_by)
    values (t.id, v_sale, v_tender, v_amt, nullif(pay->>'reference',''), pay->>'method',
            case when v_tender in ('payment_link','cod') then 'pending' else 'captured' end, v_shift, auth.uid())
    returning id into v_pid;
    if v_tender = 'payment_link' then insert into payment_links(tenant_id, sale_id, payment_id, amount) values (t.id, v_sale, v_pid, v_amt); end if;
    if v_tender not in ('on_account','payment_link','cod') then v_captured := v_captured + v_amt; end if;
    v_je := v_je || jsonb_build_object('key', _tender_account(v_tender), 'debit', v_amt,
              'customer_id', case when v_tender in ('on_account','payment_link','store_credit','deposit') then v_customer end);
  end loop;
  update sales set paid_total = v_captured where id = v_sale;

  v_je := v_je || jsonb_build_array(
    jsonb_build_object('key','sales','credit', v_sub - v_sub_deferred - v_sub_gift),
    jsonb_build_object('key','gift_cards','credit', v_sub_gift),
    jsonb_build_object('key','deferred_revenue','credit', v_sub_deferred),
    jsonb_build_object('key','vat_payable','credit', v_taxsum),
    jsonb_build_object('key','cogs','debit', v_cogs),
    jsonb_build_object('key','inventory','credit', v_cogs));
  perform _post(t.id, v_branch, 'sale', v_sale, v_number, v_je);

  if v_manual > 0 then
    perform _audit(t.id, v_branch, 'sale.discount', 'sale', v_sale, v_manual, nullif(p->>'note',''), v_appr,
                   jsonb_build_object('percent', round(v_manual * 100.0 / nullif(v_list,0), 2)));
  end if;

  -- ---- gift card redemptions
  for pay in select * from jsonb_array_elements(v_gift_use) loop
    update gift_cards set balance = balance - (pay->>'amount')::bigint where id = (pay->>'id')::uuid;
    insert into gift_card_moves(tenant_id, card_id, sale_id, amount, kind) values (t.id, (pay->>'id')::uuid, v_sale, -(pay->>'amount')::bigint, 'redeem');
  end loop;

  -- ---- loyalty: redeem, then earn on what was paid with money
  if v_loyalty > 0 then
    insert into loyalty_ledger(tenant_id, customer_id, sale_id, points, kind, created_by) values (t.id, v_customer, v_sale, -v_points, 'redeem', auth.uid());
  end if;
  if v_customer is not null and has_feature(t.id, 'loyalty') and coalesce((t.settings->>'loyalty_earn')::numeric, 0) > 0 then
    v_earn_base := v_total - v_loyalty - v_pkg_total - v_dep - v_sc_use - v_sub_gift - coalesce((select sum((x->>'amount')::bigint) from jsonb_array_elements(v_gift_use) x), 0);
    -- loyalty tier (silver, gold…) multiplies the points earned
    v_mult := coalesce((select earn_multiplier from customer_tier(v_customer)), 1);
    v_points := floor(v_earn_base / (10 ^ t.currency_decimals) * (t.settings->>'loyalty_earn')::numeric * v_mult);
    if v_points > 0 then
      insert into loyalty_ledger(tenant_id, customer_id, sale_id, points, kind, created_by) values (t.id, v_customer, v_sale, v_points, 'earn', auth.uid());
    end if;
  end if;

  -- ---- what this sale closes
  if w.id is not null then
    update work_orders set deposit_used = deposit_used + v_dep, status = 'collected', collected_at = now(), sale_id = v_sale where id = w.id;
  end if;
  if nullif(p->>'appointment_id','') is not null then
    update appointments set status = 'completed', sale_id = v_sale, updated_at = now()
     where id = (p->>'appointment_id')::uuid and tenant_id = t.id and status not in ('cancelled','completed');
  end if;
  if nullif(p->>'open_order_id','') is not null then
    select * into oo from open_orders where id = (p->>'open_order_id')::uuid and tenant_id = t.id and status = 'open' for update;
    if found then
      update open_orders set
        lines = case when p ? 'open_order_keys'
                     then coalesce((select jsonb_agg(x) from jsonb_array_elements(lines) x where not (x->>'key') in (select jsonb_array_elements_text(p->'open_order_keys'))), '[]')
                     else '[]' end,
        sale_ids = sale_ids || v_sale, updated_at = now()
       where id = oo.id;
      update open_orders set status = 'closed', closed_at = now() where id = oo.id and jsonb_array_length(lines) = 0;
    end if;
  end if;

  -- a quotation, sales order or delivery note invoiced from the till
  if nullif(p->>'sales_doc_id','') is not null then
    update sales_docs set status = 'invoiced', sale_id = v_sale, updated_at = now()
     where tenant_id = t.id and status not in ('invoiced','cancelled','rejected')
       and (id = (p->>'sales_doc_id')::uuid or id = (select source_id from sales_docs where id = (p->>'sales_doc_id')::uuid));
  end if;

  if nullif(p->>'online_order_id','') is not null then
    update online_orders set status = 'paid', sale_id = v_sale where id = (p->>'online_order_id')::uuid and tenant_id = t.id and status in ('pending','accepted');
  end if;
  -- own delivery: the order goes to a driver; cash on delivery is collected by the driver
  if jsonb_typeof(p->'delivery') = 'object' then
    perform _require_feature(t.id, 'own_delivery');
    -- delivery zone: minimum order (before the fee line)
    if nullif(p->'delivery'->>'zone_id','') is not null then
      select * into v_zone from delivery_zones where id = (p->'delivery'->>'zone_id')::uuid and tenant_id = t.id and is_active;
      if not found then raise exception 'unknown delivery zone' using errcode = 'ZT422'; end if;
      if v_total - v_zone.fee < v_zone.min_order then raise exception 'the minimum order for % is %', v_zone.name, v_zone.min_order using errcode = 'ZT422'; end if;
    end if;
    insert into deliveries(tenant_id, branch_id, sale_id, customer_id, address, phone, note, driver_id, status, cash_to_collect, assigned_at)
    values (t.id, v_branch, v_sale, v_customer, coalesce(nullif(p->'delivery'->>'address',''), (select address from customers where id = v_customer)),
            coalesce(nullif(p->'delivery'->>'phone',''), (select phone from customers where id = v_customer)), nullif(p->'delivery'->>'note',''),
            nullif(p->'delivery'->>'driver_id','')::uuid, case when nullif(p->'delivery'->>'driver_id','') is not null then 'assigned' else 'pending' end, v_cod,
            case when nullif(p->'delivery'->>'driver_id','') is not null then now() end);
    update deliveries set zone_id = v_zone.id, fee = coalesce(v_zone.fee, 0) where sale_id = v_sale and v_zone.id is not null;
  end if;

  perform _punch_apply(t.id, v_sale, v_customer, v_lines, v_punch);
  perform _consume_recipes(v_sale);
  if nullif(p->>'open_order_id','') is null then perform _kitchen_from_sale(v_sale, p); end if;
  return sale_json(v_sale);
end $function$;

CREATE OR REPLACE FUNCTION public.promo_allowance(p_tenant uuid, p_at timestamp with time zone, p_lines jsonb, p_coupon text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  pr promotions%rowtype; v_tz text; v_local timestamp; best jsonb := '{}'; d jsonb; l jsonb; c jsonb;
  v_q numeric; v_sum bigint; v_disc bigint; v_sets numeric; v_set_value bigint; v_share bigint; v_given bigint;
  v_units jsonb; v_chunk int; v_i int; v_n int; u jsonb;
begin
  select b.timezone into v_tz from branches b where b.tenant_id = p_tenant order by code limit 1;
  v_local := p_at at time zone coalesce(v_tz, 'UTC');
  for pr in select * from promotions where tenant_id = p_tenant and is_active
      and (starts_on is null or v_local::date >= starts_on) and (ends_on is null or v_local::date <= ends_on)
      and (weekdays is null or extract(isodow from v_local)::int = any(weekdays))
      and (time_from is null or v_local::time >= time_from) and (time_to is null or v_local::time < time_to)
      and (coupon_code is null or upper(coupon_code) = upper(coalesce(p_coupon, '')))
  loop
    d := '{}';   -- idx → discount for this promotion
    -- qualifying lines
    with q as (
      select (x->>'idx')::int idx, (x->>'item_id')::uuid item_id, (x->>'qty')::numeric qty, (x->>'gross')::bigint gross, i.category_id, i.parent_id
        from jsonb_array_elements(p_lines) x left join items i on i.id = (x->>'item_id')::uuid
       where pr.kind = 'bundle'
          or (pr.item_ids is null and pr.category_ids is null)
          or (x->>'item_id')::uuid = any(coalesce(pr.item_ids, '{}')) or i.parent_id = any(coalesce(pr.item_ids, '{}'))
          or i.category_id = any(coalesce(pr.category_ids, '{}')))
    select jsonb_agg(jsonb_build_object('idx', idx, 'item_id', item_id, 'qty', qty, 'gross', gross)) into l from q;
    if l is null then continue; end if;
    select coalesce(sum((x->>'qty')::numeric), 0), coalesce(sum((x->>'gross')::bigint), 0) into v_q, v_sum from jsonb_array_elements(l) x;
    if pr.kind <> 'bundle' and v_q < pr.min_qty then continue; end if;

    if pr.kind = 'percent' then
      select jsonb_object_agg(x->>'idx', round((x->>'gross')::bigint * (pr.params->>'percent')::numeric / 100)) into d from jsonb_array_elements(l) x;
    elsif pr.kind = 'amount' then
      if v_sum <= 0 or v_sum < coalesce((pr.params->>'min_amount')::bigint, 0) then continue; end if;
      v_disc := least((pr.params->>'amount')::bigint, v_sum); v_given := 0; v_n := jsonb_array_length(l); v_i := 0;
      for c in select x from jsonb_array_elements(l) x order by (x->>'idx')::int loop
        v_i := v_i + 1;
        v_share := case when v_i = v_n then v_disc - v_given else round(v_disc * (c->>'gross')::bigint / v_sum::numeric) end;
        v_given := v_given + v_share; d := d || jsonb_build_object(c->>'idx', v_share);
      end loop;
    elsif pr.kind = 'bxgy' then
      -- whole units, dearest first; in every group of buy+get units the cheapest "get" units are discounted
      select jsonb_agg(jsonb_build_object('idx', x->>'idx', 'unit', round((x->>'gross')::bigint / (x->>'qty')::numeric)) order by (x->>'gross')::bigint / (x->>'qty')::numeric desc, (x->>'idx')::int)
        into v_units from jsonb_array_elements(l) x cross join generate_series(1, floor((x->>'qty')::numeric)::int);
      v_chunk := (pr.params->>'buy')::int + (pr.params->>'get')::int;
      v_n := coalesce(jsonb_array_length(v_units), 0);
      for v_i in 0 .. (v_n / v_chunk) * v_chunk - 1 loop
        if v_i % v_chunk >= (pr.params->>'buy')::int then
          u := v_units -> v_i;
          d := d || jsonb_build_object(u->>'idx', coalesce((d->>(u->>'idx'))::bigint, 0) + round((u->>'unit')::bigint * coalesce((pr.params->>'percent')::numeric, 100) / 100));
        end if;
      end loop;
    elsif pr.kind = 'qty_tier' then
      -- quantity tiers on the qualifying lines together: the highest tier reached applies to all of them
      select (x->>'percent')::numeric into v_share from jsonb_array_elements(pr.params->'tiers') x
       where (x->>'qty')::numeric <= v_q order by (x->>'qty')::numeric desc limit 1;
      if v_share is null then continue; end if;
      select jsonb_object_agg(x->>'idx', round((x->>'gross')::bigint * v_share / 100)) into d from jsonb_array_elements(l) x;
    elsif pr.kind = 'threshold' then
      -- spend thresholds on the qualifying lines: the highest threshold reached gives % or an amount, spread by value
      select x into c from jsonb_array_elements(pr.params->'tiers') x where (x->>'min')::bigint <= v_sum order by (x->>'min')::bigint desc limit 1;
      if c is null or v_sum <= 0 then continue; end if;
      v_disc := least(case when c ? 'percent' then round(v_sum * (c->>'percent')::numeric / 100) else coalesce((c->>'amount')::bigint, 0) end, v_sum);
      v_given := 0; v_n := jsonb_array_length(l); v_i := 0;
      for c in select x from jsonb_array_elements(l) x order by (x->>'idx')::int loop
        v_i := v_i + 1;
        v_share := case when v_i = v_n then v_disc - v_given else round(v_disc * (c->>'gross')::bigint / v_sum::numeric) end;
        v_given := v_given + v_share; d := d || jsonb_build_object(c->>'idx', v_share);
      end loop;
    elsif pr.kind = 'bundle' then
      -- complete sets of the components; the saving is spread over the component lines by value
      v_sets := null; v_set_value := 0;
      for c in select * from jsonb_array_elements(pr.params->'components') loop
        select coalesce(sum((x->>'qty')::numeric), 0), coalesce(sum((x->>'gross')::bigint)::numeric / nullif(sum((x->>'qty')::numeric), 0), 0)
          into v_q, v_share from jsonb_array_elements(l) x where (x->>'item_id') = c->>'item_id';
        v_sets := least(coalesce(v_sets, 1e9), floor(v_q / (c->>'qty')::numeric));
        v_set_value := v_set_value + round(v_share * (c->>'qty')::numeric);
      end loop;
      if coalesce(v_sets, 0) < 1 or v_set_value <= (pr.params->>'price')::bigint then continue; end if;
      v_disc := round(v_sets * (v_set_value - (pr.params->>'price')::bigint)); v_given := 0;
      v_n := jsonb_array_length(pr.params->'components'); v_i := 0;
      for c in select * from jsonb_array_elements(pr.params->'components') loop
        v_i := v_i + 1;
        select min((x->>'idx')::int), coalesce(sum((x->>'gross')::bigint)::numeric / nullif(sum((x->>'qty')::numeric), 0), 0)
          into v_n, v_share from jsonb_array_elements(l) x where (x->>'item_id') = c->>'item_id';
        v_share := case when v_i = jsonb_array_length(pr.params->'components') then v_disc - v_given
                        else round(v_disc * v_share * (c->>'qty')::numeric / v_set_value) end;
        v_given := v_given + v_share;
        d := d || jsonb_build_object(v_n::text, coalesce((d->>v_n::text)::bigint, 0) + v_share);
      end loop;
    end if;

    -- keep the best promotion per line
    for c in select jsonb_build_object('k', key, 'v', value) from jsonb_each(coalesce(d, '{}')) loop
      if (c->>'v')::bigint > 0 and (c->>'v')::bigint > coalesce((best->(c->>'k')->>'discount')::bigint, 0) then
        best := best || jsonb_build_object(c->>'k', jsonb_build_object('idx', (c->>'k')::int, 'promo_id', pr.id, 'discount',
                  least((c->>'v')::bigint, (select (x->>'gross')::bigint from jsonb_array_elements(p_lines) x where x->>'idx' = c->>'k'))));
      end if;
    end loop;
  end loop;
  return coalesce((select jsonb_agg(value order by (value->>'idx')::int) from jsonb_each(best)), '[]');
end $function$;

CREATE OR REPLACE FUNCTION public._kitchen_from_lines(p_tenant uuid, p_branch uuid, p_order uuid, p_ref text, p_type text, p_table text, p_lines jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; v_default uuid; v_ticket uuid; n int := 0; v_first smallint;
begin
  if not has_feature(p_tenant, 'kitchen') or jsonb_array_length(p_lines) = 0 then return 0; end if;
  select id into v_default from kitchen_stations where branch_id = p_branch and is_active order by is_default desc, sort, name limit 1;
  if v_default is null then return 0; end if;
  -- coursing: later courses wait until the kitchen (or the waiter) fires them
  select min(i.course) into v_first from jsonb_array_elements(p_lines) x join items i on i.id = (x->>'item_id')::uuid where i.course is not null;
  for r in
    select coalesce(ks.id, v_default) as station_id,
           jsonb_agg(jsonb_build_object('name', x->>'name', 'name_ar', i.name_ar, 'qty', (x->>'qty')::numeric, 'note', x->>'note', 'course', i.course) order by i.course nulls first, x->>'name') as items
      from jsonb_array_elements(p_lines) x
      left join items i on i.id = (x->>'item_id')::uuid
      left join categories c on c.id = i.category_id
      left join kitchen_stations ks on ks.id = c.station_id and ks.is_active and ks.branch_id = p_branch
     group by 1
  loop
    insert into kitchen_tickets(tenant_id, branch_id, station_id, open_order_id, order_ref, order_type, table_no)
    values (p_tenant, p_branch, r.station_id, p_order, p_ref, p_type, p_table) returning id into v_ticket;
    insert into kitchen_ticket_items(tenant_id, ticket_id, name, name_ar, qty, note, course, held)
    select p_tenant, v_ticket, x->>'name', x->>'name_ar', (x->>'qty')::numeric, x->>'note', nullif(x->>'course','')::smallint,
           coalesce(nullif(x->>'course','')::smallint > v_first, false) from jsonb_array_elements(r.items) x;
    n := n + 1;
  end loop;
  return n;
end $function$;


-- ===================================================== 20261118000028_coursing_from_sale.sql
-- Z Trust · coursing also for tickets created from a paid sale (counter / takeaway / delivery)
CREATE OR REPLACE FUNCTION public._kitchen_from_sale(p_sale uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s sales%rowtype; k jsonb := p->'kitchen'; r record; v_ticket uuid; v_default uuid; v_first smallint;
begin
  if k is null or jsonb_typeof(k) <> 'object' then return; end if;
  if coalesce((k->>'hub')::boolean, false) then return; end if;
  select * into s from sales where id = p_sale;
  if not has_feature(s.tenant_id, 'kitchen') then return; end if;   -- kitchen switched off: no tickets
  select id into v_default from kitchen_stations where branch_id = s.branch_id and is_active
   order by is_default desc, sort, name limit 1;
  if v_default is null then return; end if;
  -- coursing: later courses wait until fired
  select min(i.course) into v_first from sale_lines l join items i on i.id = l.item_id where l.sale_id = s.id and i.course is not null;
  for r in
    select coalesce(ks.id, v_default) as station_id,
           jsonb_agg(jsonb_build_object('name', l.name, 'name_ar', i.name_ar, 'qty', l.qty, 'note', l.note, 'course', i.course) order by i.course nulls first, l.name) as items
      from sale_lines l
      left join items i on i.id = l.item_id
      left join categories c on c.id = i.category_id
      left join kitchen_stations ks on ks.id = c.station_id and ks.is_active and ks.branch_id = s.branch_id
     where l.sale_id = s.id
     group by 1
  loop
    insert into kitchen_tickets(tenant_id, branch_id, station_id, sale_id, sale_client_id, order_ref, order_type, table_no, customer_name, note)
    values (s.tenant_id, s.branch_id, r.station_id, s.id, s.client_id, s.number,
            coalesce(nullif(k->>'order_type',''),'takeaway'), nullif(k->>'table_no',''),
            coalesce(nullif(k->>'customer_name',''), (select name from customers where id = s.customer_id)),
            nullif(k->>'note',''))
    returning id into v_ticket;
    insert into kitchen_ticket_items(tenant_id, ticket_id, name, name_ar, qty, note, course, held)
    select s.tenant_id, v_ticket, x->>'name', x->>'name_ar', (x->>'qty')::numeric, x->>'note', nullif(x->>'course','')::smallint,
           coalesce(nullif(x->>'course','')::smallint > v_first, false)
      from jsonb_array_elements(r.items) x;
  end loop;
end $function$;


-- ===================================================== 20261118000029_kitchen_skip_fee.sql
-- Z Trust · the delivery fee line never goes to the kitchen screen
CREATE OR REPLACE FUNCTION public._kitchen_from_sale(p_sale uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s sales%rowtype; k jsonb := p->'kitchen'; r record; v_ticket uuid; v_default uuid; v_first smallint;
begin
  if k is null or jsonb_typeof(k) <> 'object' then return; end if;
  if coalesce((k->>'hub')::boolean, false) then return; end if;
  select * into s from sales where id = p_sale;
  if not has_feature(s.tenant_id, 'kitchen') then return; end if;   -- kitchen switched off: no tickets
  select id into v_default from kitchen_stations where branch_id = s.branch_id and is_active
   order by is_default desc, sort, name limit 1;
  if v_default is null then return; end if;
  -- coursing: later courses wait until fired
  select min(i.course) into v_first from sale_lines l join items i on i.id = l.item_id where l.sale_id = s.id and i.course is not null;
  for r in
    select coalesce(ks.id, v_default) as station_id,
           jsonb_agg(jsonb_build_object('name', l.name, 'name_ar', i.name_ar, 'qty', l.qty, 'note', l.note, 'course', i.course) order by i.course nulls first, l.name) as items
      from sale_lines l
      left join items i on i.id = l.item_id
      left join categories c on c.id = i.category_id
      left join kitchen_stations ks on ks.id = c.station_id and ks.is_active and ks.branch_id = s.branch_id
     where l.sale_id = s.id
       and not (l.item_id is null and l.name like 'Delivery fee%')   -- the delivery fee is not for the kitchen
     group by 1
  loop
    insert into kitchen_tickets(tenant_id, branch_id, station_id, sale_id, sale_client_id, order_ref, order_type, table_no, customer_name, note)
    values (s.tenant_id, s.branch_id, r.station_id, s.id, s.client_id, s.number,
            coalesce(nullif(k->>'order_type',''),'takeaway'), nullif(k->>'table_no',''),
            coalesce(nullif(k->>'customer_name',''), (select name from customers where id = s.customer_id)),
            nullif(k->>'note',''))
    returning id into v_ticket;
    insert into kitchen_ticket_items(tenant_id, ticket_id, name, name_ar, qty, note, course, held)
    select s.tenant_id, v_ticket, x->>'name', x->>'name_ar', (x->>'qty')::numeric, x->>'note', nullif(x->>'course','')::smallint,
           coalesce(nullif(x->>'course','')::smallint > v_first, false)
      from jsonb_array_elements(r.items) x;
  end loop;
end $function$;

notify pgrst, 'reload schema';
