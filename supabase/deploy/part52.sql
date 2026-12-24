-- Z Trust: deploy part 52 = migration 20261118000052_tax_return.sql
-- The tax return by rate, with zero-rated and exempt sales apart and purchases on the date of the supplier's bill.
-- Run it once, in one go, after part 51. Apply it before the app that goes with it. If it stops, nothing was changed.
begin;
-- The tax return, taken apart the way tax offices ask for it: sales by rate with zero-rated and exempt apart, and purchases
-- on the date of the document that carries the tax. The totals are always the ledger's; whatever no document explains
-- (manual journals) is shown on its own line instead of being hidden in another.

-- ================================================================ exempt is not the same as zero-rated
alter table public.items add column if not exists tax_exempt boolean not null default false;
comment on column public.items.tax_exempt is 'Only meaningful at a rate of 0: exempt from tax rather than zero-rated. The business decides which; both charge nothing.';
alter table public.sale_lines add column if not exists tax_exempt boolean not null default false;

-- kept on the line, so changing the item later does not rewrite past returns; a refund follows its invoice
create or replace function public._line_tax_kind() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.original_line_id is not null then
    new.tax_exempt := coalesce((select l.tax_exempt from sale_lines l where l.id = new.original_line_id), false);
  else
    new.tax_exempt := new.tax_rate = 0 and coalesce((select i.tax_exempt from items i where i.id = new.item_id), false);
  end if;
  return new;
end $$;
drop trigger if exists line_tax_kind on public.sale_lines;
create trigger line_tax_kind before insert on public.sale_lines for each row execute function public._line_tax_kind();
revoke execute on function public._line_tax_kind() from public, anon, authenticated;

-- ================================================================ the return
create or replace function public.fin_vat_return(p_tenant uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_out bigint; v_in bigint; v_sales jsonb; v_sales_net bigint; v_sales_tax bigint; v_dn_net bigint; v_dn_tax bigint;
        v_exp record; v_bill record; v_ret record;
begin
  perform _fin_guard(p_tenant);
  select coalesce(sum(l.credit - l.debit) filter (where a.system_key = 'vat_payable'), 0),
         coalesce(sum(l.debit - l.credit) filter (where a.system_key = 'vat_input'), 0)
    into v_out, v_in
    from journal_lines l join accounts a on a.id = l.account_id join journal_entries e on e.id = l.entry_id
   where l.tenant_id = p_tenant and e.entry_date between p_from and p_to and a.system_key in ('vat_payable', 'vat_input');

  -- invoices less credit notes, on the day the ledger has them. Gift cards are money held, not a sale;
  -- a package is taxed when it is sold, so the sessions used later are left out.
  select coalesce(jsonb_agg(jsonb_build_object('rate', x.tax_rate, 'exempt', x.tax_exempt, 'net', x.net, 'tax', x.tax) order by x.tax_rate desc, x.tax_exempt), '[]'),
         coalesce(sum(x.net), 0), coalesce(sum(x.tax), 0)
    into v_sales, v_sales_net, v_sales_tax
    from (select l.tax_rate, l.tax_exempt,
                 sum(case when s.doc_type = 'invoice' then l.net_amount else -l.net_amount end)::bigint as net,
                 sum(case when s.doc_type = 'invoice' then l.tax_amount else -l.tax_amount end)::bigint as tax
            from journal_entries e join sales s on s.id = e.source_id and s.tenant_id = e.tenant_id
            join sale_lines l on l.sale_id = s.id
            left join items i on i.id = l.item_id
            left join sale_lines o on o.id = l.original_line_id
           where e.tenant_id = p_tenant and e.entry_date between p_from and p_to and e.source_type in ('sale', 'refund')
             and coalesce(i.item_type, 'standard') <> 'gift_card'
             and coalesce(l.customer_package_id, o.customer_package_id) is null
           group by 1, 2) x where x.net <> 0 or x.tax <> 0;

  select coalesce(sum(d.amount), 0), coalesce(sum(d.vat), 0) into v_dn_net, v_dn_tax
    from journal_entries e join debit_notes d on d.id = e.source_id
   where e.tenant_id = p_tenant and e.entry_date between p_from and p_to and e.source_type = 'debit_note';

  -- a voided expense counts on its own day and is taken off on the day it was voided, as in the ledger
  select coalesce(sum(q.sgn * x.amount) filter (where x.vat <> 0), 0)::bigint as taxed, coalesce(sum(q.sgn * x.amount) filter (where x.vat = 0), 0)::bigint as untaxed,
         coalesce(sum(q.sgn * x.vat), 0)::bigint as vat into v_exp
    from journal_entries e cross join lateral (select case when e.source_type = 'expense' then 1 else -1 end as sgn) q join expenses x on x.id = e.source_id
   where e.tenant_id = p_tenant and e.entry_date between p_from and p_to and e.source_type in ('expense', 'expense_void');
  select coalesce(sum(b.subtotal) filter (where b.vat <> 0), 0)::bigint as taxed, coalesce(sum(b.subtotal) filter (where b.vat = 0), 0)::bigint as untaxed,
         coalesce(sum(b.vat), 0)::bigint as vat into v_bill
    from journal_entries e join supplier_invoices b on b.id = e.source_id
   where e.tenant_id = p_tenant and e.entry_date between p_from and p_to and e.source_type = 'supplier_invoice';
  select coalesce(sum(r.total - r.vat), 0)::bigint as net, coalesce(sum(r.vat), 0)::bigint as vat into v_ret
    from journal_entries e join purchase_returns r on r.id = e.source_id
   where e.tenant_id = p_tenant and e.entry_date between p_from and p_to and e.source_type = 'purchase_return';

  return jsonb_build_object(
    'sales', v_sales, 'sales_net', v_sales_net,
    'debit_notes_net', v_dn_net, 'debit_notes_vat', v_dn_tax,
    'other_output_vat', v_out - v_sales_tax - v_dn_tax, 'output_vat', v_out,
    'expenses_net', v_exp.taxed + v_exp.untaxed, 'expenses_taxed', v_exp.taxed, 'expenses_vat', v_exp.vat,
    'purchases_net', v_bill.taxed + v_bill.untaxed - v_ret.net, 'bills_taxed', v_bill.taxed, 'bills_vat', v_bill.vat,
    'returns_net', v_ret.net, 'returns_vat', v_ret.vat,
    'untaxed_purchases', v_exp.untaxed + v_bill.untaxed,
    'other_input_vat', v_in - v_exp.vat - v_bill.vat + v_ret.vat, 'input_vat', v_in, 'net_vat', v_out - v_in);
end $$;
grant execute on function public.fin_vat_return(uuid, date, date) to authenticated;

-- ================================================================ the same split in the "Tax by rate" report (new column last)
create or replace view public.v_rep_tax with (security_invoker = true) as
select s.tenant_id, s.branch_id,
       (s.created_at at time zone b.timezone)::date as day,
       l.tax_rate,
       case when i.item_type = 'package' then 'prepaid'
            when coalesce(l.customer_package_id, o.customer_package_id) is not null then 'redeemed'
            else 'sale' end as kind,
       sum(case when s.doc_type = 'invoice' then l.net_amount else -l.net_amount end)::bigint as taxable,
       sum(case when s.doc_type = 'invoice' then l.tax_amount else -l.tax_amount end)::bigint as tax,
       sum(case when s.doc_type = 'invoice' then l.line_total else -l.line_total end)::bigint as total,
       l.tax_exempt
  from public.sale_lines l
  join public.sales s on s.id = l.sale_id
  join public.branches b on b.id = s.branch_id
  left join public.items i on i.id = l.item_id
  left join public.sale_lines o on o.id = l.original_line_id
 where coalesce(i.item_type, 'standard') <> 'gift_card'
 group by 1, 2, 3, 4, 5, 9;
commit;
