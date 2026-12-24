-- Z Trust: deploy part 51 = migration 20261118000051_sale_and_cash_rules.sql
-- Cash only moves inside the person's own open shift; credit, exchanges, refunds and payment links cannot create money;
-- the drawer and the ledger stay together; sales made without internet keep their time and price.
-- Run it once, in one go, on a database that has every part up to part 50. If it stops, nothing was changed.
begin;
-- Z Trust · rules every sale and every coin must follow. Each one closes a way to lose money that was tried and worked:
--  1. cash moves only inside the caller's own open shift: sales, refunds, collections, deposits, driver cash, exchanges
--  2. cash paid out of the drawer for an expense or a supplier lowers what the drawer should hold; the safe is a source too
--  3. store credit must exist before it pays an invoice; an exchange credit exists only inside an exchange, and once
--  4. refunds of one invoice are added up against the approval limit, so ten small ones cannot pass for one large one
--  5. goods handed over on an unpaid payment link count against the customer's credit limit, and a link never asks for
--     more than is still owed on its invoice
--  6. a line that is not in the catalogue needs a permission, and a catalogue line keeps the catalogue name
--  7. only its creator (or the owner) edits a draft purchase order, so nobody approves what they wrote themselves
--  8. a sale made without internet keeps its time, and the old price is accepted when the device could not know the new one
--  9. "today" is the shop's day, not the day in Greenwich
--
-- Large functions are patched in place. A text that is not found stops the migration, so nothing is skipped silently.
--  complete_sale p gains: offline (the sale waited on the device), catalog_at (when the device last loaded prices)

create function pg_temp.patch(p_fn regprocedure, variadic p_pairs text[]) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn); i int := 1;
begin
  while i < array_length(p_pairs, 1) loop
    if position(p_pairs[i] in d) = 0 then raise exception 'patch of %: text not found: %', p_fn, left(p_pairs[i], 120); end if;
    d := replace(d, p_pairs[i], p_pairs[i + 1]);
    i := i + 2;
  end loop;
  execute d;
end $$;

-- ================================================================ tables
alter table public.sales add column synced_at timestamptz;
comment on column public.sales.synced_at is 'when a sale made offline reached the server; created_at is when it was made';

create table public.item_price_history (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  item_id     uuid not null references public.items(id) on delete cascade,
  price       bigint not null,                    -- the price that was replaced
  replaced_at timestamptz not null default now(),
  replaced_by uuid
);
create index on public.item_price_history(item_id, replaced_at desc);
alter table public.item_price_history enable row level security;
create policy iph_read on public.item_price_history for select to authenticated using (public.has_perm(tenant_id, 'catalog.manage'));
revoke insert, update, delete, truncate on public.item_price_history from anon, authenticated;

create function public.keep_old_price() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into item_price_history(tenant_id, item_id, price, replaced_by) values (old.tenant_id, old.id, old.price, auth.uid());
  return null;
end $$;
create trigger items_price_history after update of price on public.items
  for each row when (old.price is distinct from new.price) execute function public.keep_old_price();

alter table public.cash_moves drop constraint cash_moves_counter_check,
  add constraint cash_moves_counter_check check (counter in ('safe','bank','expense','owner','exchange','supplier')),
  add column source_id uuid;
comment on column public.cash_moves.source_id is 'the expense or supplier payment this drawer movement belongs to (its journal entry is posted there)';
create index on public.cash_moves(source_id) where source_id is not null;
alter table public.expenses drop constraint expenses_paid_from_check,
  add constraint expenses_paid_from_check check (paid_from in ('cash','cash_safe','petty_cash','bank','ap'));
alter table public.supplier_payments drop constraint supplier_payments_paid_from_check,
  add constraint supplier_payments_paid_from_check check (paid_from in ('cash','cash_safe','bank'));

-- ================================================================ the permission for items outside the catalogue
insert into public.permission_catalog(key, module, name_en, name_ar, limit_kind, sort)
values ('sale.open_item', 'sales', 'Sell an item that is not in the catalogue', 'بيع صنف غير موجود في المنتجات', null, 18);
update public.role_templates set perms = perms || '{"sale.open_item":null}' where key in ('manager','supervisor');
insert into public.role_permissions(tenant_id, role, permission)
select r.tenant_id, r.key, 'sale.open_item' from public.roles r where r.key in ('manager','supervisor') on conflict do nothing;

-- ================================================================ shifts and the drawer
-- the caller's own open shift in this branch, or null
create function public._my_shift(p_shift uuid, p_branch uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select id from shifts where id = p_shift and branch_id = p_branch and opened_by = auth.uid() and closed_at is null;
$$;
create function public._need_shift(p_shift uuid, p_branch uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid := _my_shift(p_shift, p_branch);
begin
  if v is null then raise exception 'SHIFT_REQUIRED' using errcode = 'ZT428'; end if;
  return v;
end $$;

-- Cash paid out of the drawer by another document (its own journal entry already credits cash).
create function public._drawer_out(p_tenant uuid, p_branch uuid, p_amount bigint, p_date date, p_counter text, p_account uuid, p_reason text, p_source uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_shift uuid;
begin
  select id into v_shift from shifts where branch_id = p_branch and opened_by = auth.uid() and closed_at is null for update;
  if v_shift is null then raise exception 'to pay from the drawer, open your shift first; or pay from the safe' using errcode = 'ZT428'; end if;
  if p_date <> _today(p_tenant, p_branch) then raise exception 'the drawer pays today; for another date choose the safe or the bank' using errcode = 'ZT422'; end if;
  if p_amount > _expected_cash(v_shift) then raise exception 'there is not that much cash in the drawer' using errcode = 'ZT422'; end if;
  insert into cash_moves(tenant_id, branch_id, shift_id, kind, amount, counter, account_id, reason, source_id, created_by)
  values (p_tenant, p_branch, v_shift, 'out', p_amount, p_counter, p_account, p_reason, p_source, auth.uid());
end $$;

select pg_temp.patch('public.record_expense(jsonb)',
  $q$v_id uuid := gen_random_uuid(); v_entry bigint;$q$,
  $q$v_id uuid := gen_random_uuid(); v_entry bigint; v_date date := coalesce(nullif(p->>'entry_date','')::date, _today((p->>'tenant_id')::uuid, (p->>'branch_id')::uuid));$q$,
  $q$('cash','petty_cash','bank','ap')$q$, $q$('cash','cash_safe','petty_cash','bank','ap')$q$,
  $q$  v_entry := _post_ex($q$,
  $q$  if v_from = 'cash' then perform _drawer_out(v_tenant, v_branch, v_amt + v_vat, v_date, 'expense', a.id, trim(p->>'description'), v_id); end if;
  v_entry := _post_ex($q$,
  $q$coalesce(nullif(p->>'entry_date','')::date, current_date)$q$, 'v_date');

select pg_temp.patch('public.pay_supplier(jsonb)',
  $q$v_entry bigint; v_owed bigint;$q$,
  $q$v_entry bigint; v_owed bigint; v_date date := coalesce(nullif(p->>'entry_date','')::date, _today((p->>'tenant_id')::uuid, (p->>'branch_id')::uuid));$q$,
  $q$if p->>'paid_from' not in ('cash','bank') then raise exception 'pay from cash or bank'$q$,
  $q$if coalesce(p->>'paid_from','') not in ('cash','cash_safe','bank') then raise exception 'pay from the drawer, the safe or the bank'$q$,
  $q$  v_entry := _post_ex($q$,
  $q$  if p->>'paid_from' = 'cash' then
    perform _drawer_out(v_tenant, v_branch, v_amt, v_date, 'supplier', null, (select name from suppliers where id = v_sup), v_id); end if;
  v_entry := _post_ex($q$,
  $q$coalesce(nullif(p->>'entry_date','')::date, current_date)$q$, 'v_date');

-- a voided drawer expense puts the cash back: into the same shift while it is open, else into the caller's
select pg_temp.patch('public.void_expense(uuid,text)',
  $q$declare x expenses%rowtype; v_new bigint;$q$, $q$declare x expenses%rowtype; v_new bigint; m cash_moves%rowtype; v_shift uuid;$q$,
  $q$  v_new := _post_ex($q$,
  $q$  select * into m from cash_moves where source_id = x.id and kind = 'out';
  if found then
    select id into v_shift from shifts where branch_id = x.branch_id and closed_at is null and (id = m.shift_id or opened_by = auth.uid())
     order by (id = m.shift_id) desc limit 1 for update;
    if v_shift is null then raise exception 'SHIFT_REQUIRED' using errcode = 'ZT428'; end if;
    insert into cash_moves(tenant_id, branch_id, shift_id, kind, amount, counter, account_id, reason, source_id, created_by)
    values (x.tenant_id, x.branch_id, v_shift, 'in', x.total, 'expense', x.account_id, 'Void: ' || trim(p_reason), x.id, auth.uid());
  end if;
  v_new := _post_ex($q$);

select pg_temp.patch('public.take_deposit(uuid,public.tender_type,bigint,text,uuid)',
  $q$if p_shift is not null and not exists (select 1 from shifts where id = p_shift and closed_at is null) then p_shift := null; end if;$q$,
  $q$p_shift := case when p_tender = 'cash' then _need_shift(p_shift, w.branch_id) else _my_shift(p_shift, w.branch_id) end;$q$);
select pg_temp.patch('public.refund_deposit(uuid,public.tender_type,text,uuid,text)',
  $q$if p_shift is not null and not exists (select 1 from shifts where id = p_shift and closed_at is null) then p_shift := null; end if;$q$,
  $q$if p_tender not in ('cash','card','bank_transfer','other') then raise exception 'return deposits in cash, card or transfer' using errcode = 'ZT422'; end if;
  p_shift := case when p_tender = 'cash' then _need_shift(p_shift, w.branch_id) else _my_shift(p_shift, w.branch_id) end;$q$);
select pg_temp.patch('public.settle_driver_cash(uuid,uuid,uuid)',
  $q$if p_shift is not null and not exists (select 1 from shifts where id = p_shift and closed_at is null) then p_shift := null; end if;$q$,
  $q$p_shift := _need_shift(p_shift, p_branch);$q$);

-- ================================================================ sales
select pg_temp.patch('public.complete_sale(jsonb)',
  -- a sale made without internet keeps the time it was made, within the last 7 days; the server time is in synced_at
  $q$  v_at timestamptz := coalesce(nullif(p->>'device_created_at','')::timestamptz, now());$q$,
  $q$  v_offline boolean := coalesce((p->>'offline')::boolean, false);
  v_at timestamptz := now(); v_catalog_at timestamptz; v_local date; v_day date; v_late boolean := false; v_open boolean := false; v_old jsonb := '[]';$q$,
  $q$  if v_shift is not null and not exists (select 1 from shifts where id = v_shift and branch_id = v_branch and closed_at is null) then v_shift := null; end if;$q$,
  $q$  if v_offline then
    v_at := least(now(), greatest(coalesce(nullif(p->>'device_created_at','')::timestamptz, now()), now() - interval '7 days'));
    v_catalog_at := least(v_at, greatest(coalesce(nullif(p->>'catalog_at','')::timestamptz, v_at), now() - interval '7 days'));
  end if;
  v_local := (v_at at time zone _shop_tz(t.id, v_branch))::date;
  -- books of that day already closed: post today instead of refusing a sale that has happened
  v_day := case when exists (select 1 from fiscal_periods fp where fp.tenant_id = t.id and v_local between fp.period_start and fp.period_end)
                then _today(t.id, v_branch) else v_local end;

  -- the caller's open shift; a synced sale may also land in the shift of the cashier who made it when a manager sends it
  v_shift := _my_shift(nullif(p->>'shift_id','')::uuid, v_branch);
  if v_shift is null and v_offline and has_perm(t.id, 'shift.view_expected') then
    select id into v_shift from shifts where id = nullif(p->>'shift_id','')::uuid and branch_id = v_branch and closed_at is null;
  end if;
  if v_shift is null and jsonb_path_exists(p, '$.payments[*] ? (@.tender == "cash")') then
    -- the shift was closed before this sale could sync: keep the sale, outside any shift, and put it on the exceptions report
    v_late := v_offline and exists (select 1 from shifts where id = nullif(p->>'shift_id','')::uuid and branch_id = v_branch
                                       and (opened_by = auth.uid() or has_perm(t.id, 'shift.view_expected')));
    if not v_late then raise exception 'SHIFT_REQUIRED' using errcode = 'ZT428'; end if;
  end if;$q$,
  $q$v_at::date$q$, 'v_local',
  $q$then current_date + make_interval$q$, $q$then v_local + make_interval$q$,
  -- not in the catalogue: allowed for the zone's delivery fee, otherwise a permission
  $q$    v_qty := (l->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'quantity must be positive'; end if;$q$,
  $q$    v_qty := (l->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'quantity must be positive'; end if;
    if it.id is null and not (v_qty = 1 and exists (select 1 from delivery_zones z where z.tenant_id = t.id and z.id::text = p->'delivery'->>'zone_id'
                                                       and z.fee = (l->>'unit_price')::bigint)) then v_open := true; end if;$q$,
  -- the price changed after this device last loaded the catalogue: the old price is neither a discount nor an override
  $q$    -- a typed price on a catalogue item is a price change$q$,
  $q$    if v_offline and v_price <> v_list_price and exists (select 1 from item_price_history h
         where h.item_id = it.id and h.price = v_price - v_mod_add and h.replaced_at >= v_catalog_at) then
      v_old := v_old || jsonb_build_object('item', it.name, 'sold_at', v_price, 'price_now', v_list_price);
      v_list_price := v_price;
    end if;
    -- a typed price on a catalogue item is a price change$q$,
  $q$coalesce(nullif(l->>'name',''), it.name, 'Item')$q$, $q$coalesce(it.name, nullif(l->>'name',''), 'Item')$q$,
  $q$  -- ---- server-side tenders: package sessions$q$,
  $q$  if v_open then
    v_appr := coalesce(_require(t.id, 'sale.open_item', null, p->>'approver_pin'), v_appr);
  end if;

  -- ---- server-side tenders: package sessions$q$,
  -- the credit of a return exists only while exchange_sale is running, up to the value returned
  $q$    v_paysum := v_paysum + v_amt;$q$,
  $q$    if v_tender = 'exchange' and v_amt > coalesce(nullif(current_setting('zt.exchange', true), '')::bigint, 0) then
      raise exception 'an exchange credit needs the returned items' using errcode = 'ZT422'; end if;
    v_paysum := v_paysum + v_amt;$q$,
  $q$if v_tender = 'on_account' then v_credit_use$q$, $q$if v_tender in ('on_account','payment_link') then v_credit_use$q$,
  $q$  if v_credit_use > 0 and customer_balance$q$,
  $q$  if v_credit_use > 0 or v_sc_use > 0 then perform 1 from customers where id = v_customer for update; end if;   -- two tills cannot spend the same credit
  if v_credit_use > 0 and customer_balance$q$,
  $q$approved_by, created_by, device_created_at, reason, channel_id, external_ref)$q$,
  $q$approved_by, created_by, device_created_at, reason, created_at, synced_at, channel_id, external_ref)$q$,
  $q$nullif(p->>'device_created_at','')::timestamptz, nullif(p->>'note',''),$q$,
  $q$nullif(p->>'device_created_at','')::timestamptz, nullif(p->>'note',''), v_at, case when v_offline then now() end,$q$,
  $q$reference, method, status, shift_id, created_by)$q$, $q$reference, method, status, shift_id, created_by, created_at)$q$,
  $q$else 'captured' end, v_shift, auth.uid())$q$, $q$else 'captured' end, v_shift, auth.uid(), v_at)$q$,
  $q$perform _post(t.id, v_branch, 'sale', v_sale, v_number, v_je);$q$, $q$perform _post_ex(t.id, v_branch, 'sale', v_sale, v_number, v_je, v_day);$q$,
  $q$  -- ---- gift card redemptions$q$,
  $q$  if v_open then perform _audit(t.id, v_branch, 'sale.open_item', 'sale', v_sale, v_total, nullif(p->>'note',''), v_appr,
    (select jsonb_build_object('items', jsonb_agg(x->>'name')) from jsonb_array_elements(v_lines) x where nullif(x->>'item_id','') is null)); end if;
  if v_late then perform _audit(t.id, v_branch, 'sale.no_shift', 'sale', v_sale, v_total, null, null); end if;
  if jsonb_array_length(v_old) > 0 then
    perform _audit(t.id, v_branch, 'sale.old_price', 'sale', v_sale, v_total, null, null, jsonb_build_object('items', v_old));
  end if;

  -- ---- gift card redemptions$q$);

create function public._shop_tz(p_tenant uuid, p_branch uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(b.timezone, 'UTC') from branches b where b.id = p_branch),
                  (select c.timezone from tenants t join countries c on c.code = t.country_code where t.id = p_tenant), 'UTC');
$$;

-- ================================================================ refunds, exchanges, collections
select pg_temp.patch('public.refund_sale(jsonb)',
  $q$  if v_tender = 'payment_link' then raise exception 'refunds cannot go to a payment link'; end if;$q$,
  $q$  if v_tender not in ('cash','card','bank_transfer','store_credit','on_account','other','platform')
     and not (v_tender = 'exchange' and coalesce(current_setting('zt.exchange', true), '') <> '') then
    raise exception 'refund in cash, by card, by transfer or to the customer''s credit' using errcode = 'ZT422'; end if;$q$,
  $q$  if v_shift is not null and not exists (select 1 from shifts where id = v_shift and closed_at is null) then v_shift := null; end if;$q$,
  $q$  v_shift := case when v_tender = 'cash' then _need_shift(v_shift, o.branch_id) else _my_shift(v_shift, o.branch_id) end;$q$,
  $q$'sale.refund' end, v_total, p->>'approver_pin');$q$,
  $q$'sale.refund' end, o.refunded_total + v_total, p->>'approver_pin');   -- all refunds of this invoice together$q$);

create or replace function public.exchange_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_cn jsonb; v_sale jsonb; v_ret bigint; v_used bigint; s shifts%rowtype; v_tenant uuid; v_old_cn uuid; v_old_sale uuid;
begin
  select tenant_id into v_tenant from sales where id = (p->'refund'->>'sale_id')::uuid;
  if v_tenant is null or not is_member(v_tenant) then raise exception 'sale not found'; end if;
  -- the same request again returns what was done; a return is never paid out twice
  select id into v_old_cn from sales where tenant_id = v_tenant and client_id = (p->'refund'->>'client_id')::uuid;
  select id into v_old_sale from sales where tenant_id = v_tenant and client_id = (p->'sale'->>'client_id')::uuid;
  if v_old_cn is not null and v_old_sale is not null then
    return jsonb_build_object('credit_note', sale_json(v_old_cn), 'sale', sale_json(v_old_sale),
      'cash_back', coalesce((select sum(amount) from cash_moves where sale_id = v_old_sale and counter = 'exchange'), 0));
  end if;
  if v_old_cn is not null or v_old_sale is not null then raise exception 'this return was already used' using errcode = 'ZT422'; end if;

  perform set_config('zt.exchange', '0', true);
  v_cn := refund_sale((p->'refund') || jsonb_build_object('tender','exchange','cancel',false));
  v_ret := (v_cn->>'total')::bigint;
  v_used := coalesce((select sum((x->>'amount')::bigint) from jsonb_array_elements(p->'sale'->'payments') x where x->>'tender' = 'exchange'), 0);
  perform set_config('zt.exchange', v_ret::text, true);
  v_sale := complete_sale(p->'sale');
  perform set_config('zt.exchange', '', true);
  if v_used <> least(v_ret, (v_sale->>'total')::bigint) then
    raise exception 'the exchange credit must be % (returned %, new sale %)', least(v_ret, (v_sale->>'total')::bigint), v_ret, v_sale->>'total' using errcode = 'ZT422'; end if;
  if v_ret > v_used then
    select * into s from shifts where id = _need_shift(nullif(p->'sale'->>'shift_id','')::uuid, (v_sale->>'branch_id')::uuid) for update;
    insert into cash_moves(tenant_id, branch_id, shift_id, kind, amount, counter, reason, sale_id, created_by)
    values (s.tenant_id, s.branch_id, s.id, 'out', v_ret - v_used, 'exchange', 'Exchange ' || (v_cn->>'number') || ' → ' || (v_sale->>'number'), (v_sale->>'id')::uuid, auth.uid());
    perform _post(s.tenant_id, s.branch_id, 'exchange_payout', (v_sale->>'id')::uuid, 'Exchange difference ' || (v_sale->>'number'), jsonb_build_array(
      jsonb_build_object('key','exchange_clearing','debit', v_ret - v_used), jsonb_build_object('key','cash','credit', v_ret - v_used)));
  end if;
  return jsonb_build_object('credit_note', v_cn, 'sale', v_sale, 'cash_back', greatest(v_ret - v_used, 0));
end $$;

select pg_temp.patch('public.receive_payment(uuid,public.tender_type,bigint,text,uuid)',
  $q$  if p_tender in ('on_account','payment_link') then raise exception 'choose a real tender'; end if;$q$,
  $q$  if p_tender not in ('cash','card','bank_transfer','store_credit','other') then raise exception 'choose a real tender' using errcode = 'ZT422'; end if;$q$,
  $q$then raise exception 'amount exceeds the balance due'; end if;$q$,
  $q$then raise exception 'amount exceeds the balance due'; end if;
  p_shift := case when p_tender = 'cash' then _need_shift(p_shift, o.branch_id) else _my_shift(p_shift, o.branch_id) end;
  if p_tender = 'store_credit' then
    if o.customer_id is null then raise exception 'this sale has no customer' using errcode = 'ZT422'; end if;
    perform 1 from customers where id = o.customer_id for update;   -- two tills cannot spend the same credit
    if p_amount > customer_store_credit(o.customer_id) then raise exception 'not enough store credit' using errcode = 'ZT422'; end if;
  end if;$q$,
  $q$jsonb_build_object('key', _tender_account(p_tender), 'debit', p_amount),$q$,
  $q$jsonb_build_object('key', _tender_account(p_tender), 'debit', p_amount, 'customer_id', case when p_tender = 'store_credit' then o.customer_id end),$q$);

-- ================================================================ payment links
-- Cancelling, refunding or collecting another way lowers what is owed: links that ask for more than that are withdrawn.
create function public.trim_payment_links() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_due bigint := case when new.status = 'cancelled' then 0 else new.total - new.paid_total - new.refunded_total end;
begin
  with k as (select id, payment_id, sum(amount) over (order by created_at, id) as running
               from payment_links where sale_id = new.id and status = 'pending'),
       gone as (update payment_links l set status = 'cancelled' from k where l.id = k.id and k.running > v_due returning l.payment_id)
  update payments p set status = 'expired' from gone where p.id = gone.payment_id;
  return null;
end $$;
create trigger sales_trim_links after update of paid_total, refunded_total, status on public.sales
  for each row when (new.doc_type = 'invoice') execute function public.trim_payment_links();
-- links left behind by invoices that were already cancelled, refunded or paid
update public.sales set status = status where id in (select sale_id from public.payment_links where status = 'pending');

-- Money that reaches a withdrawn link is not booked against the invoice; it is put on the exceptions report to be returned.
create or replace function public.mark_payment_link_paid(p_token text, p_gateway_ref text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k payment_links%rowtype; o sales%rowtype;
begin
  -- sale first, then link: the same order as refunds and collections, so they cannot deadlock
  select s.* into o from sales s join payment_links l on l.sale_id = s.id where l.token = p_token for update of s;
  if not found then raise exception 'unknown link'; end if;
  select * into k from payment_links where token = p_token for update;
  if k.status = 'paid' then return to_jsonb(k); end if;
  if k.status <> 'pending' then
    if not exists (select 1 from audit_log where action = 'payment_link.late' and entity_id = k.id and reason = p_gateway_ref) then
      perform _audit(k.tenant_id, o.branch_id, 'payment_link.late', 'payment_link', k.id, k.amount, p_gateway_ref, null, jsonb_build_object('invoice', o.number));
    end if;
    return to_jsonb(k) || '{"late": true}';
  end if;
  update payment_links set status = 'paid', paid_at = now(), gateway_ref = p_gateway_ref where id = k.id returning * into k;
  update payments set status = 'captured', reference = p_gateway_ref where id = k.payment_id;
  update sales set paid_total = paid_total + k.amount where id = o.id;
  perform _post(o.tenant_id, o.branch_id, 'payment_link', o.id, o.number, jsonb_build_array(
    jsonb_build_object('key','gateway_clearing','debit', k.amount),
    jsonb_build_object('key','ar','credit', k.amount, 'customer_id', o.customer_id)));
  return to_jsonb(k);
end $$;

-- ================================================================ purchase orders
select pg_temp.patch('public.save_po(jsonb)',
  $q$    if o.status <> 'draft' then raise exception 'only draft orders can be edited' using errcode = 'ZT422'; end if;$q$,
  $q$    if o.status <> 'draft' then raise exception 'only draft orders can be edited' using errcode = 'ZT422'; end if;
    if o.created_by is distinct from auth.uid() and my_role(v_tenant) <> 'owner' then
      raise exception 'only the person who prepared this order can edit it; cancel it and write a new one' using errcode = 'ZT422'; end if;$q$);

-- ================================================================ sales waiting on a device
-- Removing a waiting sale from a device leaves a trace: the cash may already be in the drawer.
create function public.discard_offline_sale(p_branch uuid, p_client_id uuid, p_amount bigint, p_reason text, p_meta jsonb default '{}') returns void
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (select tenant_id from branches where id = p_branch);
begin
  if v_tenant is null or not can_see_branch(v_tenant, p_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  perform _require(v_tenant, 'sale.cancel', p_amount, null);
  if exists (select 1 from sales where tenant_id = v_tenant and client_id = p_client_id) then return; end if;
  perform _audit(v_tenant, p_branch, 'sale.offline_discard', 'sale', p_client_id, p_amount, trim(p_reason), null, p_meta);
end $$;

-- ================================================================ a sale and its kitchen ticket arriving at the same moment
-- When the internet returns, the till sends the sale and the branch hub sends the ticket. Each looked for the other and, in the
-- same instant, neither saw it: the ticket stayed without its invoice. Both now take the same lock, so the second one sees the first.
create function public._sale_lock() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.client_id is not null then perform pg_advisory_xact_lock(hashtextextended(new.tenant_id::text || new.client_id::text, 0)); end if;
  return new;
end $$;
create trigger sale_lock before insert on public.sales for each row execute function public._sale_lock();
create function public._ticket_sale() returns trigger language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_no text;
begin
  if new.sale_id is null and new.sale_client_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.tenant_id::text || new.sale_client_id::text, 0));
    select id, number into v_id, v_no from sales where tenant_id = new.tenant_id and client_id = new.sale_client_id;
    if v_id is not null then
      new.sale_id := v_id;
      if new.order_ref like 'OFF-%' then new.order_ref := v_no; end if;
    end if;
  end if;
  return new;
end $$;
create trigger ticket_sale before insert on public.kitchen_tickets for each row execute function public._ticket_sale();
revoke execute on function public._sale_lock(), public._ticket_sale() from public, anon, authenticated;

-- ================================================================ "today" is the shop's day
select pg_temp.patch('public.booking_slots(text,uuid,uuid[],date,uuid)', 'current_date', '_today(v_tenant, p_branch)');
select pg_temp.patch('public.close_period(uuid,integer,integer)', 'current_date', '_today(p_tenant)');
select pg_temp.patch('public.customer_debit_note(jsonb)', 'current_date', '_today(v_tenant, v_branch)');
select pg_temp.patch('public.expire_packages(uuid)', 'current_date', '_today(p_tenant)');
select pg_temp.patch('public.give_advance(jsonb)', 'current_date', '_today(e.tenant_id, e.branch_id)');
select pg_temp.patch('public.petty_topup(jsonb)', 'current_date', '_today(v_tenant, v_branch)');
select pg_temp.patch('public.record_platform_settlement(jsonb)', 'current_date', '_today(c.tenant_id, c.branch_id)');
select pg_temp.patch('public.record_supplier_invoice(jsonb)', 'current_date', '_today(o.tenant_id, o.branch_id)');
select pg_temp.patch('public.reverse_entry(bigint,date,text)', 'current_date', '_today(e.tenant_id, e.branch_id)');
select pg_temp.patch('public.save_sales_doc(jsonb)', 'current_date', '_today(t.id, v_branch)');
do $$
declare f record;
begin
  for f in select oid::regprocedure as sig, prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname = 'use_membership' loop
    perform pg_temp.patch(f.sig, 'current_date', '_today(c.tenant_id)');
  end loop;
end $$;

revoke execute on function public.keep_old_price(), public._my_shift(uuid,uuid), public._need_shift(uuid,uuid), public._shop_tz(uuid,uuid), public.trim_payment_links(),
  public._drawer_out(uuid,uuid,bigint,date,text,uuid,text,uuid), public.discard_offline_sale(uuid,uuid,bigint,text,jsonb) from public, anon, authenticated;
grant execute on function public.discard_offline_sale(uuid,uuid,bigint,text,jsonb) to authenticated;
commit;
