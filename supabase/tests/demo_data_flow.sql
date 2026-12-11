-- Sample data: every business profile loads a catalog in its own currency, once, owner only; ledger stays balanced.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null
begin;
do $$
declare p record; v_t uuid; r jsonb; v_uid uuid; n int := 0; cc text;
begin
  for p in select key, family from business_profiles order by sort loop
    n := n + 1;
    v_uid := ('9' || lpad(n::text, 7, '0') || '-0000-0000-0000-000000000000')::uuid;
    cc := case when n % 3 = 0 then 'SA' when n % 3 = 1 then 'KW' else 'EG' end;
    perform set_config('request.jwt.claim.sub', v_uid::text, true);
    v_t := public.create_tenant(jsonb_build_object('name', 'Demo ' || p.key, 'country_code', cc, 'business_type', p.family,
      'business_profile', p.key, 'branch_name', 'Main', 'display_name', 'Owner', 'pin', '4321'));
    r := public.load_demo_data(v_t);
    assert r->>'profile' = p.key, 'catalog for ' || p.key;
    assert (r->>'items')::int >= 8, 'at least 8 sample items for ' || p.key;
    assert not exists (select 1 from items where tenant_id = v_t and price <= 0), 'positive prices ' || p.key;
    if p.family in ('services') and p.key not in ('laundry') then
      assert exists (select 1 from items where tenant_id = v_t and item_type = 'service' and duration_min is not null), 'timed services ' || p.key;
    end if;
    begin perform public.load_demo_data(v_t); assert false, 'second load must fail';
    exception when sqlstate 'ZT422' then null; end;
    assert (select coalesce(sum(debit) - sum(credit), 0) from journal_lines where tenant_id = v_t) = 0, 'balanced ledger ' || p.key;
  end loop;
end $$;
-- price conversion: 4 USD hummus → KWD 1.250 (3 decimals, 0.25 step), SAR 15.00
do $$ begin
  assert public._demo_amount(4, 'KWD', 3) = 1250, 'KWD rounding ' || public._demo_amount(4, 'KWD', 3);
  assert public._demo_amount(4, 'SAR', 2) = 1500, 'SAR rounding';
  assert public._demo_amount(0.15, 'KWD', 3) = 50, 'minimum one step';
end $$;
-- non-owner cannot load
do $$ declare v_t uuid; begin
  select tenant_id into v_t from memberships limit 1;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000dead', true);
  begin perform public.load_demo_data(v_t); assert false, 'stranger must be refused';
  exception when sqlstate 'ZT403' then null; end;
end $$;
\o
rollback;
\echo demo_data_flow ok
