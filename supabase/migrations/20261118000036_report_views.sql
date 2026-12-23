-- Report views: more ways to read the same sales, plus stock, shifts, expenses and prepaid balances.
-- Views only; safe to apply more than once.
--  * every view runs with the caller's rights, so the row security of the tables below it applies
--  * days are the branch's calendar days, as in v_daily_sales
--  * gift card and package sales are money held for the customer: they stay out of sales and are shown
--    as "prepaid_sold", exactly as v_daily_sales does, so every sales view adds up to the daily report
--  * tax follows v_daily_sales too: all tax charged on the documents, package sales included
--  * cost and stock value are null unless the caller holds reports.costs

-- ================================================================ sales by hour, weekday and cashier
drop view if exists public.v_rep_sales;
create view public.v_rep_sales with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date                      as day,
       extract(hour from s.created_at at time zone b.timezone)::int      as hour,
       extract(isodow from s.created_at at time zone b.timezone)::int    as weekday,   -- 1 = Monday … 7 = Sunday
       s.created_by, coalesce(mb.display_name, '')                       as cashier,
       count(*) filter (where s.doc_type = 'invoice')                    as invoices,
       count(*) filter (where s.doc_type = 'credit_note')                as credit_notes,
       count(*) filter (where s.doc_type = 'invoice' and s.discount_total > 0) as discounted,
       coalesce(sum(s.total - v.amount) filter (where s.doc_type = 'invoice'), 0)::bigint     as gross_sales,
       coalesce(sum(s.total - v.amount) filter (where s.doc_type = 'credit_note'), 0)::bigint as refunds,
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * (s.total - v.amount)), 0)::bigint as net_sales,
       coalesce(sum(case when s.doc_type = 'invoice' then s.tax_total else -s.tax_total end), 0)::bigint    as tax,
       coalesce(sum(s.discount_total) filter (where s.doc_type = 'invoice'), 0)::bigint       as discounts,
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * v.amount), 0)::bigint as prepaid_sold
  from public.sales s
  join public.branches b on b.id = s.branch_id
  left join public.memberships mb on mb.tenant_id = s.tenant_id and mb.user_id = s.created_by
  cross join lateral (select public._voucher_total(s.id) as amount offset 0) v
 group by 1, 2, 3, 4, 5, 6, 7;

-- ================================================================ sales by category (line by line)
drop view if exists public.v_rep_category_sales;
create view public.v_rep_category_sales with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       i.category_id, c.name as category, c.name_ar as category_ar,
       coalesce(sum(x.sg * l.qty) filter (where not x.voucher), 0)                               as qty,
       coalesce(sum(l.line_total) filter (where s.doc_type = 'invoice' and not x.voucher), 0)::bigint     as gross_sales,
       coalesce(sum(l.line_total) filter (where s.doc_type = 'credit_note' and not x.voucher), 0)::bigint as refunds,
       coalesce(sum(x.sg * l.line_total) filter (where not x.voucher), 0)::bigint                as net_sales,
       coalesce(sum(x.sg * l.net_amount) filter (where not x.voucher), 0)::bigint                as net_ex_tax,
       coalesce(sum(x.sg * l.tax_amount), 0)::bigint                                             as tax,
       -- what the line was marked down by; a package session priced at its share of the package is not a discount
       coalesce(sum(case when l.customer_package_id is null then l.discount else 0 end + l.promo_discount)
                filter (where s.doc_type = 'invoice' and not x.voucher), 0)::bigint              as discounts,
       coalesce(sum(x.sg * l.line_total) filter (where x.voucher), 0)::bigint                    as prepaid_sold,
       case when public.has_perm(s.tenant_id, 'reports.costs')
            then coalesce(sum(x.sg * l.qty * l.unit_cost) filter (where not x.voucher), 0)::bigint end as cost
  from public.sale_lines l
  join public.sales s on s.id = l.sale_id
  join public.branches b on b.id = s.branch_id
  left join public.items i on i.id = l.item_id
  left join public.categories c on c.id = i.category_id
  cross join lateral (select case when s.doc_type = 'invoice' then 1 else -1 end as sg,
                             coalesce(i.item_type, 'standard') in ('gift_card', 'package') as voucher) x
 group by 1, 2, 3, 4, 5, 6;

-- ================================================================ sales by customer, with what is still unpaid on these documents
drop view if exists public.v_rep_customer_sales;
create view public.v_rep_customer_sales with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       s.customer_id, cu.name as customer, cu.phone,
       count(*) filter (where s.doc_type = 'invoice')     as invoices,
       count(*) filter (where s.doc_type = 'credit_note') as credit_notes,
       coalesce(sum(s.total - v.amount) filter (where s.doc_type = 'invoice'), 0)::bigint     as gross_sales,
       coalesce(sum(s.total - v.amount) filter (where s.doc_type = 'credit_note'), 0)::bigint as refunds,
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * (s.total - v.amount)), 0)::bigint as net_sales,
       coalesce(sum(case when s.doc_type = 'invoice' then s.tax_total else -s.tax_total end), 0)::bigint    as tax,
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * v.amount), 0)::bigint as prepaid_sold,
       -- invoices not yet paid in full, less refunds given back to the account (a cash refund is paid on the spot)
       coalesce(sum(case when s.doc_type = 'invoice' then 1 else -1 end * (s.total - s.paid_total)), 0)::bigint as unpaid
  from public.sales s
  join public.branches b on b.id = s.branch_id
  left join public.customers cu on cu.id = s.customer_id
  cross join lateral (select public._voucher_total(s.id) as amount offset 0) v
 group by 1, 2, 3, 4, 5, 6;

-- ================================================================ payment methods (tender and card network), by who took the payment
drop view if exists public.v_rep_payments;
create view public.v_rep_payments with (security_invoker = true) as
select p.tenant_id, coalesce(s.branch_id, w.branch_id, d.branch_id) as branch_id,
       (p.created_at at time zone b.timezone)::date as day,
       p.tender::text as tender, p.method, p.status, p.created_by, coalesce(mb.display_name, '') as cashier,
       count(*) filter (where p.amount > 0)                          as payments,
       coalesce(sum(p.amount) filter (where p.amount > 0), 0)::bigint  as received,
       count(*) filter (where p.amount < 0)                          as refund_count,
       coalesce(-sum(p.amount) filter (where p.amount < 0), 0)::bigint as refunded,
       sum(p.amount)::bigint                                         as amount
  from public.payments p
  left join public.sales s on s.id = p.sale_id
  left join public.work_orders w on w.id = p.work_order_id
  left join public.deliveries d on d.id = p.delivery_id
  join public.branches b on b.id = coalesce(s.branch_id, w.branch_id, d.branch_id)
  left join public.memberships mb on mb.tenant_id = p.tenant_id and mb.user_id = p.created_by
 group by 1, 2, 3, 4, 5, 6, 7, 8;

-- ================================================================ discounts and refunds by item
drop view if exists public.v_rep_item_discounts;
create view public.v_rep_item_discounts with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       l.item_id, coalesce(i.name, l.name) as name, i.name_ar, i.category_id,
       coalesce(sum(l.qty) filter (where s.doc_type = 'invoice'), 0)                 as qty_sold,
       coalesce(sum(l.line_total) filter (where s.doc_type = 'invoice'), 0)::bigint  as sales,
       coalesce(sum(case when l.customer_package_id is null then l.discount else 0 end)
                filter (where s.doc_type = 'invoice'), 0)::bigint                    as discount,
       coalesce(sum(l.promo_discount) filter (where s.doc_type = 'invoice'), 0)::bigint as promo_discount,
       coalesce(sum(l.qty) filter (where s.doc_type = 'credit_note'), 0)             as refund_qty,
       coalesce(sum(l.line_total) filter (where s.doc_type = 'credit_note'), 0)::bigint as refunds
  from public.sale_lines l
  join public.sales s on s.id = l.sale_id
  join public.branches b on b.id = s.branch_id
  left join public.items i on i.id = l.item_id
 where coalesce(i.item_type, 'standard') not in ('gift_card', 'package')
 group by 1, 2, 3, 4, 5, 6, 7;

-- ================================================================ stock movements summary
drop view if exists public.v_rep_stock_moves;
create view public.v_rep_stock_moves with (security_invoker = true) as
select m.tenant_id, m.branch_id,
       (m.created_at at time zone b.timezone)::date as day,
       m.item_id, i.name, i.name_ar, i.unit, i.category_id, m.reason,
       count(*)                                              as moves,
       coalesce(sum(m.qty) filter (where m.qty > 0), 0)      as qty_in,
       coalesce(-sum(m.qty) filter (where m.qty < 0), 0)     as qty_out,
       sum(m.qty)                                            as qty_net,
       case when public.has_perm(m.tenant_id, 'reports.costs') then round(sum(m.qty * m.unit_cost))::bigint end as value
  from public.stock_movements m
  join public.branches b on b.id = m.branch_id
  join public.items i on i.id = m.item_id
 group by 1, 2, 3, 4, 5, 6, 7, 8, 9;

-- ================================================================ slow-moving stock: on the shelf now, nothing sold for 30 days
drop view if exists public.v_rep_slow_stock;
create view public.v_rep_slow_stock with (security_invoker = true) as
select i.tenant_id, b.id as branch_id, i.id as item_id, i.name, i.name_ar, i.sku, i.unit, i.category_id,
       sum(m.qty) as on_hand,
       (max(m.created_at) filter (where m.reason = 'sale') at time zone b.timezone)::date as last_sold,
       (max(m.created_at) filter (where m.qty > 0 and m.reason in ('receipt', 'transfer_in', 'production')) at time zone b.timezone)::date as last_received,
       case when public.has_perm(i.tenant_id, 'reports.costs') then round(sum(m.qty) * i.cost)::bigint end as value
  from public.items i
  join public.branches b on b.tenant_id = i.tenant_id
  join public.stock_movements m on m.item_id = i.id and m.branch_id = b.id
 where i.track_stock and i.is_active and not i.is_template and i.item_type not in ('recipe', 'service', 'package')
 group by i.id, b.id
having sum(m.qty) > 0
   and coalesce(max(m.created_at) filter (where m.reason = 'sale'), '-infinity'::timestamptz) < now() - interval '30 days';

-- ================================================================ shift history (the figures of the Z report, one row per shift)
drop view if exists public.v_rep_shifts;
create view public.v_rep_shifts with (security_invoker = true) as
select sh.tenant_id, sh.branch_id, sh.id,
       (sh.opened_at at time zone b.timezone)::date as day,
       sh.opened_at, sh.closed_at, sh.opened_by,
       coalesce(o.display_name, '') as opened_name, coalesce(c.display_name, '') as closed_name,
       sh.opening_float, sh.expected_cash, sh.counted_cash, sh.variance,
       coalesce(x.invoices, 0) as invoices, coalesce(x.credit_notes, 0) as credit_notes,
       coalesce(x.sales, 0)::bigint as sales, coalesce(x.refunds, 0)::bigint as refunds,
       coalesce(pc.cash, 0)::bigint as cash_sales
  from public.shifts sh
  join public.branches b on b.id = sh.branch_id
  left join public.memberships o on o.tenant_id = sh.tenant_id and o.user_id = sh.opened_by
  left join public.memberships c on c.tenant_id = sh.tenant_id and c.user_id = sh.closed_by
  left join lateral (select count(*) filter (where s.doc_type = 'invoice') as invoices,
                            count(*) filter (where s.doc_type = 'credit_note') as credit_notes,
                            sum(s.total) filter (where s.doc_type = 'invoice') as sales,
                            sum(s.total) filter (where s.doc_type = 'credit_note') as refunds
                       from public.sales s where s.shift_id = sh.id) x on true
  left join lateral (select sum(p.amount) as cash from public.payments p
                      where p.shift_id = sh.id and p.tender = 'cash' and p.status = 'captured') pc on true;

-- ================================================================ appointments by staff
drop view if exists public.v_rep_appointments;
create view public.v_rep_appointments with (security_invoker = true) as
select a.tenant_id, a.branch_id,
       (a.starts_at at time zone b.timezone)::date as day,
       a.staff_id, coalesce(m.display_name, '') as staff,
       count(*)                                           as booked,
       count(*) filter (where a.status = 'completed')     as completed,
       count(*) filter (where a.status = 'cancelled')     as cancelled,
       count(*) filter (where a.status = 'no_show')       as no_show,
       count(*) filter (where a.status in ('booked', 'confirmed', 'arrived', 'in_service')) as waiting,
       coalesce(sum(extract(epoch from a.ends_at - a.starts_at) / 60) filter (where a.status not in ('cancelled', 'no_show')), 0)::int as minutes,
       coalesce(sum(s.total) filter (where a.status = 'completed'), 0)::bigint as billed
  from public.appointments a
  join public.branches b on b.id = a.branch_id
  left join public.memberships m on m.tenant_id = a.tenant_id and m.user_id = a.staff_id
  left join public.sales s on s.id = a.sale_id
 group by 1, 2, 3, 4, 5;

-- ================================================================ tax by rate
-- kind: 'sale' ordinary lines; 'prepaid' a package sold (its tax is due when it is sold);
--       'redeemed' a session taken from a package (no tax again). Gift cards carry no tax and are left out.
drop view if exists public.v_rep_tax;
create view public.v_rep_tax with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       l.tax_rate,
       case when i.item_type = 'package' then 'prepaid'
            when coalesce(l.customer_package_id, o.customer_package_id) is not null then 'redeemed'
            else 'sale' end as kind,
       sum(case when s.doc_type = 'invoice' then l.net_amount else -l.net_amount end)::bigint as taxable,
       sum(case when s.doc_type = 'invoice' then l.tax_amount else -l.tax_amount end)::bigint as tax,
       sum(case when s.doc_type = 'invoice' then l.line_total else -l.line_total end)::bigint as total
  from public.sale_lines l
  join public.sales s on s.id = l.sale_id
  join public.branches b on b.id = s.branch_id
  left join public.items i on i.id = l.item_id
  left join public.sale_lines o on o.id = l.original_line_id
 where coalesce(i.item_type, 'standard') <> 'gift_card'
 group by 1, 2, 3, 4, 5;

-- ================================================================ expenses by account, supplier and cost centre (voided ones left out)
drop view if exists public.v_rep_expenses;
create view public.v_rep_expenses with (security_invoker = true) as
select e.tenant_id, e.branch_id, e.entry_date as day,
       e.account_id, a.code as account_code, a.name_en as account_en, a.name_ar as account_ar,
       e.supplier_id, sp.name as supplier, sp.name_ar as supplier_ar,
       cc.id as cost_center_id, cc.code as cost_center_code, cc.name as cost_center, cc.name_ar as cost_center_ar,
       count(*) as count, sum(e.amount)::bigint as amount, sum(e.vat)::bigint as vat, sum(e.total)::bigint as total
  from public.expenses e
  left join public.accounts a on a.id = e.account_id
  left join public.suppliers sp on sp.id = e.supplier_id
  -- the cost centre is kept on the expense's own line in the journal
  left join lateral (select jl.cost_center_id from public.journal_lines jl
                      where jl.entry_id = e.entry_id and jl.account_id = e.account_id and jl.debit > 0
                      order by jl.id limit 1) j on true
  left join public.cost_centers cc on cc.id = j.cost_center_id
 where e.voided_at is null
 group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14;

-- ================================================================ gift cards and packages still owed to customers
-- only the last four characters of a gift card code leave the database here: the full code is as good as cash
drop view if exists public.v_rep_prepaid;
create view public.v_rep_prepaid with (security_invoker = true) as
select g.tenant_id, s.branch_id, 'gift_card'::text as kind, g.id,
       '…' || right(g.code, 4) as ref, g.customer_id, cu.name as customer,
       (g.created_at at time zone coalesce(b.timezone, (select b2.timezone from public.branches b2 where b2.tenant_id = g.tenant_id order by b2.code limit 1), 'UTC'))::date as issued,
       g.expires_on, g.initial as sold, g.initial - g.balance as used, g.balance,
       null::int as sessions_left
  from public.gift_cards g
  left join public.sales s on s.id = g.sale_id
  left join public.branches b on b.id = s.branch_id
  left join public.customers cu on cu.id = g.customer_id
 where g.status = 'active' and g.balance > 0
union all
select p.tenant_id, s.branch_id, 'package'::text, p.id,
       p.name, p.customer_id, cu.name,
       p.starts_on, p.expires_on, p.price_paid, p.released, p.price_paid - p.released,
       case when p.kind = 'sessions' then p.sessions_total - p.sessions_used end
  from public.customer_packages p
  left join public.sales s on s.id = p.sale_id
  left join public.customers cu on cu.id = p.customer_id
 where p.status in ('active', 'frozen') and p.price_paid - p.released > 0;

-- ================================================================ refund list (one row per credit note)
drop view if exists public.v_rep_refunds;
create view public.v_rep_refunds with (security_invoker = true) as
select s.tenant_id, s.branch_id, s.id,
       (s.created_at at time zone b.timezone)::date as day, s.created_at,
       s.number, o.number as original_number, (o.created_at at time zone b.timezone)::date as original_day,
       s.customer_id, cu.name as customer,
       s.created_by, coalesce(mb.display_name, '') as cashier, coalesce(ap.display_name, '') as approved_by_name,
       s.reason,
       (select p.tender::text from public.payments p where p.sale_id = s.id order by p.created_at, p.id limit 1) as tender,
       s.total, s.tax_total as tax, public._voucher_total(s.id) as prepaid
  from public.sales s
  join public.branches b on b.id = s.branch_id
  left join public.sales o on o.id = s.original_sale_id
  left join public.customers cu on cu.id = s.customer_id
  left join public.memberships mb on mb.tenant_id = s.tenant_id and mb.user_id = s.created_by
  left join public.memberships ap on ap.tenant_id = s.tenant_id and ap.user_id = s.approved_by
 where s.doc_type = 'credit_note';

-- ================================================================ commissions per staff member and day (v_commissions is one row per line)
drop view if exists public.v_rep_commissions;
create view public.v_rep_commissions with (security_invoker = true) as
select c.tenant_id, c.branch_id, c.day, c.staff_id, c.staff_name,
       count(*) as lines, sum(c.net)::bigint as net, sum(c.commission)::bigint as commission
  from public.v_commissions c
 group by 1, 2, 3, 4, 5;

-- read only, signed-in members only (the default grants on new views are wider than a report needs)
revoke all on public.v_rep_sales, public.v_rep_category_sales, public.v_rep_customer_sales, public.v_rep_payments,
  public.v_rep_item_discounts, public.v_rep_stock_moves, public.v_rep_slow_stock, public.v_rep_shifts,
  public.v_rep_appointments, public.v_rep_tax, public.v_rep_expenses, public.v_rep_prepaid, public.v_rep_refunds,
  public.v_rep_commissions from anon, authenticated;
grant select on public.v_rep_sales, public.v_rep_category_sales, public.v_rep_customer_sales, public.v_rep_payments,
  public.v_rep_item_discounts, public.v_rep_stock_moves, public.v_rep_slow_stock, public.v_rep_shifts,
  public.v_rep_appointments, public.v_rep_tax, public.v_rep_expenses, public.v_rep_prepaid, public.v_rep_refunds,
  public.v_rep_commissions to authenticated;
