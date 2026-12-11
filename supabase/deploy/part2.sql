-- Z Trust deploy · part2.sql · run in Supabase SQL Editor, in order (part 1 → 4), on an empty project

-- ===================================================== 20261118000012_retail_food_modules.sql
-- Z Trust · phase B: modifiers, variants, batches & expiry (FEFO), weighed items, promotions & bundles
-- plus: modules a business type can never use are hidden (a fashion shop never sees the kitchen)

-- ================================================================ module availability per business type
alter table public.feature_modules add column universal boolean not null default false;
update public.feature_modules set universal = true
 where key in ('credit','purchasing','integrations','promotions','loyalty','preorders','consignment','quotations');

-- a module is offered to a business when it is universal or listed in its business type
create or replace function public.module_allowed(p_profile text, p_key text) returns boolean
language sql stable set search_path = public as $$
  select coalesce((select universal from feature_modules where key = p_key), false)
      or exists (select 1 from business_profiles where key = p_profile and modules ? p_key);
$$;
grant execute on function public.module_allowed(text, text) to anon, authenticated;

create or replace function public.set_feature(p_tenant uuid, p_key text, p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m feature_modules%rowtype; v_features jsonb; v_profile text;
begin
  if my_role(p_tenant) is distinct from 'owner' then raise exception 'only the owner can switch modules' using errcode = '42501'; end if;
  select * into m from feature_modules where key = p_key;
  if not found then raise exception 'unknown module %', p_key using errcode = 'ZT422'; end if;
  select business_profile into v_profile from tenants where id = p_tenant;
  if p_on and not m.built then raise exception '% is coming soon', m.name_en using errcode = 'ZT422'; end if;
  if p_on and not module_allowed(v_profile, p_key) then
    raise exception '% is not available for this business type', m.name_en using errcode = 'ZT422'; end if;
  perform set_config('zt.trusted', 'on', true);
  update tenants set features = features || jsonb_build_object(p_key, p_on) where id = p_tenant returning features into v_features;
  perform set_config('zt.trusted', 'off', true);
  if p_key = 'kitchen' and p_on then
    insert into kitchen_stations(tenant_id, branch_id, name, name_ar, is_default)
    select p_tenant, b.id, 'Kitchen', 'المطبخ', true from branches b
     where b.tenant_id = p_tenant and not exists (select 1 from kitchen_stations k where k.branch_id = b.id);
  end if;
  insert into audit_log(tenant_id, user_id, action, entity, entity_id, meta)
  values (p_tenant, auth.uid(), case when p_on then 'feature.on' else 'feature.off' end, 'tenant', p_tenant, jsonb_build_object('module', p_key));
  return v_features;
end $$;

-- ================================================================ items: new kinds and fields
alter table public.items drop constraint if exists items_item_type_check;
alter table public.items add constraint items_item_type_check check (item_type in ('standard','ingredient','recipe','service','package'));
alter table public.items
  add column parent_id      uuid references public.items(id) on delete cascade,   -- variant → its template
  add column is_template    boolean not null default false,                         -- a variant group, never sold itself
  add column variant_attrs  jsonb,                                                  -- {"Size":"M","Colour":"Black"}
  add column sold_by_weight boolean not null default false,
  add column plu            text,                                                   -- scale code (digits)
  add column track_expiry   boolean not null default false,
  add column commission_pct numeric(5,2) check (commission_pct between 0 and 100),
  add column duration_min   integer check (duration_min between 5 and 720);         -- services
create unique index items_plu_uq on public.items(tenant_id, plu) where plu is not null;
create index on public.items(parent_id) where parent_id is not null;

create or replace function public.normalize_item_type() returns trigger language plpgsql as $$
begin
  if new.item_type in ('recipe','service','package') or new.is_template then new.track_stock := false; end if;
  if new.item_type = 'ingredient' then new.track_stock := true; end if;
  if new.item_type = 'service' and new.duration_min is null then new.duration_min := 30; end if;
  return new;
end $$;
drop trigger if exists items_type_guard on public.items;
create trigger items_type_guard before insert or update of item_type, track_stock, is_template on public.items
  for each row execute function public.normalize_item_type();

-- inventory and stock views leave templates out
create or replace view public.v_inventory with (security_invoker = true) as
select i.tenant_id, b.id as branch_id, i.id as item_id, i.name, i.name_ar, i.sku, i.barcode, i.item_type, i.unit, i.cost, i.reorder_point, i.category_id,
       coalesce(sum(m.qty), 0) as on_hand,
       (coalesce(sum(m.qty), 0) * i.cost)::bigint as value,
       max(m.created_at) as last_movement,
       coalesce(sum(-m.qty) filter (where m.reason = 'sale' and m.created_at > now() - interval '30 days'), 0) as used_30d,
       i.parent_id, i.variant_attrs, i.track_expiry
  from public.items i
  join public.branches b on b.tenant_id = i.tenant_id
  left join public.stock_movements m on m.item_id = i.id and m.branch_id = b.id
 where i.track_stock and i.item_type not in ('recipe','service','package') and not i.is_template
 group by i.id, b.id;
grant select on public.v_inventory to authenticated;

-- variants: create the size × colour matrix under a template in one call
-- p = { template_id, attrs: {"Size":["S","M"],"Colour":["Black"]}, price?, cost?, sku_prefix? }
create or replace function public.generate_variants(p jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare tpl items%rowtype; combo jsonb; n int := 0; k text; v_name text; v_sku text; v_id uuid;
begin
  select * into tpl from items where id = (p->>'template_id')::uuid;
  if not found then raise exception 'item not found'; end if;
  perform _require(tpl.tenant_id, 'catalog.manage', null, null);
  perform _require_feature(tpl.tenant_id, 'variants');
  update items set is_template = true where id = tpl.id;
  -- every combination of the attribute values
  for combo in
    with recursive a as (select key, value, row_number() over () rn from jsonb_each(coalesce(p->'attrs','{}'))),
    c(rn, obj) as (
      select 0::bigint, '{}'::jsonb
      union all
      select a.rn, c.obj || jsonb_build_object(a.key, v) from c join a on a.rn = c.rn + 1 cross join jsonb_array_elements_text(a.value) v)
    select obj from c where rn = (select count(*) from a) and rn > 0
  loop
    if exists (select 1 from items where parent_id = tpl.id and variant_attrs = combo) then continue; end if;
    select string_agg(value, ' / ' order by key) into v_name from jsonb_each_text(combo);
    select string_agg(upper(left(regexp_replace(value, '\s', '', 'g'), 3)), '-' order by key) into v_sku from jsonb_each_text(combo);
    insert into items(tenant_id, category_id, name, name_ar, sku, price, cost, tax_rate, track_stock, image_url, parent_id, variant_attrs,
                      item_type, reorder_point, track_expiry, commission_pct)
    values (tpl.tenant_id, tpl.category_id, tpl.name || ' · ' || v_name, case when tpl.name_ar is not null then tpl.name_ar || ' · ' || v_name end,
            case when coalesce(p->>'sku_prefix', tpl.sku) is not null then coalesce(p->>'sku_prefix', tpl.sku) || '-' || v_sku end,
            coalesce((p->>'price')::bigint, tpl.price), coalesce((p->>'cost')::bigint, tpl.cost), tpl.tax_rate, true, tpl.image_url, tpl.id, combo,
            'standard', tpl.reorder_point, tpl.track_expiry, tpl.commission_pct)
    returning id into v_id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ================================================================ modifiers & add-ons
create table public.modifier_groups (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  name       text not null,
  name_ar    text,
  min_select integer not null default 0 check (min_select >= 0),
  max_select integer not null default 1 check (max_select >= 1),
  sort       integer not null default 0,
  check (max_select >= min_select)
);
create table public.modifier_options (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  group_id   uuid not null references public.modifier_groups(id) on delete cascade,
  name       text not null,
  name_ar    text,
  price      bigint not null default 0 check (price >= 0),        -- added to the item price
  item_id    uuid references public.items(id) on delete set null,  -- optional stock it uses (oat milk, extra cheese)
  qty        numeric(14,4) not null default 0 check (qty >= 0),
  is_active  boolean not null default true,
  sort       integer not null default 0
);
create table public.item_modifier_groups (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  item_id   uuid not null references public.items(id) on delete cascade,
  group_id  uuid not null references public.modifier_groups(id) on delete cascade,
  sort      integer not null default 0,
  primary key (item_id, group_id)
);
alter table public.sale_lines add column modifiers jsonb;          -- [{option_id, name, name_ar, price}]
alter table public.sale_lines add column staff_id uuid;            -- who served (commissions)
alter table public.sale_lines add column promo_id uuid;
alter table public.sale_lines add column promo_discount bigint not null default 0;
alter table public.sale_lines add column customer_package_id uuid;

-- ================================================================ batches & expiry (FEFO)
create table public.stock_batches (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id),
  item_id     uuid not null references public.items(id),
  batch_no    text not null,
  expiry_date date,
  created_at  timestamptz not null default now()
);
create index on public.stock_batches(item_id, branch_id, expiry_date);
create table public.batch_moves (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  batch_id    uuid not null references public.stock_batches(id),
  movement_id bigint not null references public.stock_movements(id),
  qty         numeric(14,3) not null
);
create index on public.batch_moves(batch_id);
create trigger batch_moves_immutable before update or delete on public.batch_moves for each row execute function public.forbid_change();

-- each movement of an expiry-tracked item is split over batches:
--   in  → the batch named in zt.batch_map {item_id: {batch_no, expiry}} (receiving), else the newest batch
--   out → zt.batch_force (write-off of one batch) or first-expiry-first-out over batches with stock
create or replace function public.allocate_batches() returns trigger language plpgsql security definer set search_path = public as $$
declare it items%rowtype; m jsonb; v_batch uuid; v_left numeric; r record; v_take numeric;
begin
  select * into it from items where id = new.item_id;
  if not it.track_expiry then return null; end if;
  if new.qty > 0 then
    m := nullif(current_setting('zt.batch_map', true), '')::jsonb -> new.item_id::text;
    if m is not null and coalesce(m->>'batch_no','') <> '' then
      select id into v_batch from stock_batches where item_id = new.item_id and branch_id = new.branch_id and batch_no = m->>'batch_no'
        and expiry_date is not distinct from nullif(m->>'expiry','')::date;
      if v_batch is null then
        insert into stock_batches(tenant_id, branch_id, item_id, batch_no, expiry_date)
        values (new.tenant_id, new.branch_id, new.item_id, m->>'batch_no', nullif(m->>'expiry','')::date) returning id into v_batch;
      end if;
    else
      select id into v_batch from stock_batches where item_id = new.item_id and branch_id = new.branch_id order by expiry_date desc nulls first, created_at desc limit 1;
      if v_batch is null then
        insert into stock_batches(tenant_id, branch_id, item_id, batch_no, expiry_date)
        values (new.tenant_id, new.branch_id, new.item_id, 'NO-BATCH', null) returning id into v_batch;
      end if;
    end if;
    insert into batch_moves(tenant_id, batch_id, movement_id, qty) values (new.tenant_id, v_batch, new.id, new.qty);
  else
    v_left := -new.qty;
    v_batch := nullif(current_setting('zt.batch_force', true), '')::uuid;
    if v_batch is not null then
      insert into batch_moves(tenant_id, batch_id, movement_id, qty) values (new.tenant_id, v_batch, new.id, new.qty);
      return null;
    end if;
    for r in select b.id, coalesce(sum(bm.qty), 0) as left_qty
               from stock_batches b left join batch_moves bm on bm.batch_id = b.id
              where b.item_id = new.item_id and b.branch_id = new.branch_id
              group by b.id, b.expiry_date, b.created_at having coalesce(sum(bm.qty), 0) > 0
              order by b.expiry_date nulls last, b.created_at loop
      exit when v_left <= 0;
      v_take := least(v_left, r.left_qty);
      insert into batch_moves(tenant_id, batch_id, movement_id, qty) values (new.tenant_id, r.id, new.id, -v_take);
      v_left := v_left - v_take;
    end loop;
  end if;
  return null;
end $$;
create trigger stock_batches_alloc after insert on public.stock_movements for each row execute function public.allocate_batches();

create or replace view public.v_batches with (security_invoker = true) as
select b.id, b.tenant_id, b.branch_id, b.item_id, i.name, i.name_ar, i.unit, i.cost, b.batch_no, b.expiry_date, b.created_at,
       coalesce(sum(bm.qty), 0) as on_hand,
       (b.expiry_date - (now() at time zone br.timezone)::date) as days_left
  from public.stock_batches b join public.items i on i.id = b.item_id join public.branches br on br.id = b.branch_id
  left join public.batch_moves bm on bm.batch_id = b.id
 group by b.id, i.id, br.timezone;
grant select on public.v_batches to authenticated;

-- receiving with batch numbers and expiry dates: p.batches = {item_id: {batch_no, expiry}}
create or replace function public.receive_po_batches(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('zt.batch_map', coalesce(p->'batches', '{}')::text, true);
  return receive_po(p);
end $$;
create or replace function public.receive_stock_batch(p_branch uuid, p_item uuid, p_qty numeric, p_unit_cost bigint, p_note text, p_batch_no text, p_expiry date) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('zt.batch_map', jsonb_build_object(p_item, jsonb_build_object('batch_no', p_batch_no, 'expiry', p_expiry))::text, true);
  perform receive_stock(p_branch, p_item, p_qty, p_unit_cost, p_note);
end $$;
-- write off what is left of one batch (expired, damaged): stock and ledger through adjust_stock
create or replace function public.write_off_batch(p_batch uuid, p_qty numeric, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare b stock_batches%rowtype; v_left numeric;
begin
  select * into b from stock_batches where id = p_batch;
  if not found then raise exception 'batch not found'; end if;
  select coalesce(sum(qty), 0) into v_left from batch_moves where batch_id = p_batch;
  if p_qty <= 0 or p_qty > v_left then raise exception 'you can write off at most %', v_left using errcode = 'ZT422'; end if;
  perform set_config('zt.batch_force', p_batch::text, true);
  perform adjust_stock(b.branch_id, b.item_id, -p_qty, coalesce(nullif(p_reason,''), 'Expired') || ' · ' || b.batch_no);
  perform set_config('zt.batch_force', '', true);
end $$;

-- ================================================================ promotions & bundles
create table public.promotions (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  name        text not null,
  name_ar     text,
  kind        text not null check (kind in ('percent','amount','bxgy','bundle')),
  -- percent: {percent}; amount: {amount, min_amount}; bxgy: {buy, get, percent}; bundle: {price, components:[{item_id, qty}]}
  params      jsonb not null default '{}',
  item_ids    uuid[],                 -- scope (percent, amount, bxgy); both null = everything
  category_ids uuid[],
  min_qty     numeric(14,3) not null default 0,
  coupon_code text,                   -- when set, applies only with this code
  starts_on   date,
  ends_on     date,
  weekdays    integer[],              -- ISO 1 = Monday … 7 = Sunday; null = every day
  time_from   time,
  time_to     time,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);
create index on public.promotions(tenant_id) where is_active;

-- The promotion engine. lines: [{idx, item_id, qty, gross}] (gross = qty × price incl. add-ons, before manual discounts).
-- Returns [{idx, promo_id, discount}]: per line the single best promotion (promotions do not stack on one line).
-- The POS runs the same rules (app/src/lib/promotions.ts); the server caps what the POS claims at this result.
create or replace function public.promo_allowance(p_tenant uuid, p_at timestamptz, p_lines jsonb, p_coupon text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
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
end $$;
grant execute on function public.promo_allowance(uuid, timestamptz, jsonb, text) to authenticated;

-- ================================================================ RLS for the new tables
alter table public.modifier_groups enable row level security;
alter table public.modifier_options enable row level security;
alter table public.item_modifier_groups enable row level security;
alter table public.stock_batches enable row level security;
alter table public.batch_moves enable row level security;
alter table public.promotions enable row level security;
create policy mg_read on public.modifier_groups for select to authenticated using (public.is_member(tenant_id));
create policy mg_write on public.modifier_groups for all to authenticated using (public.has_perm(tenant_id, 'catalog.manage')) with check (public.has_perm(tenant_id, 'catalog.manage'));
create policy mo_read on public.modifier_options for select to authenticated using (public.is_member(tenant_id));
create policy mo_write on public.modifier_options for all to authenticated using (public.has_perm(tenant_id, 'catalog.manage')) with check (public.has_perm(tenant_id, 'catalog.manage'));
create policy img_read on public.item_modifier_groups for select to authenticated using (public.is_member(tenant_id));
create policy img_write on public.item_modifier_groups for all to authenticated using (public.has_perm(tenant_id, 'catalog.manage')) with check (public.has_perm(tenant_id, 'catalog.manage'));
create policy sb_read on public.stock_batches for select to authenticated using (public.has_perm(tenant_id, 'inventory.view') or public.has_perm(tenant_id, 'catalog.manage') or public.has_perm(tenant_id, 'inventory.receive'));
create policy bm_read on public.batch_moves for select to authenticated using (public.has_perm(tenant_id, 'inventory.view') or public.has_perm(tenant_id, 'catalog.manage'));
create policy pr_read on public.promotions for select to authenticated using (public.is_member(tenant_id));
create policy pr_write on public.promotions for all to authenticated using (public.has_perm(tenant_id, 'catalog.manage')) with check (public.has_perm(tenant_id, 'catalog.manage'));
revoke insert, update, delete on public.stock_batches, public.batch_moves from authenticated;

-- writes to module tables need the module switched on
create or replace function public.module_gate() returns trigger language plpgsql security definer set search_path = public as $$
begin perform _require_feature(new.tenant_id, tg_argv[0]); return new; end $$;
create trigger modifier_groups_gate before insert on public.modifier_groups for each row execute function public.module_gate('modifiers');
create trigger promotions_gate before insert on public.promotions for each row execute function public.module_gate('promotions');

grant execute on function public.generate_variants(jsonb), public.receive_po_batches(jsonb),
  public.receive_stock_batch(uuid, uuid, numeric, bigint, text, text, date), public.write_off_batch(uuid, numeric, text) to authenticated;
revoke execute on function public.allocate_batches(), public.module_gate() from public, anon, authenticated;


-- ===================================================== 20261118000013_services_modules.sql
-- Z Trust · phase C: appointments & calendar (with an online booking page), staff commissions, packages & memberships
create extension if not exists btree_gist with schema extensions;

-- ================================================================ staff who take bookings
alter table public.memberships
  add column bookable       boolean not null default false,
  add column commission_pct numeric(5,2) check (commission_pct between 0 and 100),
  add column color          text;

create table public.staff_hours (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  user_id    uuid not null,
  weekday    integer not null check (weekday between 1 and 7),      -- ISO: 1 Monday … 7 Sunday
  start_time time not null,
  end_time   time not null,
  check (end_time > start_time)
);
create index on public.staff_hours(branch_id, user_id, weekday);

-- public booking page: z-trust.app/book/<slug>
alter table public.tenants add column booking_slug text unique check (booking_slug ~ '^[a-z0-9][a-z0-9-]{2,40}$');

-- ================================================================ appointments
create table public.appointments (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  branch_id   uuid not null references public.branches(id),
  customer_id uuid references public.customers(id),
  staff_id    uuid not null,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  status      text not null default 'booked' check (status in ('booked','confirmed','arrived','in_service','completed','no_show','cancelled')),
  source      text not null default 'staff' check (source in ('staff','online')),
  note        text,
  sale_id     uuid references public.sales(id),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (ends_at > starts_at),
  -- one person cannot be in two appointments at once
  constraint appointments_no_overlap exclude using gist (staff_id with =, tstzrange(starts_at, ends_at) with &&)
    where (status not in ('cancelled','no_show'))
);
create index on public.appointments(branch_id, starts_at);
create table public.appointment_services (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  item_id        uuid not null references public.items(id),
  name           text not null,
  duration_min   integer not null,
  price          bigint not null
);

alter table public.staff_hours enable row level security;
alter table public.appointments enable row level security;
alter table public.appointment_services enable row level security;
create policy sh_read on public.staff_hours for select to authenticated using (public.is_member(tenant_id));
create policy sh_write on public.staff_hours for all to authenticated using (public.has_perm(tenant_id, 'staff.manage')) with check (public.has_perm(tenant_id, 'staff.manage'));
create policy ap_read on public.appointments for select to authenticated using (public.can_see_branch(tenant_id, branch_id));
create policy aps_read on public.appointment_services for select to authenticated using (public.is_member(tenant_id));
revoke insert, update, delete on public.appointments, public.appointment_services from authenticated;

-- p = { id?, branch_id, customer_id?, customer:{name, phone}?, staff_id, starts_at, service_ids:[uuid], note }
create or replace function public.save_appointment(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_branch uuid := (p->>'branch_id')::uuid; v_tenant uuid; v_id uuid := nullif(p->>'id','')::uuid; v_cust uuid := nullif(p->>'customer_id','')::uuid;
  v_start timestamptz := (p->>'starts_at')::timestamptz; v_min int;
  -- only book_online may create 'online' bookings (it sets this flag); everyone else books as staff
  v_src text := case when current_setting('zt.online_booking', true) = 'on' then 'online' else 'staff' end;
begin
  select tenant_id into v_tenant from branches where id = v_branch;
  if v_src = 'staff' then
    if v_tenant is null or not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
    perform _require(v_tenant, 'sale.create', null, null);
  end if;
  perform _require_feature(v_tenant, 'appointments');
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
      insert into appointments(tenant_id, branch_id, customer_id, staff_id, starts_at, ends_at, note, source, created_by)
      values (v_tenant, v_branch, v_cust, (p->>'staff_id')::uuid, v_start, v_start + make_interval(mins => v_min), nullif(p->>'note',''), v_src, auth.uid())
      returning id into v_id;
    else
      update appointments set customer_id = v_cust, staff_id = (p->>'staff_id')::uuid, starts_at = v_start, ends_at = v_start + make_interval(mins => v_min),
             note = nullif(p->>'note',''), updated_at = now()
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

create or replace function public.set_appointment_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare a appointments%rowtype;
begin
  select * into a from appointments where id = p_id for update;
  if not found or not can_see_branch(a.tenant_id, a.branch_id) then raise exception 'not found' using errcode = '42501'; end if;
  perform _require(a.tenant_id, 'sale.create', null, null);
  if p_status not in ('confirmed','arrived','in_service','no_show','cancelled','booked') then raise exception 'unknown status' using errcode = 'ZT422'; end if;
  if a.status = 'completed' then raise exception 'this appointment is already paid' using errcode = 'ZT422'; end if;
  update appointments set status = p_status, updated_at = now() where id = p_id;
end $$;

-- free start times for a staff member (or anyone) on a day, in the branch's local time
create or replace function public._free_slots(p_branch uuid, p_minutes int, p_day date, p_staff uuid default null, p_step int default 15)
returns table(staff_id uuid, starts_at timestamptz)
language sql stable security definer set search_path = public as $$
  with b as (select id, tenant_id, timezone from branches where id = p_branch),
  hrs as (
    select h.user_id, h.start_time, h.end_time from staff_hours h join b on b.id = h.branch_id
      join memberships m on m.tenant_id = h.tenant_id and m.user_id = h.user_id and m.is_active and m.bookable
     where h.weekday = extract(isodow from p_day)::int and (p_staff is null or h.user_id = p_staff)),
  cand as (
    select hrs.user_id, (t at time zone b.timezone) as s
      from hrs cross join b
      cross join generate_series(p_day + hrs.start_time, p_day + hrs.end_time - make_interval(mins => p_minutes), make_interval(mins => p_step)) t)
  select c.user_id, c.s from cand c
   where c.s > now()
     and not exists (select 1 from appointments a where a.staff_id = c.user_id and a.status not in ('cancelled','no_show')
                       and tstzrange(a.starts_at, a.ends_at) && tstzrange(c.s, c.s + make_interval(mins => p_minutes)))
   order by c.s, c.user_id;
$$;

-- ---- the public booking page (no sign-in)
create or replace function public.booking_info(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'business', t.name, 'business_ar', t.name_ar, 'logo_url', t.logo_url, 'brand_color', t.brand_color,
    'currency', t.currency, 'decimals', t.currency_decimals,
    'branches', (select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'name_ar', b.name_ar, 'address', b.address, 'timezone', b.timezone) order by b.code) from branches b where b.tenant_id = t.id and b.is_active),
    'services', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'name_ar', i.name_ar, 'duration_min', i.duration_min, 'price', i.price, 'image_url', i.image_url) order by i.name), '[]')
                   from items i where i.tenant_id = t.id and i.item_type = 'service' and i.is_active),
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', m.user_id, 'name', m.display_name, 'color', m.color) order by m.display_name), '[]')
                from memberships m where m.tenant_id = t.id and m.is_active and m.bookable))
  from tenants t where t.booking_slug = lower(p_slug) and has_feature(t.id, 'appointments') and coalesce((t.settings->>'booking_online')::boolean, false);
$$;

create or replace function public.booking_slots(p_slug text, p_branch uuid, p_services uuid[], p_day date, p_staff uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid; v_min int;
begin
  select id into v_tenant from tenants where booking_slug = lower(p_slug) and has_feature(id, 'appointments') and coalesce((settings->>'booking_online')::boolean, false);
  if v_tenant is null or not exists (select 1 from branches where id = p_branch and tenant_id = v_tenant) then raise exception 'booking page not found' using errcode = '42501'; end if;
  if p_day > current_date + 60 then return '[]'; end if;
  select sum(duration_min) into v_min from items where tenant_id = v_tenant and item_type = 'service' and is_active and id = any(p_services);
  if v_min is null then return '[]'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('staff_id', staff_id, 'starts_at', starts_at)) from _free_slots(p_branch, v_min, p_day, p_staff)), '[]');
end $$;

-- p = { branch_id, service_ids, staff_id, starts_at, name, phone, note }; at most 3 online bookings per phone per day
create or replace function public.book_online(p_slug text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_tenant uuid; v_id uuid; v_phone text := regexp_replace(coalesce(p->>'phone',''), '[^0-9+]', '', 'g'); v_min int;
begin
  select id into v_tenant from tenants where booking_slug = lower(p_slug) and has_feature(id, 'appointments') and coalesce((settings->>'booking_online')::boolean, false);
  if v_tenant is null then raise exception 'booking page not found' using errcode = '42501'; end if;
  if length(v_phone) < 7 or coalesce(trim(p->>'name'), '') = '' then raise exception 'enter your name and phone number' using errcode = 'ZT422'; end if;
  if (select count(*) from appointments a join customers c on c.id = a.customer_id
       where a.tenant_id = v_tenant and c.phone = v_phone and a.source = 'online' and a.created_at > now() - interval '1 day') >= 3 then
    raise exception 'too many bookings from this number today; please call the shop' using errcode = 'ZT422'; end if;
  select sum(duration_min) into v_min from items where tenant_id = v_tenant and item_type = 'service' and is_active and id in (select jsonb_array_elements_text(p->'service_ids')::uuid);
  if not exists (select 1 from _free_slots((p->>'branch_id')::uuid, coalesce(v_min, 0), ((p->>'starts_at')::timestamptz at time zone (select timezone from branches where id = (p->>'branch_id')::uuid))::date, (p->>'staff_id')::uuid, 5)
                  where starts_at = (p->>'starts_at')::timestamptz) then
    raise exception 'This time was just taken. Please choose another.' using errcode = 'ZT422', hint = 'slot_taken'; end if;
  perform set_config('zt.online_booking', 'on', true);
  v_id := save_appointment(p || jsonb_build_object('customer', jsonb_build_object('name', trim(p->>'name'), 'phone', v_phone)));
  perform set_config('zt.online_booking', 'off', true);
  perform _emit(v_tenant, 'appointment.booked', jsonb_build_object('appointment_id', v_id, 'starts_at', p->>'starts_at', 'name', trim(p->>'name'), 'phone', v_phone, 'source', 'online'));
  return jsonb_build_object('id', v_id, 'starts_at', p->>'starts_at');
end $$;

insert into public.event_types values
  ('appointment.booked','Appointment booked online','حجز موعد أونلاين',8),
  ('job.ready','Job or pre-order ready','الطلب أو التذكرة جاهزة',9)
on conflict do nothing;

-- ================================================================ commissions
-- rate: the item's own %, else the staff member's %; base: the line's net amount (excl. VAT, after discounts)
create or replace view public.v_commissions with (security_invoker = true) as
select s.tenant_id, s.branch_id, (s.created_at at time zone b.timezone)::date as day, l.staff_id, m.display_name as staff_name,
       l.name as item, case when s.doc_type = 'credit_note' then -l.net_amount else l.net_amount end as net,
       coalesce(i.commission_pct, m.commission_pct, 0) as pct,
       round(case when s.doc_type = 'credit_note' then -l.net_amount else l.net_amount end * coalesce(i.commission_pct, m.commission_pct, 0) / 100)::bigint as commission
  from public.sale_lines l join public.sales s on s.id = l.sale_id join public.branches b on b.id = s.branch_id
  left join public.items i on i.id = l.item_id
  left join public.sale_lines o on o.id = l.original_line_id
  left join public.memberships m on m.tenant_id = s.tenant_id and m.user_id = coalesce(l.staff_id, o.staff_id)
 where coalesce(l.staff_id, o.staff_id) is not null;
grant select on public.v_commissions to authenticated;

-- ================================================================ packages & memberships
-- the package is sold as an item (item_type 'package'); its definition says what it covers
create table public.package_defs (
  item_id       uuid primary key references public.items(id) on delete cascade,
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  kind          text not null default 'sessions' check (kind in ('sessions','unlimited')),
  sessions      integer check (sessions between 1 and 1000),
  validity_days integer not null default 365 check (validity_days between 1 and 3660),
  covers        uuid[]                                       -- service items covered; null = any service
);
create table public.customer_packages (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  customer_id    uuid not null references public.customers(id),
  item_id        uuid not null references public.items(id),
  name           text not null,
  kind           text not null,
  sessions_total integer,
  sessions_used  integer not null default 0,
  price_paid     bigint not null,             -- deferred revenue released session by session
  released       bigint not null default 0,
  covers         uuid[],
  sale_id        uuid references public.sales(id),
  starts_on      date not null default current_date,
  expires_on     date not null,
  status         text not null default 'active' check (status in ('active','used','expired','frozen','refunded')),
  created_at     timestamptz not null default now(),
  check (sessions_total is null or sessions_used <= sessions_total)
);
create index on public.customer_packages(customer_id) where status = 'active';
create table public.package_uses (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  package_id  uuid not null references public.customer_packages(id),
  sale_id     uuid references public.sales(id),
  sessions    integer not null,
  amount      bigint not null,
  used_at     timestamptz not null default now(),
  used_by     uuid
);
alter table public.package_defs enable row level security;
alter table public.customer_packages enable row level security;
alter table public.package_uses enable row level security;
create policy pd_read on public.package_defs for select to authenticated using (public.is_member(tenant_id));
create policy pd_write on public.package_defs for all to authenticated using (public.has_perm(tenant_id, 'catalog.manage')) with check (public.has_perm(tenant_id, 'catalog.manage'));
create policy cp_read on public.customer_packages for select to authenticated using (public.is_member(tenant_id));
create policy pu_read on public.package_uses for select to authenticated using (public.is_member(tenant_id));
revoke insert, update, delete on public.customer_packages, public.package_uses from authenticated;
create trigger package_defs_gate before insert on public.package_defs for each row execute function public.module_gate('memberships');

-- value released per session: the price split evenly, the last session takes the remainder
create or replace function public.package_session_value(p_id uuid, p_sessions int) returns bigint
language sql stable security definer set search_path = public as $$
  select case when c.kind = 'unlimited' then 0
              when c.sessions_used + p_sessions >= c.sessions_total then c.price_paid - c.released
              else (c.price_paid / c.sessions_total) * p_sessions end
    from customer_packages c where c.id = p_id;
$$;

-- unlimited memberships (gym, car wash): record a visit
create or replace function public.use_membership(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c customer_packages%rowtype;
begin
  select * into c from customer_packages where id = p_id for update;
  if not found or not is_member(c.tenant_id) then raise exception 'not found' using errcode = '42501'; end if;
  perform _require(c.tenant_id, 'sale.create', null, null);
  if c.status <> 'active' or c.expires_on < current_date then raise exception 'this membership is not active' using errcode = 'ZT422'; end if;
  if c.kind <> 'unlimited' then raise exception 'use sessions at checkout' using errcode = 'ZT422'; end if;
  insert into package_uses(tenant_id, package_id, sessions, amount, used_by) values (c.tenant_id, c.id, 1, 0, auth.uid());
  return jsonb_build_object('visits', (select count(*) from package_uses where package_id = c.id), 'expires_on', c.expires_on);
end $$;

-- expiry: unused value becomes revenue (breakage); run daily (pg_cron) or on demand
create or replace function public.expire_packages(p_tenant uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare c customer_packages%rowtype; n int := 0; v bigint;
begin
  if auth.uid() is not null and not has_perm(p_tenant, 'finance.view') then raise exception 'not allowed' using errcode = '42501'; end if;
  for c in select * from customer_packages where tenant_id = p_tenant and status = 'active' and expires_on < current_date for update loop
    v := c.price_paid - c.released;
    update customer_packages set status = 'expired', released = price_paid where id = c.id;
    if v > 0 then
      perform _post(c.tenant_id, (select branch_id from sales where id = c.sale_id), 'package_expiry', c.id, c.name, jsonb_build_array(
        jsonb_build_object('key','deferred_revenue','debit', v), jsonb_build_object('key','sales','credit', v)));
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

insert into public.coa_template(system_key, code, name_en, name_ar, type, section) values
  ('deferred_revenue', '2250', 'Prepaid packages (deferred revenue)', 'باقات مدفوعة مقدماً (إيراد مؤجل)', 'liability', 'current_liability'),
  ('customer_deposits', '2260', 'Customer deposits', 'عربون العملاء', 'liability', 'current_liability'),
  ('exp_loyalty', '6450', 'Loyalty rewards', 'مكافآت الولاء', 'expense', 'operating_expense')
on conflict (system_key) do nothing;
insert into public.accounts(tenant_id, code, name_en, name_ar, type, system_key)
select t.id, c.code, c.name_en, c.name_ar, c.type, c.system_key from public.tenants t cross join public.coa_template c
 where c.system_key in ('deferred_revenue','customer_deposits','exp_loyalty')
on conflict do nothing;

grant execute on function public.save_appointment(jsonb), public.set_appointment_status(uuid, text), public.use_membership(uuid),
  public.expire_packages(uuid), public.package_session_value(uuid, int) to authenticated;
grant execute on function public.booking_info(text), public.booking_slots(text, uuid, uuid[], date, uuid), public.book_online(text, jsonb) to anon, authenticated;
revoke execute on function public._free_slots(uuid, int, date, uuid, int) from public, anon, authenticated;


-- ===================================================== 20261118000014_operations_checkout.sql
-- Z Trust · phase D: job cards & pre-orders with deposits, tables & open orders, loyalty points
-- and the checkout (complete_sale v4) that ties phases B–D together.

-- ================================================================ payments can belong to a job/pre-order deposit
alter table public.payments alter column sale_id drop not null;
alter table public.payments add column work_order_id uuid;
alter table public.payments add constraint payments_owner check (sale_id is not null or work_order_id is not null);

create or replace function public._tender_account(p_tender public.tender_type) returns text
language sql immutable as $$
  select case p_tender::text
    when 'cash' then 'cash' when 'card' then 'card_clearing' when 'bank_transfer' then 'bank' when 'store_credit' then 'store_credit'
    when 'on_account' then 'ar' when 'payment_link' then 'ar' when 'platform' then 'platform_clearing'
    when 'package' then 'deferred_revenue' when 'deposit' then 'customer_deposits' when 'loyalty' then 'exp_loyalty'
    else 'other_clearing' end;
$$;

-- ================================================================ job cards & pre-orders
create table public.work_orders (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  branch_id    uuid not null references public.branches(id),
  kind         text not null check (kind in ('job','preorder')),
  number       text not null,
  customer_id  uuid references public.customers(id),
  status       text not null default 'received' check (status in ('received','in_progress','ready','collected','cancelled')),
  due_at       timestamptz,
  reference    text,          -- plate number, device + IMEI, cake message…
  tags         text,          -- laundry tag numbers
  note         text,
  lines        jsonb not null default '[]',   -- [{item_id, name, qty, unit_price, note}]
  total        bigint not null default 0,      -- estimate from the lines (gross)
  deposit_paid bigint not null default 0,
  deposit_used bigint not null default 0,
  sale_id      uuid references public.sales(id),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  ready_at     timestamptz,
  collected_at timestamptz,
  unique (tenant_id, number)
);
create index on public.work_orders(branch_id, status, due_at);
alter table public.payments add constraint payments_work_order_fk foreign key (work_order_id) references public.work_orders(id);
create table public.work_order_seq (
  tenant_id uuid not null, branch_id uuid not null, kind text not null, next_no bigint not null,
  primary key (tenant_id, branch_id, kind)
);
alter table public.work_orders enable row level security;
alter table public.work_order_seq enable row level security;
create policy wo_read on public.work_orders for select to authenticated using (public.can_see_branch(tenant_id, branch_id));
revoke insert, update, delete on public.work_orders, public.work_order_seq from authenticated;

-- p = { id?, branch_id, kind, customer_id?, due_at?, reference?, tags?, note?, lines:[{item_id, qty, note}] }
create or replace function public.save_work_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_branch uuid := (p->>'branch_id')::uuid; v_tenant uuid; v_id uuid := nullif(p->>'id','')::uuid; v_kind text := coalesce(p->>'kind','job');
  v_lines jsonb := '[]'; l jsonb; it items%rowtype; v_total bigint := 0; v_no bigint; v_number text;
begin
  select tenant_id into v_tenant from branches where id = v_branch;
  if v_tenant is null or not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(v_tenant, 'sale.create', null, null);
  perform _require_feature(v_tenant, case when v_kind = 'job' then 'job_cards' else 'preorders' end);
  for l in select * from jsonb_array_elements(coalesce(p->'lines','[]')) loop
    select * into it from items where id = (l->>'item_id')::uuid and tenant_id = v_tenant;
    if not found or it.is_template or it.item_type = 'ingredient' then raise exception 'unknown item' using errcode = 'ZT422'; end if;
    if coalesce((l->>'qty')::numeric, 0) <= 0 then raise exception 'quantity must be positive' using errcode = 'ZT422'; end if;
    v_lines := v_lines || jsonb_build_object('item_id', it.id, 'name', it.name, 'name_ar', it.name_ar, 'qty', (l->>'qty')::numeric,
                                             'unit_price', it.price, 'note', nullif(l->>'note',''));
    v_total := v_total + round((l->>'qty')::numeric * it.price)::bigint;
  end loop;
  if jsonb_array_length(v_lines) = 0 then raise exception 'add at least one item' using errcode = 'ZT422'; end if;
  if v_kind = 'preorder' and nullif(p->>'due_at','') is null then raise exception 'choose the date and time for the pre-order' using errcode = 'ZT422'; end if;
  if v_id is null then
    insert into work_order_seq values (v_tenant, v_branch, v_kind, 2)
    on conflict (tenant_id, branch_id, kind) do update set next_no = work_order_seq.next_no + 1 returning next_no - 1 into v_no;
    v_number := (select code from branches where id = v_branch) || '-' || case v_kind when 'job' then 'JOB' else 'PRE' end || '-' || lpad(v_no::text, 5, '0');
    insert into work_orders(tenant_id, branch_id, kind, number, customer_id, due_at, reference, tags, note, lines, total, created_by)
    values (v_tenant, v_branch, v_kind, v_number, nullif(p->>'customer_id','')::uuid, nullif(p->>'due_at','')::timestamptz,
            nullif(p->>'reference',''), nullif(p->>'tags',''), nullif(p->>'note',''), v_lines, v_total, auth.uid())
    returning id into v_id;
  else
    update work_orders set customer_id = nullif(p->>'customer_id','')::uuid, due_at = nullif(p->>'due_at','')::timestamptz,
           reference = nullif(p->>'reference',''), tags = nullif(p->>'tags',''), note = nullif(p->>'note',''), lines = v_lines, total = v_total
     where id = v_id and tenant_id = v_tenant and status in ('received','in_progress','ready');
    if not found then raise exception 'this order can no longer be changed' using errcode = 'ZT422'; end if;
  end if;
  return (select to_jsonb(w) from work_orders w where id = v_id);
end $$;

create or replace function public.set_work_order_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare w work_orders%rowtype;
begin
  select * into w from work_orders where id = p_id for update;
  if not found or not can_see_branch(w.tenant_id, w.branch_id) then raise exception 'not found' using errcode = '42501'; end if;
  perform _require(w.tenant_id, 'sale.create', null, null);
  if p_status not in ('received','in_progress','ready','cancelled') then raise exception 'unknown status' using errcode = 'ZT422'; end if;
  if w.status in ('collected','cancelled') then raise exception 'this order is closed' using errcode = 'ZT422'; end if;
  if p_status = 'cancelled' and w.deposit_paid > w.deposit_used then raise exception 'refund the deposit first' using errcode = 'ZT422'; end if;
  update work_orders set status = p_status, ready_at = case when p_status = 'ready' then now() else ready_at end where id = p_id;
  if p_status = 'ready' and w.status <> 'ready' then
    perform _emit(w.tenant_id, 'job.ready', jsonb_build_object('id', w.id, 'number', w.number, 'kind', w.kind, 'branch_id', w.branch_id,
      'customer', (select jsonb_build_object('name', c.name, 'phone', c.phone) from customers c where c.id = w.customer_id),
      'reference', w.reference, 'balance_due', greatest(w.total - (w.deposit_paid - w.deposit_used), 0)));
  end if;
end $$;

-- deposit on a job or pre-order: cash in the drawer, a liability until the order is collected
create or replace function public.take_deposit(p_order uuid, p_tender public.tender_type, p_amount bigint, p_reference text default null, p_shift uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w work_orders%rowtype;
begin
  select * into w from work_orders where id = p_order for update;
  if not found or not can_see_branch(w.tenant_id, w.branch_id) then raise exception 'not found' using errcode = '42501'; end if;
  perform _require(w.tenant_id, 'payments.receive', null, null);
  if w.status in ('collected','cancelled') then raise exception 'this order is closed' using errcode = 'ZT422'; end if;
  if p_tender not in ('cash','card','bank_transfer','other') then raise exception 'take deposits in cash, card or transfer' using errcode = 'ZT422'; end if;
  if p_amount <= 0 then raise exception 'enter an amount' using errcode = 'ZT422'; end if;
  if p_shift is not null and not exists (select 1 from shifts where id = p_shift and closed_at is null) then p_shift := null; end if;
  insert into payments(tenant_id, work_order_id, tender, amount, reference, status, shift_id, created_by)
  values (w.tenant_id, w.id, p_tender, p_amount, p_reference, 'captured', p_shift, auth.uid());
  update work_orders set deposit_paid = deposit_paid + p_amount where id = w.id;
  perform _post(w.tenant_id, w.branch_id, 'deposit', w.id, w.number, jsonb_build_array(
    jsonb_build_object('key', _tender_account(p_tender), 'debit', p_amount),
    jsonb_build_object('key', 'customer_deposits', 'credit', p_amount, 'customer_id', w.customer_id)));
  return (select to_jsonb(x) from work_orders x where id = w.id);
end $$;

create or replace function public.refund_deposit(p_order uuid, p_tender public.tender_type, p_reason text, p_shift uuid default null, p_approver_pin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w work_orders%rowtype; v bigint; v_appr uuid;
begin
  select * into w from work_orders where id = p_order for update;
  if not found or not can_see_branch(w.tenant_id, w.branch_id) then raise exception 'not found' using errcode = '42501'; end if;
  v := w.deposit_paid - w.deposit_used;
  if v <= 0 then raise exception 'no deposit to refund' using errcode = 'ZT422'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'a reason is required' using errcode = 'ZT422'; end if;
  v_appr := _require(w.tenant_id, 'sale.refund', v, p_approver_pin);
  if p_shift is not null and not exists (select 1 from shifts where id = p_shift and closed_at is null) then p_shift := null; end if;
  insert into payments(tenant_id, work_order_id, tender, amount, reference, status, shift_id, created_by)
  values (w.tenant_id, w.id, p_tender, -v, p_reason, 'captured', p_shift, auth.uid());
  update work_orders set deposit_paid = deposit_used where id = w.id;
  perform _post(w.tenant_id, w.branch_id, 'deposit_refund', w.id, w.number, jsonb_build_array(
    jsonb_build_object('key', 'customer_deposits', 'debit', v, 'customer_id', w.customer_id),
    jsonb_build_object('key', _tender_account(p_tender), 'credit', v)));
  perform _audit(w.tenant_id, w.branch_id, 'deposit.refund', 'work_order', w.id, v, p_reason, v_appr, '{}');
  return (select to_jsonb(x) from work_orders x where id = w.id);
end $$;

-- ================================================================ tables & open orders (dine-in, pay later)
create table public.dining_tables (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  area      text not null default 'Main',
  name      text not null,
  seats     integer not null default 4 check (seats between 1 and 50),
  x         integer not null default 0,
  y         integer not null default 0,
  shape     text not null default 'square' check (shape in ('square','round','long')),
  is_active boolean not null default true,
  unique (branch_id, name)
);
create table public.open_orders (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  branch_id  uuid not null references public.branches(id),
  table_id   uuid references public.dining_tables(id),
  label      text not null,
  guests     integer,
  customer_id uuid references public.customers(id),
  lines      jsonb not null default '[]',   -- [{key, item_id, name, qty, unit_price, modifiers, note, fired}]
  status     text not null default 'open' check (status in ('open','closed','void')),
  opened_by  uuid,
  opened_at  timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at  timestamptz,
  sale_ids   uuid[] not null default '{}'
);
create unique index open_orders_one_per_table on public.open_orders(table_id) where status = 'open' and table_id is not null;
alter table public.kitchen_tickets add column open_order_id uuid references public.open_orders(id);
alter table public.dining_tables enable row level security;
alter table public.open_orders enable row level security;
create policy dt_read on public.dining_tables for select to authenticated using (public.is_member(tenant_id));
create policy dt_write on public.dining_tables for all to authenticated using (public.has_perm(tenant_id, 'settings.manage')) with check (public.has_perm(tenant_id, 'settings.manage'));
create policy oo_read on public.open_orders for select to authenticated using (public.can_see_branch(tenant_id, branch_id));
revoke insert, update, delete on public.open_orders from authenticated;
create trigger dining_tables_gate before insert on public.dining_tables for each row execute function public.module_gate('tables');

-- kitchen tickets from a list of lines (open orders); routing by category station as for sales
create or replace function public._kitchen_from_lines(p_tenant uuid, p_branch uuid, p_order uuid, p_ref text, p_type text, p_table text, p_lines jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare r record; v_default uuid; v_ticket uuid; n int := 0;
begin
  if not has_feature(p_tenant, 'kitchen') or jsonb_array_length(p_lines) = 0 then return 0; end if;
  select id into v_default from kitchen_stations where branch_id = p_branch and is_active order by is_default desc, sort, name limit 1;
  if v_default is null then return 0; end if;
  for r in
    select coalesce(ks.id, v_default) as station_id,
           jsonb_agg(jsonb_build_object('name', x->>'name', 'name_ar', i.name_ar, 'qty', (x->>'qty')::numeric, 'note', x->>'note') order by x->>'name') as items
      from jsonb_array_elements(p_lines) x
      left join items i on i.id = (x->>'item_id')::uuid
      left join categories c on c.id = i.category_id
      left join kitchen_stations ks on ks.id = c.station_id and ks.is_active and ks.branch_id = p_branch
     group by 1
  loop
    insert into kitchen_tickets(tenant_id, branch_id, station_id, open_order_id, order_ref, order_type, table_no)
    values (p_tenant, p_branch, r.station_id, p_order, p_ref, p_type, p_table) returning id into v_ticket;
    insert into kitchen_ticket_items(tenant_id, ticket_id, name, name_ar, qty, note)
    select p_tenant, v_ticket, x->>'name', x->>'name_ar', (x->>'qty')::numeric, x->>'note' from jsonb_array_elements(r.items) x;
    n := n + 1;
  end loop;
  return n;
end $$;

-- price a line with its add-ons the same way as checkout: [{key?, item_id, qty, modifiers:[option ids], note}] → names and prices
create or replace function public._price_lines(p_tenant uuid, p_lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l jsonb; it items%rowtype; v_out jsonb := '[]'; v_mods jsonb; v_add bigint; v_names text;
begin
  for l in select * from jsonb_array_elements(coalesce(p_lines,'[]')) loop
    select * into it from items where id = (l->>'item_id')::uuid and tenant_id = p_tenant;
    if not found or it.is_template or it.item_type = 'ingredient' then raise exception 'unknown item' using errcode = 'ZT422'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('option_id', o.id, 'name', o.name, 'name_ar', o.name_ar, 'price', o.price) order by g.sort, o.sort), '[]'),
           coalesce(sum(o.price), 0), string_agg(o.name, ', ' order by g.sort, o.sort)
      into v_mods, v_add, v_names
      from modifier_options o join modifier_groups g on g.id = o.group_id
     where o.tenant_id = p_tenant and o.is_active and o.id in (select jsonb_array_elements_text((case when jsonb_typeof(l->'modifiers') = 'array' then l->'modifiers' else '[]'::jsonb end))::uuid);
    v_out := v_out || jsonb_build_object('key', coalesce(l->>'key', gen_random_uuid()::text), 'item_id', it.id,
      'name', it.name || coalesce(' (' || v_names || ')', ''), 'qty', (l->>'qty')::numeric, 'unit_price', it.price + v_add,
      'modifiers', (select coalesce(jsonb_agg(x->'option_id'), '[]') from jsonb_array_elements(v_mods) x), 'modifier_names', v_names,
      'note', nullif(l->>'note',''), 'fired', coalesce((l->>'fired')::boolean, false), 'staff_id', l->'staff_id');
  end loop;
  return v_out;
end $$;

-- p = { id?, branch_id, table_id?, label?, guests?, customer_id?, lines:[...], fire?: boolean, approver_pin? }
-- lines already sent to the kitchen keep their quantities unless an approver allows a void
create or replace function public.save_open_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_branch uuid := (p->>'branch_id')::uuid; v_tenant uuid; o open_orders%rowtype; v_lines jsonb; v_old jsonb; f jsonb; v_new jsonb;
  v_voided numeric := 0; v_fire jsonb; v_label text; v_tablename text;
begin
  select tenant_id into v_tenant from branches where id = v_branch;
  if v_tenant is null or not can_see_branch(v_tenant, v_branch) then raise exception 'branch not allowed' using errcode = '42501'; end if;
  perform _require(v_tenant, 'sale.create', null, null);
  perform _require_feature(v_tenant, 'tables');
  v_lines := _price_lines(v_tenant, p->'lines');
  if nullif(p->>'id','') is not null then
    select * into o from open_orders where id = (p->>'id')::uuid and tenant_id = v_tenant for update;
    if not found or o.status <> 'open' then raise exception 'this order is closed' using errcode = 'ZT422'; end if;
    -- fired lines: keep "fired"; reducing them is a void that needs approval
    for f in select * from jsonb_array_elements(o.lines) where (value->>'fired')::boolean loop
      select x into v_new from jsonb_array_elements(v_lines) x where x->>'key' = f->>'key';
      v_voided := v_voided + greatest((f->>'qty')::numeric - coalesce((v_new->>'qty')::numeric, 0), 0);
    end loop;
    if v_voided > 0 then perform _require(v_tenant, 'sale.cancel', null, p->>'approver_pin'); end if;
    select coalesce(jsonb_agg(case when exists (select 1 from jsonb_array_elements(o.lines) f2 where f2->>'key' = x->>'key' and (f2->>'fired')::boolean)
                                   then x || '{"fired": true}' else x end), '[]') into v_lines from jsonb_array_elements(v_lines) x;
  end if;
  select name into v_tablename from dining_tables where id = nullif(p->>'table_id','')::uuid and branch_id = v_branch;
  v_label := coalesce(nullif(p->>'label',''), v_tablename, o.label, 'Tab');
  if o.id is null then
    begin
      insert into open_orders(tenant_id, branch_id, table_id, label, guests, customer_id, lines, opened_by)
      values (v_tenant, v_branch, nullif(p->>'table_id','')::uuid, v_label, nullif(p->>'guests','')::int, nullif(p->>'customer_id','')::uuid, v_lines, auth.uid())
      returning * into o;
    exception when unique_violation then raise exception 'This table already has an open order' using errcode = 'ZT422'; end;
  else
    update open_orders set table_id = nullif(p->>'table_id','')::uuid, label = v_label, guests = nullif(p->>'guests','')::int,
           customer_id = nullif(p->>'customer_id','')::uuid, lines = v_lines, updated_at = now() where id = o.id returning * into o;
  end if;
  if coalesce((p->>'fire')::boolean, false) then
    select coalesce(jsonb_agg(x), '[]') into v_fire from jsonb_array_elements(o.lines) x where not coalesce((x->>'fired')::boolean, false);
    perform _kitchen_from_lines(v_tenant, v_branch, o.id, o.label, 'dine_in', v_tablename, v_fire);
    update open_orders set lines = (select jsonb_agg(x || '{"fired": true}') from jsonb_array_elements(lines) x) where id = o.id returning * into o;
  end if;
  return to_jsonb(o);
end $$;

create or replace function public.void_open_order(p_id uuid, p_reason text, p_approver_pin text default null) returns void
language plpgsql security definer set search_path = public as $$
declare o open_orders%rowtype; v_appr uuid;
begin
  select * into o from open_orders where id = p_id for update;
  if not found or not can_see_branch(o.tenant_id, o.branch_id) or o.status <> 'open' then raise exception 'not found' using errcode = '42501'; end if;
  if exists (select 1 from jsonb_array_elements(o.lines) x where (x->>'fired')::boolean) then
    v_appr := _require(o.tenant_id, 'sale.cancel', null, p_approver_pin);
  end if;
  update open_orders set status = 'void', closed_at = now() where id = p_id;
  update kitchen_tickets set status = 'cancelled' where open_order_id = p_id and status in ('new','preparing');
  perform _audit(o.tenant_id, o.branch_id, 'open_order.void', 'open_order', o.id, null, p_reason, v_appr, jsonb_build_object('label', o.label));
end $$;

-- ================================================================ loyalty points
create table public.loyalty_ledger (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null references public.customers(id),
  sale_id     uuid references public.sales(id),
  points      integer not null,
  kind        text not null check (kind in ('earn','redeem','reverse','adjust')),
  note        text,
  created_by  uuid,
  created_at  timestamptz not null default now()
);
create index on public.loyalty_ledger(customer_id);
alter table public.loyalty_ledger enable row level security;
create policy ll_read on public.loyalty_ledger for select to authenticated using (public.is_member(tenant_id));
revoke insert, update, delete on public.loyalty_ledger from authenticated;
create trigger loyalty_ledger_immutable before update or delete on public.loyalty_ledger for each row execute function public.forbid_change();

create or replace function public.customer_points(p_customer uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce(sum(points), 0)::int from loyalty_ledger where customer_id = p_customer;
$$;

-- refunds take back the points the refunded share earned
create or replace function public.loyalty_on_refund() returns trigger language plpgsql security definer set search_path = public as $$
declare o sales%rowtype; v_earned int; v_back int;
begin
  if new.doc_type <> 'credit_note' or new.original_sale_id is null then return null; end if;
  select * into o from sales where id = new.original_sale_id;
  select coalesce(sum(points), 0) into v_earned from loyalty_ledger where sale_id = o.id and kind = 'earn';
  if v_earned <= 0 or o.customer_id is null or o.total = 0 then return null; end if;
  v_back := floor(v_earned * new.total::numeric / o.total);
  if v_back > 0 then
    insert into loyalty_ledger(tenant_id, customer_id, sale_id, points, kind, note) values (new.tenant_id, o.customer_id, new.id, -v_back, 'reverse', new.number);
  end if;
  return null;
end $$;
create constraint trigger sales_loyalty_refund after insert on public.sales deferrable initially deferred for each row execute function public.loyalty_on_refund();

-- ================================================================ checkout v4
-- p.lines[]: { item_id, qty, unit_price?, discount?, note?, modifiers?:[option ids], staff_id?, promo_discount?, customer_package_id? }
-- p: coupon?, appointment_id?, work_order_id?, open_order_id?, open_order_keys?:[keys paid now]
-- Server-side tenders (not sent by the POS): 'package' (sessions used from a customer package) and 'deposit' (earlier deposit).
create or replace function public.complete_sale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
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
              'gross', round((l->>'qty')::numeric * coalesce((l->>'unit_price')::bigint, coalesce(it.price, 0) + v_mod_add)));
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
    v_list_price := coalesce(it.price, 0) + v_mod_add;
    v_price := coalesce((l->>'unit_price')::bigint, v_list_price);
    v_disc  := coalesce((l->>'discount')::bigint, 0);
    if v_price < 0 or v_disc < 0 then raise exception 'negative price or discount'; end if;
    -- promotion: what the POS claims, capped at what the rules allow for this line
    v_promo := least(greatest(coalesce((l->>'promo_discount')::bigint, 0), 0),
                     coalesce((select (x->>'discount')::bigint from jsonb_array_elements(v_allow) x where (x->>'idx')::int = v_idx), 0));
    v_rate  := coalesce(it.tax_rate, t.vat_rate);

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
    if it.id is not null and (v_track or it.item_type = 'recipe' or v_mod_cost > 0) then v_cogs := v_cogs + round(v_qty * v_ucost)::bigint; end if;
    if nullif(l->>'staff_id','') is not null and not exists (select 1 from memberships where tenant_id = t.id and user_id = (l->>'staff_id')::uuid) then
      raise exception 'unknown staff member'; end if;
    v_lines := v_lines || jsonb_build_object('item_id', it.id, 'item_type', it.item_type,
      'name', coalesce(nullif(l->>'name',''), it.name, 'Item') || coalesce(' (' || v_mod_names || ')', ''),
      'qty', v_qty, 'unit_price', v_price, 'discount', v_disc + v_pkg_disc, 'tax_rate', v_rate, 'net', v_net, 'tax', v_tax,
      'total', v_total_line, 'unit_cost', v_ucost, 'track', v_track, 'note', nullif(l->>'note',''), 'modifiers', case when jsonb_array_length(v_mods) > 0 then v_mods end,
      'staff_id', nullif(l->>'staff_id',''), 'promo_id', case when v_promo > 0 then (select x->>'promo_id' from jsonb_array_elements(v_allow) x where (x->>'idx')::int = v_idx) end,
      'promo_discount', v_promo, 'customer_package_id', cp.id, 'pkg_value', v_pkg_value);
  end loop;

  -- ---- manual discount / price override approval (promotions and package sessions need none)
  if v_manual > 0 then
    v_appr := _require(t.id, 'sale.discount', round(v_manual * 100.0 / nullif(v_list,0), 2), p->>'approver_pin');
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
    if v_tender in ('on_account','payment_link','store_credit','loyalty') and v_customer is null then
      raise exception 'choose a customer for % payments', v_tender; end if;
    if v_tender = 'on_account' then v_credit_use := v_credit_use + v_amt; end if;
    if v_tender = 'store_credit' then v_sc_use := v_sc_use + v_amt; end if;
    if v_tender = 'loyalty' then v_loyalty := v_loyalty + v_amt; end if;
    v_tender_list := v_tender_list || jsonb_build_object('tender', v_tender, 'amount', v_amt, 'reference', pay->>'reference');
  end loop;
  if v_paysum + v_pkg_total + v_dep <> v_total then
    raise exception 'payments (%) must equal the total (%)', v_paysum, v_total - v_pkg_total - v_dep using errcode = 'ZT422'; end if;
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
            nullif(l->>'promo_id','')::uuid, (l->>'promo_discount')::bigint, nullif(l->>'customer_package_id','')::uuid);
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
  end loop;

  for pay in select * from jsonb_array_elements(v_tender_list) loop
    v_tender := (pay->>'tender')::tender_type; v_amt := (pay->>'amount')::bigint;
    insert into payments(tenant_id, sale_id, tender, amount, reference, status, shift_id, created_by)
    values (t.id, v_sale, v_tender, v_amt, nullif(pay->>'reference',''),
            case when v_tender = 'payment_link' then 'pending' else 'captured' end, v_shift, auth.uid())
    returning id into v_pid;
    if v_tender = 'payment_link' then insert into payment_links(tenant_id, sale_id, payment_id, amount) values (t.id, v_sale, v_pid, v_amt); end if;
    if v_tender not in ('on_account','payment_link') then v_captured := v_captured + v_amt; end if;
    v_je := v_je || jsonb_build_object('key', _tender_account(v_tender), 'debit', v_amt,
              'customer_id', case when v_tender in ('on_account','payment_link','store_credit','deposit') then v_customer end);
  end loop;
  update sales set paid_total = v_captured where id = v_sale;

  v_je := v_je || jsonb_build_array(
    jsonb_build_object('key','sales','credit', v_sub - v_sub_deferred),
    jsonb_build_object('key','deferred_revenue','credit', v_sub_deferred),
    jsonb_build_object('key','vat_payable','credit', v_taxsum),
    jsonb_build_object('key','cogs','debit', v_cogs),
    jsonb_build_object('key','inventory','credit', v_cogs));
  perform _post(t.id, v_branch, 'sale', v_sale, v_number, v_je);

  if v_manual > 0 then
    perform _audit(t.id, v_branch, 'sale.discount', 'sale', v_sale, v_manual, nullif(p->>'note',''), v_appr,
                   jsonb_build_object('percent', round(v_manual * 100.0 / nullif(v_list,0), 2)));
  end if;

  -- ---- loyalty: redeem, then earn on what was paid with money
  if v_loyalty > 0 then
    insert into loyalty_ledger(tenant_id, customer_id, sale_id, points, kind, created_by) values (t.id, v_customer, v_sale, -v_points, 'redeem', auth.uid());
  end if;
  if v_customer is not null and has_feature(t.id, 'loyalty') and coalesce((t.settings->>'loyalty_earn')::numeric, 0) > 0 then
    v_earn_base := v_total - v_loyalty - v_pkg_total - v_dep - v_sc_use;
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

  perform _consume_recipes(v_sale);
  if nullif(p->>'open_order_id','') is null then perform _kitchen_from_sale(v_sale, p); end if;
  return sale_json(v_sale);
end $$;


-- ================================================================ staff profile for bookings and commissions (the owner's own row included)
create or replace function public.set_staff_profile(p_tenant uuid, p_user uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _require(p_tenant, 'staff.manage', null, null);
  update memberships set
    bookable = coalesce((p->>'bookable')::boolean, bookable),
    commission_pct = case when p ? 'commission_pct' then nullif(p->>'commission_pct','')::numeric else commission_pct end,
    color = case when p ? 'color' then nullif(p->>'color','') else color end
   where tenant_id = p_tenant and user_id = p_user;
  if not found then raise exception 'not found' using errcode = '42501'; end if;
end $$;
grant execute on function public.set_staff_profile(uuid, uuid, jsonb) to authenticated;

-- ================================================================ onboarding with the new defaults
create or replace function public.create_tenant(p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := auth.uid();
  c countries%rowtype;
  v_tenant uuid;
  v_profile text;
  v_fam text;
  v_features jsonb;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select * into c from countries where code = upper(coalesce(p->>'country_code',''));
  if not found then raise exception 'unknown country %', p->>'country_code'; end if;
  v_profile := coalesce(nullif(p->>'business_profile',''),
                 case coalesce(nullif(p->>'business_type',''),'retail') when 'food' then 'restaurant' when 'mixed' then 'restaurant'
                                                                        when 'services' then 'salon' else 'grocery' end);
  select family into v_fam from business_profiles where key = v_profile;
  if v_fam is null then raise exception 'unknown business type %', v_profile using errcode = 'ZT422'; end if;
  -- callers that still send only business_type (older apps, integrations) keep every built module, as before profiles existed
  -- callers that send only business_type (older apps) keep the five modules that existed before business types
  v_features := _profile_features(v_profile) || case when nullif(p->>'business_profile','') is null
                     then '{"kitchen":true,"recipes":true,"delivery":true,"credit":true,"purchasing":true}'::jsonb else '{}'::jsonb end;

  insert into tenants(name, name_ar, country_code, currency, currency_decimals, default_language, business_type, business_profile, features,
                      tax_number, vat_rate, prices_include_tax, brand_color)
  values (p->>'name', p->>'name_ar', c.code,
          coalesce(nullif(p->>'currency',''), c.currency), c.currency_decimals,
          coalesce(nullif(p->>'language',''), c.default_language),
          case when p->>'business_type' = 'mixed' then 'mixed' when v_fam = 'food' then 'food' when v_fam = 'services' then 'services' else 'retail' end::business_type,
          v_profile, v_features,
          nullif(p->>'tax_number',''),
          coalesce((p->>'vat_rate')::numeric, c.vat_rate),
          coalesce((p->>'prices_include_tax')::boolean, c.prices_include_tax),
          coalesce(nullif(p->>'brand_color',''), '#2346D8'))
  returning id into v_tenant;

  insert into branches(tenant_id, code, name, name_ar, address, timezone)
  values (v_tenant, 'B01', coalesce(nullif(p->>'branch_name',''), 'Main branch'), p->>'branch_name_ar',
          p->>'branch_address', c.timezone);

  perform _seed_roles(v_tenant);

  insert into memberships(tenant_id, user_id, role, display_name, pin_hash)
  values (v_tenant, v_uid, 'owner', coalesce(nullif(p->>'display_name',''), 'Owner'),
          case when length(coalesce(p->>'pin','')) >= 4 then crypt(p->>'pin', gen_salt('bf')) end);

  insert into accounts(tenant_id, code, name_en, name_ar, type, system_key)
  select v_tenant, code, name_en, name_ar, type, system_key from coa_template;

  if (v_features->>'kitchen')::boolean then
    insert into kitchen_stations(tenant_id, branch_id, name, name_ar, is_default)
    select v_tenant, id, 'Kitchen', 'المطبخ', true from branches where tenant_id = v_tenant;
  end if;
  return v_tenant;
end $$;

-- ================================================================ the modules are built: switch them on where the business type expects them
update public.feature_modules set built = true
 where key in ('modifiers','variants','batches','weighed','promotions','appointments','commissions','memberships','tables','job_cards','preorders','loyalty');
update public.tenants t set features = t.features || coalesce((
  select jsonb_object_agg(m.key, true) from public.feature_modules m join public.business_profiles bp on bp.key = t.business_profile
   where m.built and bp.modules->>m.key = '2' and not t.features ? m.key), '{}');

grant execute on function public.save_work_order(jsonb), public.set_work_order_status(uuid, text),
  public.take_deposit(uuid, public.tender_type, bigint, text, uuid), public.refund_deposit(uuid, public.tender_type, text, uuid, text),
  public.save_open_order(jsonb), public.void_open_order(uuid, text, text), public.customer_points(uuid), public.complete_sale(jsonb) to authenticated;
revoke execute on function public._kitchen_from_lines(uuid, uuid, uuid, text, text, text, jsonb), public._price_lines(uuid, jsonb),
  public.loyalty_on_refund() from public, anon, authenticated;

-- logos made from photos can be larger than 1 MB as PNG
do $$ begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    update storage.buckets set file_size_limit = 3145728 where id = 'branding';
  end if;
end $$;

-- what each promotion gave away, by day (report)
create or replace view public.v_promo_sales with (security_invoker = true) as
select s.tenant_id, s.branch_id, (s.created_at at time zone b.timezone)::date as day, p.id as promo_id, p.name as promotion,
       count(distinct s.id) as invoices, sum(l.qty) as qty, sum(l.promo_discount) as discount, sum(l.net_amount) as net_sales
  from public.sale_lines l join public.sales s on s.id = l.sale_id join public.branches b on b.id = s.branch_id
  join public.promotions p on p.id = l.promo_id
 where s.doc_type = 'invoice' and l.promo_discount > 0
 group by s.tenant_id, s.branch_id, 3, p.id, p.name;
grant select on public.v_promo_sales to authenticated;


-- ===================================================== 20261118000015_more_values.sql
-- Values used by the next migration (enum values must be committed before use)
alter type public.tender_type add value if not exists 'gift_card';   -- redeemed from a gift card code
alter type public.tender_type add value if not exists 'cod';         -- cash on delivery, held by the driver until handed in

notify pgrst, 'reload schema';
