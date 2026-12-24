-- Receipt printers on the shop network.
-- The Branch Hub prints receipts on them and opens the cash drawer plugged into the printer.
-- The hub prints only on printers listed here: a till never tells it an address.

create table if not exists public.receipt_printers (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  branch_id     uuid not null references public.branches(id) on delete cascade,
  name          text not null check (btrim(name) <> '' and length(name) <= 60),
  printer_ip    text not null check (printer_ip ~ '^((25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$'),
  printer_port  integer not null default 9100 check (printer_port between 1 and 65535),
  printer_width integer not null default 80 check (printer_width in (58, 80)),
  has_drawer    boolean not null default false,
  drawer_pin    smallint not null default 2 check (drawer_pin in (2, 5)),
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);
create index if not exists receipt_printers_branch on public.receipt_printers(branch_id);

alter table public.receipt_printers enable row level security;
drop policy if exists rp_read on public.receipt_printers;
create policy rp_read on public.receipt_printers for select to authenticated
  using (public.can_see_branch(tenant_id, branch_id));
drop policy if exists rp_write on public.receipt_printers;
create policy rp_write on public.receipt_printers for all to authenticated
  using (public.has_perm(tenant_id, 'settings.manage') and public.can_see_branch(tenant_id, branch_id))
  with check (public.has_perm(tenant_id, 'settings.manage') and public.can_see_branch(tenant_id, branch_id)
              and exists (select 1 from public.branches b where b.id = branch_id and b.tenant_id = receipt_printers.tenant_id));
revoke all on public.receipt_printers from anon, authenticated;
grant select, insert, update, delete on public.receipt_printers to authenticated;

-- the hub learns the branch's receipt printers with the rest of its configuration
do $$
declare v_def text; v_new text;
  v_anchor constant text := '''stations'', (select';
  v_add constant text := '''receipt_printers'', (select coalesce(jsonb_agg(jsonb_build_object(''id'', p.id, ''name'', p.name, ''ip'', p.printer_ip, ''port'', p.printer_port,
        ''width'', p.printer_width, ''has_drawer'', p.has_drawer, ''drawer_pin'', p.drawer_pin) order by p.name, p.id), ''[]'')
      from receipt_printers p where p.branch_id = h.branch_id and p.is_active),
    ';
begin
  v_def := pg_get_functiondef('public.hub_config(text, text)'::regprocedure);
  if position('receipt_printers' in v_def) > 0 then return; end if;
  if position(v_anchor in v_def) = 0 then raise exception 'hub_config: the place for receipt printers was not found'; end if;
  v_new := replace(v_def, v_anchor, v_add || v_anchor);
  execute v_new;
end $$;
