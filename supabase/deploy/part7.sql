-- Z Trust · migration 0038 in one file: advances can be changed and cancelled, customers can be archived.
-- Apply once to a database that already has parts 1–6. Safe to run again.

-- ===== 20261118000038_advances_customers.sql =====
-- Advances can be corrected and cancelled; customers can be archived instead of deleted.

-- ============================== employee advances
alter table public.employee_advances
  add column if not exists cancelled_at  timestamptz,
  add column if not exists cancelled_by  uuid,
  add column if not exists cancel_reason text,
  -- what came back when the advance was cancelled: the part payroll had not recovered yet
  add column if not exists returned      bigint not null default 0,
  add column if not exists returned_to   text check (returned_to in ('cash_safe','bank','petty_cash'));

-- What payroll would deduct for the employee this month: the instalment of every advance still open.
create or replace function public._advance_due(p_employee uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(least(a.monthly_deduction, a.amount - a.recovered)), 0)::bigint from employee_advances a
   where a.employee_id = p_employee and a.recovered < a.amount and a.cancelled_at is null;
$$;

-- A draft payroll follows the advances. p_before is what was due before the change.
-- A line still at that figure moves to the new one; a line somebody lowered by hand (to skip or ease a month) is never raised,
-- only brought down if the new figure is lower. The deduction never takes the pay below zero.
create or replace function public._refresh_draft_advance(p_employee uuid, p_before bigint) returns void
language plpgsql security definer set search_path = public as $$
declare l payroll_lines%rowtype; v_new bigint := _advance_due(p_employee); v_cap bigint; v_room bigint; v_line bigint;
begin
  for l in select pl.* from payroll_lines pl join payroll_runs r on r.id = pl.run_id where pl.employee_id = p_employee and r.status = 'draft' for update of pl loop
    v_cap := greatest(l.basic + l.allowances + l.commission - l.absence, 0);
    v_room := greatest(l.basic + l.allowances + l.commission + l.overtime + l.other_additions - l.absence - l.other_deductions - l.insurance - l.fixed_deduction, 0);
    v_line := least(v_new, v_cap, v_room);
    if l.advance <> least(p_before, v_cap) then v_line := least(l.advance, v_line); end if;
    if v_line <> l.advance then
      update payroll_lines set advance = v_line where id = l.id;
      perform _payroll_totals(l.run_id);
    end if;
  end loop;
end $$;
revoke execute on function public._advance_due(uuid), public._refresh_draft_advance(uuid, bigint) from public, anon, authenticated;

-- The monthly instalment and the note can be changed; the amount given cannot, because it is in the ledger.
create or replace function public.update_advance(p_id uuid, p_monthly bigint, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a employee_advances%rowtype; v_before bigint;
begin
  select * into a from employee_advances where id = p_id for update;
  if not found then raise exception 'advance not found'; end if;
  perform _require(a.tenant_id, 'payroll.run', null, null);
  if a.cancelled_at is not null then raise exception 'this advance was cancelled' using errcode = 'ZT422'; end if;
  if a.recovered >= a.amount then raise exception 'this advance is already recovered' using errcode = 'ZT422'; end if;
  if p_monthly is null or p_monthly <= 0 then raise exception 'amount must be positive' using errcode = 'ZT422'; end if;
  v_before := _advance_due(a.employee_id);
  update employee_advances set monthly_deduction = least(p_monthly, amount),
         note = case when p_note is null then note else nullif(btrim(p_note), '') end where id = a.id;
  perform _refresh_draft_advance(a.employee_id, v_before);
  perform _audit(a.tenant_id, null, 'advance.update', 'employee_advance', a.id, least(p_monthly, a.amount), null, null, jsonb_build_object('was', a.monthly_deduction));
end $$;

-- Cancelling takes back what payroll has not recovered yet: that part returns to the bank, the safe or petty cash with a new entry.
-- The entry made when the advance was given, and what was already deducted from pay, stay as they are.
create or replace function public.cancel_advance(p_id uuid, p_reason text, p_returned_to text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a employee_advances%rowtype; e employees%rowtype; v_left bigint; v_to text; v_before bigint;
begin
  select * into a from employee_advances where id = p_id for update;
  if not found then raise exception 'advance not found'; end if;
  perform _require(a.tenant_id, 'payroll.run', null, null);
  if a.cancelled_at is not null then raise exception 'this advance was cancelled' using errcode = 'ZT422'; end if;
  v_left := a.amount - a.recovered;
  if v_left <= 0 then raise exception 'this advance is already recovered' using errcode = 'ZT422'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  v_to := coalesce(nullif(p_returned_to, ''), a.paid_from);
  if v_to not in ('cash_safe','bank','petty_cash') then raise exception 'pay the advance from the bank, the safe or petty cash' using errcode = 'ZT422'; end if;
  select * into e from employees where id = a.employee_id;
  perform _post_ex(a.tenant_id, e.branch_id, 'employee_advance_cancel', a.id, 'Advance cancelled · ' || e.name, jsonb_build_array(
    jsonb_build_object('key', v_to, 'debit', v_left), jsonb_build_object('key', 'employee_advances', 'credit', v_left)));
  v_before := _advance_due(a.employee_id);
  update employee_advances set cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason), returned = v_left, returned_to = v_to where id = a.id;
  perform _refresh_draft_advance(a.employee_id, v_before);
  perform _audit(a.tenant_id, e.branch_id, 'advance.cancel', 'employee_advance', a.id, v_left, btrim(p_reason), null);
end $$;
revoke execute on function public.update_advance(uuid, bigint, text), public.cancel_advance(uuid, text, text) from public, anon;
grant execute on function public.update_advance(uuid, bigint, text), public.cancel_advance(uuid, text, text) to authenticated;

-- Payroll leaves a cancelled advance alone (the two functions are as before, with that one condition added).
CREATE OR REPLACE FUNCTION public.prepare_payroll(p_tenant uuid, p_month date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
    v_adv := coalesce((select sum(least(a.monthly_deduction, a.amount - a.recovered)) from employee_advances a where a.employee_id = e.id and a.recovered < a.amount and a.cancelled_at is null), 0);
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

CREATE OR REPLACE FUNCTION public.post_payroll(p_run uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
    for a in select * from employee_advances where employee_id = l.employee_id and recovered < amount and cancelled_at is null order by given_on, created_at for update loop
      exit when v_left <= 0;
      update employee_advances set recovered = recovered + least(v_left, amount - recovered) where id = a.id;
      v_left := v_left - least(v_left, a.amount - a.recovered);
    end loop;
  end loop;
  update payroll_runs set status = 'posted', posted_by = auth.uid(), posted_at = now() where id = r.id;
  perform _audit(r.tenant_id, null, 'payroll.post', 'payroll', r.id, r.net, to_char(r.month, 'YYYY-MM'), null);
end $$;

-- ============================== customers
alter table public.customers
  add column if not exists is_active   boolean not null default true,
  add column if not exists archived_at timestamptz;

-- A customer who still owes money, or is owed money, is not put away.
create or replace function public._customer_archive_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.is_active and not new.is_active then
    if coalesce((select sum(jl.debit - jl.credit) from journal_lines jl join accounts a on a.id = jl.account_id
                  where jl.customer_id = new.id and a.system_key = 'ar'), 0) <> 0 then
      raise exception 'this customer has an open balance: settle it before archiving' using errcode = 'ZT422';
    end if;
    new.archived_at := now();
  elsif new.is_active and not old.is_active then
    new.archived_at := null;
  end if;
  return new;
end $$;
drop trigger if exists customers_archive_guard on public.customers;
create trigger customers_archive_guard before update of is_active on public.customers for each row execute function public._customer_archive_guard();

-- New business with an archived customer (a sale, a booking, an order, a payment, a note, a package, a gift card) brings them back.
create or replace function public._customer_back() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update customers set is_active = true where id = new.customer_id and not is_active;
  return new;
end $$;
do $$ declare t text; begin
  foreach t in array array['sales','appointments','work_orders','sales_docs','reservations','open_orders','deliveries','debit_notes','customer_packages','gift_cards','journal_lines'] loop
    execute format('drop trigger if exists customer_back on public.%I', t);
    execute format('create trigger customer_back after insert on public.%I for each row when (new.customer_id is not null) execute function public._customer_back()', t);
  end loop;
end $$;
revoke execute on function public._customer_archive_guard(), public._customer_back() from public, anon, authenticated;

create or replace function public.archive_customer(p_id uuid, p_active boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare c customers%rowtype;
begin
  select * into c from customers where id = p_id for update;
  if not found then raise exception 'customer not found'; end if;
  perform _require(c.tenant_id, 'customers.manage', null, null);
  if c.is_active = p_active then return; end if;
  update customers set is_active = p_active where id = c.id;
  perform _audit(c.tenant_id, null, case when p_active then 'customer.restore' else 'customer.archive' end, 'customer', c.id, null, c.name, null);
end $$;

-- A customer goes for good only when nothing was ever recorded for them. Every table that points at customers is looked at,
-- so a table added later is covered without touching this function.
create or replace function public.delete_customer(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c customers%rowtype; r record; v_used boolean;
begin
  select * into c from customers where id = p_id for update;
  if not found then raise exception 'customer not found'; end if;
  perform _require(c.tenant_id, 'customers.manage', null, null);
  for r in select k.conrelid::regclass::text as tbl, a.attname as col from pg_constraint k
             join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
            where k.contype = 'f' and k.confrelid = 'public.customers'::regclass loop
    execute format('select exists (select 1 from %s where %I = $1)', r.tbl, r.col) into v_used using c.id;
    if v_used then raise exception 'this customer has history and cannot be deleted: archive them instead' using errcode = 'ZT422'; end if;
  end loop;
  delete from customers where id = c.id;
  perform _audit(c.tenant_id, null, 'customer.delete', 'customer', c.id, null, c.name, null);
end $$;
revoke execute on function public.archive_customer(uuid, boolean), public.delete_customer(uuid) from public, anon;
grant execute on function public.archive_customer(uuid, boolean), public.delete_customer(uuid) to authenticated;
