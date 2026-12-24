-- Sales made without internet, synced later. Run with: supabase/tests/run.sh
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

create temp table ox(k text primary key, v text);
grant all on ox to authenticated;
insert into ox values ('O','e0000000-0000-0000-0000-00000000000a'),('C','e0000000-0000-0000-0000-00000000000b');
create or replace function pg_temp.v(k text) returns uuid language sql as $$ select v::uuid from ox where ox.k = $1 $$;
create or replace function pg_temp.as_user(k text) returns void language sql as
$$ select set_config('request.jwt.claim.sub', (select v from ox where ox.k = $1), false) $$;
create or replace function pg_temp.sell(price bigint, extra jsonb) returns jsonb language sql as
$$ select public.complete_sale(jsonb_build_object('tenant_id', pg_temp.v('t'), 'branch_id', pg_temp.v('b'), 'client_id', gen_random_uuid(),
     'shift_id', public.open_shift(pg_temp.v('b'), 0), 'lines', jsonb_build_array(jsonb_build_object('item_id', pg_temp.v('latte'), 'qty', 1, 'unit_price', price)),
     'payments', jsonb_build_array(jsonb_build_object('tender', 'cash', 'amount', price))) || extra) $$;

set role authenticated;
select pg_temp.as_user('O');
insert into ox values ('t', public.create_tenant('{"name":"Offline Cafe","country_code":"KW","business_type":"food","pin":"9999"}')::text);
insert into ox select 'b', id::text from branches where tenant_id = pg_temp.v('t');
insert into items(tenant_id, name, price, cost) values (pg_temp.v('t'), 'Latte', 1000, 400);
insert into ox select 'latte', id::text from items where tenant_id = pg_temp.v('t');
reset role;
insert into memberships(tenant_id, user_id, role, display_name) values (pg_temp.v('t'), pg_temp.v('C'), 'cashier', 'Ali');
set role authenticated;
-- the owner raises the price twice while a till is offline
update items set price = 1500 where id = pg_temp.v('latte');
update items set price = 2000 where id = pg_temp.v('latte');
reset role;
update item_price_history set replaced_at = now() - interval '10 days' where price = 1000;
update item_price_history set replaced_at = now() - interval '1 hour'  where price = 1500;
set role authenticated;

select pg_temp.as_user('C');
do $$ declare r jsonb; off jsonb := jsonb_build_object('offline', true, 'device_created_at', now() - interval '30 minutes', 'catalog_at', now() - interval '3 hours'); begin
  r := pg_temp.sell(1500, off);
  assert r ? 'number' and (r->>'discount_total')::bigint = 0, 'the price the till knew is accepted and is not a discount: ' || r::text;
  insert into ox values ('s1', r->>'id');
  assert (r->>'created_at')::timestamptz = now() - interval '30 minutes' and (r->>'synced_at')::timestamptz = now(), 'keeps the time it was made';
  assert (r->'payments'->0->>'created_at')::timestamptz = now() - interval '30 minutes', 'payment on the same time';

  -- claiming to be offline opens nothing else
  begin perform pg_temp.sell(1400, off); raise exception 'a price that never existed'; exception when sqlstate 'ZT401' then null; end;
  begin perform pg_temp.sell(1000, off); raise exception 'a price replaced before the till loaded the catalogue'; exception when sqlstate 'ZT401' then null; end;
  begin perform pg_temp.sell(1500, '{}'); raise exception 'an online sale uses the current price'; exception when sqlstate 'ZT401' then null; end;
  begin perform pg_temp.sell(1500, off || jsonb_build_object('catalog_at', now() - interval '10 minutes')); raise exception 'the till already had the new price'; exception when sqlstate 'ZT401' then null; end;
  begin perform pg_temp.sell(1000, off || '{"catalog_at":"2020-01-01T00:00:00Z"}'); raise exception 'old prices are limited to 7 days'; exception when sqlstate 'ZT401' then null; end;

  r := pg_temp.sell(2000, '{"offline":true,"device_created_at":"2020-01-01T00:00:00Z"}');
  assert (r->>'created_at')::timestamptz = now() - interval '7 days', 'cannot be backdated more than 7 days';
  r := pg_temp.sell(2000, '{"offline":true,"device_created_at":"2099-01-01T00:00:00Z"}');
  assert (r->>'created_at')::timestamptz = now(), 'cannot be dated in the future';
  r := pg_temp.sell(2000, '{"device_created_at":"2020-01-01T00:00:00Z"}');
  assert (r->>'created_at')::timestamptz = now() and r->>'synced_at' is null, 'online sales ignore the device clock';

  begin perform public.discard_offline_sale(pg_temp.v('b'), gen_random_uuid(), 1500, 'x'); raise exception 'a cashier cannot discard'; exception when sqlstate 'ZT401' then null; end;
end $$;

-- a sale from yesterday goes to yesterday in the books, unless that period is closed
do $$ declare r jsonb; begin
  r := pg_temp.sell(2000, jsonb_build_object('offline', true, 'device_created_at', now() - interval '1 day'));
  insert into ox values ('s2', r->>'id');
end $$;
reset role;
do $$ begin
  assert (select entry_date from journal_entries where source_id = pg_temp.v('s2')) = ((now() - interval '1 day') at time zone 'Asia/Kuwait')::date, 'entry date follows the sale, in local time';
  assert exists (select 1 from audit_log where entity_id = pg_temp.v('s1') and action = 'sale.old_price' and meta->'items'->0->>'price_now' = '2000'), 'old price is on record';
  insert into fiscal_periods(tenant_id, period_start, period_end, closed_by)
  values (pg_temp.v('t'), ((now() - interval '6 days') at time zone 'Asia/Kuwait')::date, ((now() - interval '1 day') at time zone 'Asia/Kuwait')::date, pg_temp.v('O'));
end $$;
set role authenticated;
do $$ declare r jsonb; begin
  r := pg_temp.sell(2000, jsonb_build_object('offline', true, 'device_created_at', now() - interval '2 days'));
  insert into ox values ('s3', r->>'id');
end $$;
select pg_temp.as_user('O');
do $$ begin
  assert (public.verify_ledger(pg_temp.v('t'))->>'hash_mismatches')::int = 0, 'ledger verifies';
  begin perform public.discard_offline_sale(pg_temp.v('b'), gen_random_uuid(), 1500, ' '); raise exception 'reason needed'; exception when sqlstate 'ZT422' then null; end;
  perform public.discard_offline_sale(pg_temp.v('b'), 'abababab-0000-0000-0000-000000000001', 1500, 'customer left');
  perform public.discard_offline_sale(pg_temp.v('b'), (select client_id from sales where id = pg_temp.v('s1')), 1500, 'already synced');
end $$;
reset role;
do $$ begin
  assert (select entry_date from journal_entries where source_id = pg_temp.v('s3')) = (now() at time zone 'Asia/Kuwait')::date, 'closed period: posted today, not refused';
  assert (select count(*) from audit_log where tenant_id = pg_temp.v('t') and action = 'sale.offline_discard') = 1, 'discard is audited once, not for a sale that arrived';
end $$;

\o
\echo 'ALL OFFLINE TESTS PASSED'
