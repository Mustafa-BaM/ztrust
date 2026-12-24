-- Z Trust · sales made without internet, and four rules every sale must follow
--  a. plan and trial dates belong to the platform, not the owner; selling stops when the trial ends
--  b. goods handed over on an unpaid payment link count against the customer's credit limit
--  c. a payment link never outlives what is still owed on its invoice
--  d. cash only moves inside the cashier's own open shift
--
-- A sale the customer has already paid for must reach the books. The device now refuses, while offline, anything that
-- needs an approval or a balance only the server knows; what is left is accepted here even if prices changed meanwhile.
--  p gains: offline (true when the sale waited on the device), catalog_at (when the device last loaded prices)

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

create or replace function public.keep_old_price() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into item_price_history(tenant_id, item_id, price, replaced_by) values (old.tenant_id, old.id, old.price, auth.uid());
  return null;
end $$;
create trigger items_price_history after update of price on public.items
  for each row when (old.price is distinct from new.price) execute function public.keep_old_price();

-- ================================================================ a. plan and trial
revoke insert, update, delete on public.tenants from anon, authenticated;
grant update (name, name_ar, default_language, tax_number, brand_color, logo_url) on public.tenants to authenticated;

-- ================================================================ d. shifts
-- the caller's own open shift in this branch, or null
create or replace function public._my_shift(p_shift uuid, p_branch uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select id from shifts where id = p_shift and branch_id = p_branch and opened_by = auth.uid() and closed_at is null;
$$;

-- ================================================================ sales
create or replace function public._complete_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t tenants%rowtype;
  v_branch uuid := (p->>'branch_id')::uuid;
  v_shift uuid := nullif(p->>'shift_id','')::uuid;
  v_client uuid := (p->>'client_id')::uuid;
  v_customer uuid := nullif(p->>'customer_id','')::uuid;
  v_existing uuid; v_sale uuid; v_number text; v_appr uuid;
  l jsonb; it items%rowtype; pay jsonb;
  v_qty numeric; v_price bigint; v_disc bigint; v_rate numeric; v_gross bigint; v_tax bigint; v_net bigint; v_total_line bigint;
  v_list bigint := 0; v_discount_total bigint := 0;
  v_sub bigint := 0; v_taxsum bigint := 0; v_total bigint := 0; v_cogs bigint := 0;
  v_paysum bigint := 0; v_captured bigint := 0; v_credit_use bigint := 0; v_sc_use bigint := 0;
  v_offline boolean := coalesce((p->>'offline')::boolean, false);
  v_at timestamptz := now(); v_catalog_at timestamptz; v_ref bigint; v_late boolean := false; v_old jsonb := '[]'; v_day date;
  v_lines jsonb := '[]'; v_je jsonb := '[]'; v_pid uuid; v_tender tender_type; v_amt bigint;
begin
  select * into t from tenants where id = (p->>'tenant_id')::uuid;
  if not found or not is_member(t.id) then raise exception 'not a member of this business' using errcode = '42501'; end if;
  if not can_see_branch(t.id, v_branch) or not exists (select 1 from branches where id = v_branch and tenant_id = t.id) then
    raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(t.id, 'sale.create', null, null);

  -- idempotency: replays from the offline outbox return the original sale
  select id into v_existing from sales where tenant_id = t.id and client_id = v_client;
  if v_existing is not null then return sale_json(v_existing); end if;

  -- a sale made without internet keeps the time it was made, within the last 7 days; the server time is in synced_at
  if v_offline then
    v_at := least(now(), greatest(coalesce(nullif(p->>'device_created_at','')::timestamptz, now()), now() - interval '7 days'));
    v_catalog_at := least(v_at, greatest(coalesce(nullif(p->>'catalog_at','')::timestamptz, v_at), now() - interval '7 days'));
  end if;
  if t.plan = 'trial' and v_at > t.trial_ends_at then
    raise exception 'TRIAL_ENDED' using errcode = 'ZT402'; end if;
  select (v_at at time zone timezone)::date into v_day from branches where id = v_branch;
  -- books of that day already closed: post today instead of refusing a sale that has happened
  if v_offline and exists (select 1 from fiscal_periods fp where fp.tenant_id = t.id and v_day between fp.period_start and fp.period_end) then
    select (now() at time zone timezone)::date into v_day from branches where id = v_branch;
  end if;

  -- v_shift: the caller's open shift. A synced sale may also land in the shift of the cashier who made it when a manager sends it.
  v_shift := _my_shift(nullif(p->>'shift_id','')::uuid, v_branch);
  if v_shift is null and v_offline and has_perm(t.id, 'shift.view_expected') then
    select id into v_shift from shifts where id = nullif(p->>'shift_id','')::uuid and branch_id = v_branch and closed_at is null;
  end if;
  if v_shift is null and jsonb_path_exists(p, '$.payments[*] ? (@.tender == "cash")') then
    -- the shift was closed before this sale could sync: keep the sale, outside any shift, and put it on the exceptions report
    v_late := v_offline and exists (select 1 from shifts where id = nullif(p->>'shift_id','')::uuid and branch_id = v_branch
                                       and (opened_by = auth.uid() or has_perm(t.id, 'shift.view_expected')));
    if not v_late then raise exception 'SHIFT_REQUIRED' using errcode = 'ZT428'; end if;
  end if;
  if v_customer is not null and not exists (select 1 from customers where id = v_customer and tenant_id = t.id) then
    raise exception 'unknown customer'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]')) = 0 then raise exception 'empty sale'; end if;

  -- ---- price lines
  for l in select * from jsonb_array_elements(p->'lines') loop
    it := null;
    if nullif(l->>'item_id','') is not null then
      select * into it from items where id = (l->>'item_id')::uuid and tenant_id = t.id;
      if not found then raise exception 'unknown item %', l->>'item_id'; end if;
    end if;
    v_qty   := (l->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'quantity must be positive'; end if;
    v_price := coalesce((l->>'unit_price')::bigint, it.price, 0);
    v_disc  := coalesce((l->>'discount')::bigint, 0);
    if v_price < 0 or v_disc < 0 then raise exception 'negative price or discount'; end if;
    v_gross := round(v_qty * v_price)::bigint - v_disc;
    if v_gross < 0 then raise exception 'discount larger than line'; end if;
    v_rate  := coalesce(it.tax_rate, t.vat_rate);
    if t.prices_include_tax then
      v_tax := round(v_gross * v_rate / (100 + v_rate))::bigint; v_net := v_gross - v_tax; v_total_line := v_gross;
    else
      v_net := v_gross; v_tax := round(v_net * v_rate / 100)::bigint; v_total_line := v_net + v_tax;
    end if;
    v_ref := coalesce(it.price, v_price);
    -- the price went up after this device last loaded the catalogue: the old price is not a discount
    if v_offline and v_price < v_ref and exists (select 1 from item_price_history h
         where h.item_id = it.id and h.price = v_price and h.replaced_at >= v_catalog_at) then
      v_old := v_old || jsonb_build_object('item', it.name, 'sold_at', v_price, 'price_now', it.price);
      v_ref := v_price;
    end if;
    v_list := v_list + round(v_qty * v_ref)::bigint;
    v_discount_total := v_discount_total + v_disc + greatest(round(v_qty * (v_ref - v_price))::bigint, 0);
    v_sub := v_sub + v_net; v_taxsum := v_taxsum + v_tax; v_total := v_total + v_total_line;
    if it.id is not null and it.track_stock then v_cogs := v_cogs + round(v_qty * it.cost)::bigint; end if;
    v_lines := v_lines || jsonb_build_object('item_id', it.id, 'name', coalesce(nullif(l->>'name',''), it.name, 'Item'),
      'qty', v_qty, 'unit_price', v_price, 'discount', v_disc, 'tax_rate', v_rate, 'net', v_net, 'tax', v_tax,
      'total', v_total_line, 'unit_cost', coalesce(it.cost,0), 'track', coalesce(it.track_stock,false), 'note', nullif(l->>'note',''));
  end loop;

  -- ---- discount / price override approval
  if v_discount_total > 0 then
    v_appr := _require(t.id, 'sale.discount', round(v_discount_total * 100.0 / nullif(v_list,0), 2), p->>'approver_pin');
  end if;

  -- ---- tenders
  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    v_tender := (pay->>'tender')::tender_type; v_amt := (pay->>'amount')::bigint;
    if v_amt is null or v_amt <= 0 then raise exception 'payment amounts must be positive'; end if;
    v_paysum := v_paysum + v_amt;
    if v_tender in ('on_account','payment_link','store_credit') and v_customer is null then
      raise exception 'choose a customer for % payments', v_tender; end if;
    if v_tender in ('on_account','payment_link') then v_credit_use := v_credit_use + v_amt; end if;
    if v_tender = 'store_credit' then v_sc_use := v_sc_use + v_amt; end if;
  end loop;
  if v_paysum <> v_total then
    raise exception 'payments (%) must equal the total (%)', v_paysum, v_total using errcode = 'ZT422'; end if;
  if v_credit_use > 0 and customer_balance(v_customer) + v_credit_use > (select credit_limit from customers where id = v_customer) then
    v_appr := coalesce(_require(t.id, 'sale.over_credit', null, p->>'approver_pin'), v_appr);
  end if;
  if v_sc_use > customer_store_credit(v_customer) then raise exception 'not enough store credit'; end if;

  -- ---- write documents
  v_number := _next_number(t.id, v_branch, 'invoice');
  insert into sales(tenant_id, branch_id, shift_id, client_id, doc_type, number, customer_id, subtotal, discount_total,
                    tax_total, total, paid_total, approved_by, created_by, device_created_at, reason, created_at, synced_at)
  values (t.id, v_branch, v_shift, v_client, 'invoice', v_number, v_customer, v_sub, v_discount_total, v_taxsum, v_total, 0,
          v_appr, auth.uid(), nullif(p->>'device_created_at','')::timestamptz, nullif(p->>'note',''),
          v_at, case when v_offline then now() end)
  returning id into v_sale;

  for l in select * from jsonb_array_elements(v_lines) loop
    insert into sale_lines(tenant_id, sale_id, item_id, name, qty, unit_price, discount, tax_rate, net_amount, tax_amount, line_total, unit_cost, note)
    values (t.id, v_sale, nullif(l->>'item_id','')::uuid, l->>'name', (l->>'qty')::numeric, (l->>'unit_price')::bigint,
            (l->>'discount')::bigint, (l->>'tax_rate')::numeric, (l->>'net')::bigint, (l->>'tax')::bigint, (l->>'total')::bigint,
            (l->>'unit_cost')::bigint, nullif(l->>'note',''));
    if (l->>'track')::boolean then
      insert into stock_movements(tenant_id, branch_id, item_id, qty, reason, ref_id, unit_cost, created_by)
      values (t.id, v_branch, (l->>'item_id')::uuid, -(l->>'qty')::numeric, 'sale', v_sale, (l->>'unit_cost')::bigint, auth.uid());
    end if;
  end loop;

  for pay in select * from jsonb_array_elements(p->'payments') loop
    v_tender := (pay->>'tender')::tender_type; v_amt := (pay->>'amount')::bigint;
    insert into payments(tenant_id, sale_id, tender, amount, reference, status, shift_id, created_by, created_at)
    values (t.id, v_sale, v_tender, v_amt, nullif(pay->>'reference',''),
            case when v_tender in ('payment_link') then 'pending' else 'captured' end, v_shift, auth.uid(), v_at)
    returning id into v_pid;
    if v_tender = 'payment_link' then
      insert into payment_links(tenant_id, sale_id, payment_id, amount) values (t.id, v_sale, v_pid, v_amt);
    end if;
    if v_tender not in ('on_account','payment_link') then v_captured := v_captured + v_amt; end if;
    v_je := v_je || jsonb_build_object('key', _tender_account(v_tender), 'debit', v_amt,
              'customer_id', case when v_tender in ('on_account','payment_link','store_credit') then v_customer end);
  end loop;
  update sales set paid_total = v_captured where id = v_sale;

  v_je := v_je || jsonb_build_array(
    jsonb_build_object('key','sales','credit', v_sub),
    jsonb_build_object('key','vat_payable','credit', v_taxsum),
    jsonb_build_object('key','cogs','debit', v_cogs),
    jsonb_build_object('key','inventory','credit', v_cogs));
  perform _post_ex(t.id, v_branch, 'sale', v_sale, v_number, v_je, v_day);

  if v_discount_total > 0 then
    perform _audit(t.id, v_branch, 'sale.discount', 'sale', v_sale, v_discount_total, nullif(p->>'note',''), v_appr,
                   jsonb_build_object('percent', round(v_discount_total * 100.0 / nullif(v_list,0), 2)));
  end if;
  if v_late then perform _audit(t.id, v_branch, 'sale.no_shift', 'sale', v_sale, v_total, null, null); end if;
  if jsonb_array_length(v_old) > 0 then
    perform _audit(t.id, v_branch, 'sale.old_price', 'sale', v_sale, v_total, null, null, jsonb_build_object('items', v_old));
  end if;
  perform _kitchen_from_sale(v_sale, p);
  return sale_json(v_sale);
end $$;

-- ================================================================ d. shifts: refunds and collections in cash
create or replace function public.refund_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid; v_branch uuid;
begin
  select tenant_id, branch_id into v_tenant, v_branch from sales where id = (p->>'sale_id')::uuid;
  if _pin_locked(v_tenant, p->>'approver_pin') then return _pin_error('ZT429', 'PIN_LOCKED'); end if;
  if coalesce(nullif(p->>'tender',''),'cash') = 'cash' and _my_shift(nullif(p->>'shift_id','')::uuid, v_branch) is null
     and not exists (select 1 from sales where tenant_id = v_tenant and client_id = (p->>'client_id')::uuid) then
    raise exception 'SHIFT_REQUIRED' using errcode = 'ZT428'; end if;
  begin
    return _refund_sale(p);
  exception when sqlstate 'ZT403' then
    return _pin_denied(v_tenant, v_branch, sqlerrm);
  end;
end $$;

create or replace function public.receive_payment(p_sale uuid, p_tender public.tender_type, p_amount bigint, p_reference text default null,
                                                  p_shift uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o sales%rowtype;
begin
  select * into o from sales where id = p_sale for update;
  if not found or not can_see_branch(o.tenant_id, o.branch_id) then raise exception 'sale not found'; end if;
  perform _require(o.tenant_id, 'payments.receive', null, null);
  if p_tender in ('on_account','payment_link') then raise exception 'choose a real tender'; end if;
  if p_amount <= 0 or p_amount > o.total - o.paid_total - o.refunded_total then raise exception 'amount exceeds the balance due'; end if;
  p_shift := _my_shift(p_shift, o.branch_id);
  if p_tender = 'cash' and p_shift is null then raise exception 'SHIFT_REQUIRED' using errcode = 'ZT428'; end if;
  if p_tender = 'store_credit' then
    if o.customer_id is null then raise exception 'this sale has no customer'; end if;
    perform 1 from customers where id = o.customer_id for update;   -- two tills cannot spend the same credit
    if p_amount > customer_store_credit(o.customer_id) then raise exception 'not enough store credit' using errcode = 'ZT422'; end if;
  end if;
  insert into payments(tenant_id, sale_id, tender, amount, reference, status, shift_id, created_by)
  values (o.tenant_id, o.id, p_tender, p_amount, p_reference, 'captured', p_shift, auth.uid());
  update sales set paid_total = paid_total + p_amount where id = o.id;
  perform _post(o.tenant_id, o.branch_id, 'collection', o.id, o.number, jsonb_build_array(
    jsonb_build_object('key', _tender_account(p_tender), 'debit', p_amount,
                       'customer_id', case when p_tender = 'store_credit' then o.customer_id end),
    jsonb_build_object('key','ar','credit', p_amount, 'customer_id', o.customer_id)));
  return sale_json(o.id);
end $$;

-- ================================================================ c. payment links
-- Cancelling, refunding or collecting another way lowers what is owed: links that ask for more than that are withdrawn.
create or replace function public.trim_payment_links() returns trigger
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

-- ================================================================ waiting sales
-- Removing a waiting sale from a device leaves a trace: the cash may already be in the drawer.
create or replace function public.discard_offline_sale(p_branch uuid, p_client_id uuid, p_amount bigint, p_reason text, p_meta jsonb default '{}') returns void
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (select tenant_id from branches where id = p_branch);
begin
  if v_tenant is null or not can_see_branch(v_tenant, p_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  perform _require(v_tenant, 'sale.cancel', p_amount, null);
  if exists (select 1 from sales where tenant_id = v_tenant and client_id = p_client_id) then return; end if;
  perform _audit(v_tenant, p_branch, 'sale.offline_discard', 'sale', p_client_id, p_amount, trim(p_reason), null, p_meta);
end $$;

revoke execute on function public._complete_sale(jsonb), public.keep_old_price(), public._my_shift(uuid,uuid), public.trim_payment_links(),
  public.discard_offline_sale(uuid,uuid,bigint,text,jsonb) from public, anon, authenticated;
grant execute on function public.discard_offline_sale(uuid,uuid,bigint,text,jsonb) to authenticated;
