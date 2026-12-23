-- Scheduling with priorities: appointments, job cards and a simple task list for the team. Expenses can be voided.

alter table public.appointments add column if not exists priority text not null default 'normal' check (priority in ('low','normal','high','urgent'));
alter table public.work_orders  add column if not exists priority text not null default 'normal' check (priority in ('low','normal','high','urgent'));

-- p = { id?, branch_id, staff_id, starts_at, service_ids:[...], customer_id? | customer:{name, phone}, note?, priority? }
create or replace function public.save_appointment(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_branch uuid := (p->>'branch_id')::uuid; v_tenant uuid; v_id uuid := nullif(p->>'id','')::uuid; v_cust uuid := nullif(p->>'customer_id','')::uuid;
  v_start timestamptz := (p->>'starts_at')::timestamptz; v_min int; v_pri text := coalesce(nullif(p->>'priority',''), 'normal');
  -- only book_online may create 'online' bookings (it sets this flag); everyone else books as staff
  v_src text := case when current_setting('zt.online_booking', true) = 'on' then 'online' else 'staff' end;
begin
  select tenant_id into v_tenant from branches where id = v_branch;
  if v_src = 'staff' then
    if v_tenant is null or not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
    perform _require(v_tenant, 'sale.create', null, null);
  else
    v_pri := 'normal';
  end if;
  perform _require_feature(v_tenant, 'appointments');
  if v_pri not in ('low','normal','high','urgent') then raise exception 'unknown priority' using errcode = 'ZT422'; end if;
  if not exists (select 1 from memberships where tenant_id = v_tenant and user_id = (p->>'staff_id')::uuid and is_active and bookable) then
    raise exception 'choose a staff member who takes bookings' using errcode = 'ZT422'; end if;
  select sum(duration_min) into v_min from items where tenant_id = v_tenant and item_type = 'service' and id in (select jsonb_array_elements_text(p->'service_ids')::uuid);
  if v_min is null then raise exception 'choose at least one service' using errcode = 'ZT422'; end if;
  if v_cust is null and coalesce(p->'customer'->>'name','') <> '' then
    select id into v_cust from customers where tenant_id = v_tenant and phone = nullif(p->'customer'->>'phone','');
    if v_cust is null then
      insert into customers(tenant_id, name, phone) values (v_tenant, p->'customer'->>'name', nullif(p->'customer'->>'phone','')) returning id into v_cust;
    end if;
  end if;
  begin
    if v_id is null then
      insert into appointments(tenant_id, branch_id, customer_id, staff_id, starts_at, ends_at, note, source, created_by, priority)
      values (v_tenant, v_branch, v_cust, (p->>'staff_id')::uuid, v_start, v_start + make_interval(mins => v_min), nullif(p->>'note',''), v_src, auth.uid(), v_pri)
      returning id into v_id;
    else
      update appointments set customer_id = coalesce(v_cust, customer_id), staff_id = (p->>'staff_id')::uuid, starts_at = v_start, ends_at = v_start + make_interval(mins => v_min),
             note = nullif(p->>'note',''), priority = v_pri, updated_at = now()
       where id = v_id and tenant_id = v_tenant and status in ('booked','confirmed');
      if not found then raise exception 'this appointment can no longer be changed' using errcode = 'ZT422'; end if;
      delete from appointment_services where appointment_id = v_id;
    end if;
  exception when exclusion_violation then
    raise exception 'This staff member is already booked at that time' using errcode = 'ZT422', hint = 'slot_taken';
  end;
  insert into appointment_services(tenant_id, appointment_id, item_id, name, duration_min, price)
  select v_tenant, v_id, i.id, i.name, i.duration_min, i.price from items i
   where i.tenant_id = v_tenant and i.id in (select jsonb_array_elements_text(p->'service_ids')::uuid);
  return v_id;
end $$;

create or replace function public.set_work_order_priority(p_id uuid, p_priority text) returns void
language plpgsql security definer set search_path = public as $$
declare w work_orders%rowtype;
begin
  select * into w from work_orders where id = p_id;
  if not found or not can_see_branch(w.tenant_id, w.branch_id) then raise exception 'order not found' using errcode = 'ZT422'; end if;
  perform _require(w.tenant_id, 'sale.create', null, null);
  if p_priority not in ('low','normal','high','urgent') then raise exception 'unknown priority' using errcode = 'ZT422'; end if;
  update work_orders set priority = p_priority where id = p_id;
end $$;
revoke execute on function public.set_work_order_priority(uuid, text) from public, anon;
grant execute on function public.set_work_order_priority(uuid, text) to authenticated;

-- ---------------------------------------------------------------- team tasks
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id),            -- null = every branch
  title text not null check (length(trim(title)) > 0),
  note text,
  due_at timestamptz,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status text not null default 'open' check (status in ('open','in_progress','done')),
  assignee uuid,                                            -- null = anyone
  customer_id uuid references public.customers(id) on delete set null,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  done_at timestamptz, done_by uuid
);
create index if not exists tasks_open_idx on public.tasks(tenant_id, status, due_at);
alter table public.tasks enable row level security;
drop policy if exists tasks_read on public.tasks;
drop policy if exists tasks_insert on public.tasks;
drop policy if exists tasks_update on public.tasks;
drop policy if exists tasks_delete on public.tasks;
create policy tasks_read on public.tasks for select to authenticated
  using (public.is_member(tenant_id) and (branch_id is null or public.can_see_branch(tenant_id, branch_id)));
create policy tasks_insert on public.tasks for insert to authenticated
  with check (public.is_member(tenant_id) and created_by = auth.uid() and (branch_id is null or public.can_see_branch(tenant_id, branch_id)));
-- anyone on the team may tick a task off; only its author or a manager may delete it
create policy tasks_update on public.tasks for update to authenticated
  using (public.is_member(tenant_id) and (branch_id is null or public.can_see_branch(tenant_id, branch_id))) with check (public.is_member(tenant_id));
create policy tasks_delete on public.tasks for delete to authenticated
  using (public.is_member(tenant_id) and (created_by = auth.uid() or public.has_perm(tenant_id, 'staff.manage')));
grant select, insert, update, delete on public.tasks to authenticated;

create or replace function public._task_stamp() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    new.tenant_id := old.tenant_id; new.created_by := old.created_by; new.created_at := old.created_at;
  end if;
  if new.assignee is not null and not exists (select 1 from memberships where tenant_id = new.tenant_id and user_id = new.assignee and is_active) then
    raise exception 'choose someone on the team' using errcode = 'ZT422'; end if;
  if new.branch_id is not null and not exists (select 1 from branches where id = new.branch_id and tenant_id = new.tenant_id) then
    raise exception 'unknown branch' using errcode = 'ZT422'; end if;
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then new.done_at := now(); new.done_by := auth.uid(); end if;
  if new.status <> 'done' then new.done_at := null; new.done_by := null; end if;
  return new;
end $$;
drop trigger if exists tasks_stamp on public.tasks;
create trigger tasks_stamp before insert or update on public.tasks for each row execute function public._task_stamp();
revoke execute on function public._task_stamp() from public, anon, authenticated;

-- ---------------------------------------------------------------- void an expense (a mirror entry; nothing is erased)
alter table public.expenses add column if not exists voided_at timestamptz;
alter table public.expenses add column if not exists voided_by uuid;
alter table public.expenses add column if not exists void_reason text;
alter table public.expenses add column if not exists void_entry_id bigint;

create or replace function public.void_expense(p_id uuid, p_reason text) returns bigint
language plpgsql security definer set search_path = public as $$
declare x expenses%rowtype; v_new bigint;
begin
  select * into x from expenses where id = p_id for update;
  if not found or not can_see_branch(x.tenant_id, x.branch_id) then raise exception 'expense not found' using errcode = 'ZT422'; end if;
  perform _require(x.tenant_id, 'finance.post', null, null);
  if x.voided_at is not null then raise exception 'this expense is already voided' using errcode = 'ZT422'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  v_new := _post_ex(x.tenant_id, x.branch_id, 'expense_void', x.id, 'Void expense: ' || x.description || ' — ' || trim(p_reason),
    (select jsonb_agg(jsonb_build_object('account_id', l.account_id, 'debit', l.credit, 'credit', l.debit, 'branch_id', l.branch_id,
                                         'customer_id', l.customer_id, 'supplier_id', l.supplier_id, 'cost_center_id', l.cost_center_id) order by l.id)
       from journal_lines l where l.entry_id = x.entry_id),
    _today(x.tenant_id, x.branch_id), x.reference, auth.uid(), x.entry_id);
  update expenses set voided_at = now(), voided_by = auth.uid(), void_reason = trim(p_reason), void_entry_id = v_new where id = p_id;
  perform _audit(x.tenant_id, x.branch_id, 'expense.void', 'expense', x.id, x.total, trim(p_reason), null);
  return v_new;
end $$;
revoke execute on function public.void_expense(uuid, text) from public, anon;
grant execute on function public.void_expense(uuid, text) to authenticated;
