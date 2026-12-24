-- Z Trust · fraud hardening
--  1. PIN hashes are never readable through the API; wrong PINs are counted, audited and locked out.
--  2. Staff managers cannot raise themselves, touch the owner, or hand out sensitive roles.
--  3. Only customers.manage can give a customer a credit limit.
--  4. Collecting with store credit needs real store credit, and uses it up.
--  5. Refund and cancel limits count everything already refunded on the invoice.
--  6. Lines that are not in the catalogue need the sale.open_item permission; catalogue lines keep the catalogue name.
--  7. Only the creator (or the owner) edits a draft purchase order.

-- ================================================================ 1. PINs
-- Column privileges: SELECT * on memberships is refused, so a new column is private until it is granted here.
revoke all on public.memberships from anon, authenticated;
grant select (tenant_id, user_id, role, display_name, branch_ids, is_active, created_at) on public.memberships to authenticated;
grant update (role, display_name, branch_ids, is_active) on public.memberships to authenticated;
grant delete on public.memberships to authenticated;

create table public.pin_failures (
  id         bigint generated always as identity primary key,
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  user_id    uuid not null,
  created_at timestamptz not null default now()
);
create index on public.pin_failures(tenant_id, user_id, created_at desc);
alter table public.pin_failures enable row level security;
revoke all on public.pin_failures from anon, authenticated;

-- An exception would roll the failure record back, so functions that take a PIN answer with an error body and
-- HTTP 403 instead (PostgREST commits these). supabase-js reports it as a normal error with this code and message.
create or replace function public._pin_error(p_code text, p_message text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('response.status', '403', true);
  return jsonb_build_object('code', p_code, 'message', p_message, 'details', null, 'hint', null);
end $$;

-- 5 wrong PINs in 15 minutes, or 15 in a day, lock PIN approvals for this user. The lock is taken before counting
-- so parallel guesses queue up instead of slipping under the limit.
create or replace function public._pin_locked(p_tenant uuid, p_pin text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_pin, '') = '' or p_tenant is null or auth.uid() is null then return false; end if;
  perform pg_advisory_xact_lock(hashtext('pin:' || p_tenant::text || auth.uid()::text));
  return (select count(*) filter (where created_at > now() - interval '15 minutes') >= 5 or count(*) >= 15
            from pin_failures where tenant_id = p_tenant and user_id = auth.uid() and created_at > now() - interval '1 day');
end $$;

create or replace function public._pin_denied(p_tenant uuid, p_branch uuid, p_message text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  insert into pin_failures(tenant_id, user_id) values (p_tenant, auth.uid());
  perform _audit(p_tenant, p_branch, 'approval.denied', 'approval', null, null, split_part(p_message, ':', 2), null);
  return _pin_error('ZT403', p_message);
end $$;

-- ================================================================ 5. refunds: cumulative limit per invoice
create or replace function public._refund_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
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

  -- the limit covers everything refunded on this invoice so far, so it cannot be split into small refunds
  v_appr := _require(o.tenant_id, case when v_cancel then 'sale.cancel' else 'sale.refund' end, o.refunded_total + v_total, p->>'approver_pin');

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
end $$;

create or replace function public.refund_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid; v_branch uuid;
begin
  select tenant_id, branch_id into v_tenant, v_branch from sales where id = (p->>'sale_id')::uuid;
  if _pin_locked(v_tenant, p->>'approver_pin') then return _pin_error('ZT429', 'PIN_LOCKED'); end if;
  begin
    return _refund_sale(p);
  exception when sqlstate 'ZT403' then
    return _pin_denied(v_tenant, v_branch, sqlerrm);
  end;
end $$;

-- ================================================================ 6. sales: open items
insert into public.permission_catalog(key, module, name_en, name_ar, limit_kind, sort) values
  ('sale.open_item','sales','Sell an item that is not in the catalogue','بيع صنف غير موجود في المنتجات',null,18);
update public.role_templates set perms = perms || '{"sale.open_item":null}' where key in ('manager','supervisor');
insert into public.role_permissions(tenant_id, role, permission)
select r.tenant_id, r.key, 'sale.open_item' from public.roles r where r.is_system and r.key in ('manager','supervisor')
on conflict do nothing;

alter function public.complete_sale(jsonb) rename to _complete_sale;
create or replace function public.complete_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid; v_branch uuid := (p->>'branch_id')::uuid;
  v_open boolean := false; v_amount bigint; v_appr uuid; v_sale uuid; r jsonb;
begin
  if _pin_locked(v_tenant, p->>'approver_pin') then return _pin_error('ZT429', 'PIN_LOCKED'); end if;
  begin
    -- a replay of a sale that is already stored returns it unchanged, whatever its lines say
    if jsonb_typeof(p->'lines') = 'array'
       and not exists (select 1 from sales where tenant_id = v_tenant and client_id = (p->>'client_id')::uuid) then
      v_open := exists (select 1 from jsonb_array_elements(p->'lines') l where nullif(l->>'item_id','') is null);
      if v_open then v_appr := _require(v_tenant, 'sale.open_item', null, p->>'approver_pin'); end if;
      -- the invoice shows what the catalogue says was sold, not a name typed by the device
      p := jsonb_set(p, '{lines}', coalesce((select jsonb_agg(case when nullif(l->>'item_id','') is null then l else l - 'name' end order by n)
                                               from jsonb_array_elements(p->'lines') with ordinality x(l, n)), '[]'));
    end if;
    -- serialise sales of one customer so two tills cannot use the same credit
    if nullif(p->>'customer_id','') is not null then
      perform 1 from customers where id = (p->>'customer_id')::uuid and tenant_id = v_tenant for update;
    end if;
    r := _complete_sale(p);
    if v_open then
      v_sale := (r->>'id')::uuid;
      select sum(line_total) into v_amount from sale_lines where sale_id = v_sale and item_id is null;
      update sales set approved_by = coalesce(approved_by, v_appr) where id = v_sale;
      perform _audit(v_tenant, v_branch, 'sale.open_item', 'sale', v_sale, v_amount,
                     (select string_agg(name, ', ' order by name) from sale_lines where sale_id = v_sale and item_id is null), v_appr);
      r := sale_json(v_sale);
    end if;
    return r;
  exception when sqlstate 'ZT403' then
    return _pin_denied(v_tenant, v_branch, sqlerrm);
  end;
end $$;

-- ---------------------------------------------------------------- the other functions that take a PIN
alter function public.log_drawer_open(uuid, text, text) rename to _log_drawer_open;
create or replace function public.log_drawer_open(p_branch uuid, p_reason text, p_pin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := (select tenant_id from branches where id = p_branch);
begin
  if _pin_locked(v_tenant, p_pin) then return _pin_error('ZT429', 'PIN_LOCKED'); end if;
  begin
    perform _log_drawer_open(p_branch, p_reason, p_pin);
    return to_jsonb(true);
  exception when sqlstate 'ZT403' then
    return _pin_denied(v_tenant, p_branch, sqlerrm);
  end;
end $$;

alter function public.approve_po(uuid, text) rename to _approve_po;
create or replace function public.approve_po(p_po uuid, p_pin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid; v_branch uuid;
begin
  select tenant_id, branch_id into v_tenant, v_branch from purchase_orders where id = p_po;
  if _pin_locked(v_tenant, p_pin) then return _pin_error('ZT429', 'PIN_LOCKED'); end if;
  begin
    return _approve_po(p_po, p_pin);
  exception when sqlstate 'ZT403' then
    return _pin_denied(v_tenant, v_branch, sqlerrm);
  end;
end $$;

alter function public.post_journal_draft(uuid, text) rename to _post_journal_draft;
create or replace function public.post_journal_draft(p_id uuid, p_pin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid; v_branch uuid;
begin
  select tenant_id, branch_id into v_tenant, v_branch from journal_drafts where id = p_id;
  if _pin_locked(v_tenant, p_pin) then return _pin_error('ZT429', 'PIN_LOCKED'); end if;
  begin
    return to_jsonb(_post_journal_draft(p_id, p_pin));
  exception when sqlstate 'ZT403' then
    return _pin_denied(v_tenant, v_branch, sqlerrm);
  end;
end $$;

-- ================================================================ 2. staff
-- Sensitive permissions move money, open the books or manage people: only the owner hands out roles that hold one.
-- When you add a permission like these to the catalogue, mark it sensitive.
alter table public.permission_catalog add column sensitive boolean not null default false;
update public.permission_catalog set sensitive = true where key in
  ('staff.manage','settings.manage','finance.view','finance.post','finance.close','finance.manage','payables.pay',
   'purchase.approve','sale.over_credit');

create or replace function public.assignable_roles(p_tenant uuid) returns setof text
language sql stable security definer set search_path = public as $$
  select r.key from roles r
   where r.tenant_id = p_tenant and r.key <> 'owner' and has_perm(p_tenant, 'staff.manage')
     and (my_role(p_tenant) = 'owner' or not exists (
           select 1 from role_permissions rp join permission_catalog pc on pc.key = rp.permission
            where rp.tenant_id = p_tenant and rp.role = r.key and pc.sensitive))
   order by r.sort, r.key;
$$;

create or replace function public.can_manage_member(p_tenant uuid, p_user uuid, p_role text, p_branches uuid[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_role in (select assignable_roles(p_tenant)) and (my_role(p_tenant) = 'owner' or (
    p_user <> auth.uid()
    -- a manager of some branches manages only the people of those branches
    and exists (select 1 from memberships m where m.tenant_id = p_tenant and m.user_id = auth.uid()
                 and (m.branch_ids is null or (p_branches is not null and p_branches <@ m.branch_ids))))), false);
$$;

drop policy memberships_write on public.memberships;
create policy memberships_update on public.memberships for update to authenticated
  using (public.can_manage_member(tenant_id, user_id, role, branch_ids))
  with check (public.can_manage_member(tenant_id, user_id, role, branch_ids));
create policy memberships_delete on public.memberships for delete to authenticated
  using (public.can_manage_member(tenant_id, user_id, role, branch_ids));

-- the only way to add someone; called by the invite-staff function with the inviter's own sign-in
create or replace function public.add_member(p_tenant uuid, p_user uuid, p_role text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare m memberships%rowtype; v_branches uuid[];
begin
  select branch_ids into v_branches from memberships where tenant_id = p_tenant and user_id = auth.uid();
  select * into m from memberships where tenant_id = p_tenant and user_id = p_user for update;
  if found and m.is_active then raise exception 'this person is already on the team' using errcode = 'ZT422'; end if;
  if not can_manage_member(p_tenant, p_user, p_role, v_branches)
     or (m.user_id is not null and not can_manage_member(p_tenant, p_user, m.role, m.branch_ids)) then
    raise exception 'only the owner can give this role' using errcode = '42501'; end if;
  insert into memberships(tenant_id, user_id, role, display_name, branch_ids)
  values (p_tenant, p_user, p_role, coalesce(nullif(trim(p_name),''), 'Staff'), v_branches)
  on conflict (tenant_id, user_id) do update set role = excluded.role, display_name = excluded.display_name,
     branch_ids = excluded.branch_ids, is_active = true, pin_hash = null;
end $$;

-- last line of defence, also for the service role: a business always keeps an active owner
create or replace function public.guard_last_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.role = 'owner' and old.is_active
     and (tg_op = 'DELETE' or new.role <> 'owner' or not new.is_active)
     and exists (select 1 from tenants where id = old.tenant_id)   -- not while the whole business is being deleted
     and not exists (select 1 from memberships where tenant_id = old.tenant_id and user_id <> old.user_id and role = 'owner' and is_active) then
    raise exception 'a business must keep an active owner' using errcode = 'P0001';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger memberships_last_owner before update or delete on public.memberships
  for each row execute function public.guard_last_owner();

create or replace function public.audit_membership() returns trigger
language plpgsql security definer set search_path = public as $$
declare o memberships%rowtype; n memberships%rowtype; v_tenant uuid := case when tg_op = 'DELETE' then old.tenant_id else new.tenant_id end;
begin
  if tg_op <> 'INSERT' then o := old; end if;
  if tg_op <> 'DELETE' then n := new; end if;
  if tg_op = 'INSERT' and n.role = 'owner' then return null; end if;
  if (o.role, o.branch_ids, o.is_active) is not distinct from (n.role, n.branch_ids, n.is_active) then return null; end if;
  if not exists (select 1 from tenants where id = v_tenant) then return null; end if;
  perform _audit(v_tenant, null, case tg_op when 'INSERT' then 'staff.add' when 'DELETE' then 'staff.remove' else 'staff.change' end,
    'member', coalesce(n.user_id, o.user_id), null,
    coalesce(n.display_name, o.display_name) || ': ' || concat_ws(' → ', o.role, n.role), null,
    jsonb_build_object('role', jsonb_build_array(o.role, n.role), 'active', jsonb_build_array(o.is_active, n.is_active),
                       'branches', jsonb_build_array(to_jsonb(o.branch_ids), to_jsonb(n.branch_ids))));
  return null;
end $$;
create trigger memberships_audit after insert or update or delete on public.memberships
  for each row execute function public.audit_membership();

-- ================================================================ 3. customers: credit limits
drop policy customers_insert on public.customers;
create policy customers_insert on public.customers for insert to authenticated
  with check (public.is_member(tenant_id) and (credit_limit = 0 or public.has_perm(tenant_id, 'customers.manage')));

-- ================================================================ 4. store credit collections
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

-- ================================================================ 7. purchase order drafts
create or replace function public.save_po(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid; v_branch uuid := (p->>'branch_id')::uuid;
  v_id uuid := nullif(p->>'id','')::uuid; o purchase_orders%rowtype; l jsonb; v_total bigint := 0;
begin
  if not is_member(v_tenant) or not can_see_branch(v_tenant, v_branch) then raise exception 'not allowed' using errcode='42501'; end if;
  perform _require(v_tenant, 'purchase.create', null, null);
  if not exists (select 1 from suppliers where id = (p->>'supplier_id')::uuid and tenant_id = v_tenant and is_active) then
    raise exception 'choose a supplier'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]')) = 0 then raise exception 'add at least one item'; end if;
  for l in select * from jsonb_array_elements(p->'lines') loop
    if not exists (select 1 from items where id = (l->>'item_id')::uuid and tenant_id = v_tenant) then raise exception 'unknown item'; end if;
    if (l->>'qty')::numeric <= 0 or (l->>'unit_cost')::bigint < 0 then raise exception 'quantity and cost must be positive'; end if;
    v_total := v_total + round((l->>'qty')::numeric * (l->>'unit_cost')::bigint)::bigint;
  end loop;

  if v_id is null then
    insert into purchase_orders(tenant_id, branch_id, supplier_id, number, note, expected_at, created_by, total)
    values (v_tenant, v_branch, (p->>'supplier_id')::uuid, _next_number(v_tenant, v_branch, 'purchase_order'),
            nullif(p->>'note',''), nullif(p->>'expected_at','')::date, auth.uid(), v_total)
    returning id into v_id;
  else
    select * into o from purchase_orders where id = v_id and tenant_id = v_tenant for update;
    if not found then raise exception 'purchase order not found'; end if;
    if o.status <> 'draft' then raise exception 'only draft orders can be edited' using errcode = 'ZT422'; end if;
    -- whoever writes the order is its creator; otherwise an approver could rewrite a colleague's draft and approve it
    if o.created_by <> auth.uid() and my_role(v_tenant) <> 'owner' then
      raise exception 'only the person who created the order can edit it' using errcode = '42501'; end if;
    update purchase_orders set supplier_id = (p->>'supplier_id')::uuid, note = nullif(p->>'note',''),
           expected_at = nullif(p->>'expected_at','')::date, total = v_total where id = v_id;
    delete from purchase_order_lines where po_id = v_id;
  end if;
  insert into purchase_order_lines(tenant_id, po_id, item_id, qty, unit_cost)
  select v_tenant, v_id, (x->>'item_id')::uuid, (x->>'qty')::numeric, (x->>'unit_cost')::bigint
    from jsonb_array_elements(p->'lines') x;
  return v_id;
end $$;

-- ================================================================ privileges
-- New functions are executable by PUBLIC until revoked, and renamed ones keep their old grants.
revoke execute on function
  public._pin_error(text,text), public._pin_locked(uuid,text), public._pin_denied(uuid,uuid,text), public._refund_sale(jsonb),
  public._complete_sale(jsonb), public._log_drawer_open(uuid,text,text), public._approve_po(uuid,text), public._post_journal_draft(uuid,text),
  public.guard_last_owner(), public.audit_membership(),
  public.complete_sale(jsonb), public.log_drawer_open(uuid,text,text), public.approve_po(uuid,text), public.post_journal_draft(uuid,text),
  public.assignable_roles(uuid), public.can_manage_member(uuid,uuid,text,uuid[]), public.add_member(uuid,uuid,text,text)
  from public, anon, authenticated;
grant execute on function
  public.complete_sale(jsonb), public.log_drawer_open(uuid,text,text), public.approve_po(uuid,text), public.post_journal_draft(uuid,text),
  public.assignable_roles(uuid), public.can_manage_member(uuid,uuid,text,uuid[]), public.add_member(uuid,uuid,text,text)
  to authenticated;
