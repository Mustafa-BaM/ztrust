-- Receipt printers: who may list and change them, what the hub is told, and that another business sees nothing.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

create temp table px(k text primary key, v text);
grant all on px to authenticated, anon, service_role;
insert into px values ('O','c1000000-0000-0000-0000-00000000000a'),('C','c1000000-0000-0000-0000-00000000000b'),('X','c1000000-0000-0000-0000-00000000000c');
create or replace function pg_temp.v(k text) returns text language sql as $$ select v from px where px.k = $1 $$;
create or replace function pg_temp.as_user(k text) returns void language sql as
$$ select set_config('request.jwt.claim.sub', (select v from px where px.k = $1), false) $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;

set role authenticated;
select pg_temp.as_user('O');
insert into px values ('t', public.create_tenant('{"name":"Print Shop","country_code":"KW","business_type":"retail","pin":"9999"}')::text);
select pg_temp.as_user('X');
insert into px values ('t2', public.create_tenant('{"name":"Other Shop","country_code":"KW","business_type":"retail","pin":"9999"}')::text);
reset role;
insert into px select 'b', id::text from branches where tenant_id = pg_temp.v('t')::uuid;
insert into px select 'b2', id::text from branches where tenant_id = pg_temp.v('t2')::uuid;
insert into memberships(tenant_id, user_id, role, display_name) values (pg_temp.v('t')::uuid, pg_temp.v('C')::uuid, 'cashier', 'Ali');

-- the owner lists two printers; what is not an address, a port or a paper width is refused
set role authenticated;
select pg_temp.as_user('O');
insert into receipt_printers(tenant_id, branch_id, name, printer_ip, has_drawer) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Counter 1', '192.168.1.60', true);
insert into receipt_printers(tenant_id, branch_id, name, printer_ip, printer_width, is_active) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Old printer', '192.168.1.61', 58, false);
do $$ declare bad text; begin
  foreach bad in array array['999.1.1.1', '192.168.1', 'printer.local', '192.168.1.60:9100', '1.2.3.4; drop'] loop
    begin insert into receipt_printers(tenant_id, branch_id, name, printer_ip) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Bad', bad); raise exception 'address % must be refused', bad;
    exception when check_violation then null; end;
  end loop;
  begin insert into receipt_printers(tenant_id, branch_id, name, printer_ip, printer_port) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Bad', '192.168.1.62', 70000); raise exception 'port must be refused';
  exception when check_violation then null; end;
  begin insert into receipt_printers(tenant_id, branch_id, name, printer_ip, printer_width) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Bad', '192.168.1.62', 76); raise exception 'paper must be refused';
  exception when check_violation then null; end;
  begin insert into receipt_printers(tenant_id, branch_id, name, printer_ip, drawer_pin) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Bad', '192.168.1.62', 3); raise exception 'pin must be refused';
  exception when check_violation then null; end;
  begin insert into receipt_printers(tenant_id, branch_id, name, printer_ip) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, '  ', '192.168.1.62'); raise exception 'a name is needed';
  exception when check_violation then null; end;
  -- a printer cannot be hung on another business's branch
  begin insert into receipt_printers(tenant_id, branch_id, name, printer_ip) values (pg_temp.v('t')::uuid, pg_temp.v('b2')::uuid, 'Stray', '192.168.1.62'); raise exception 'another branch must be refused';
  exception when insufficient_privilege then null; end;
  begin insert into receipt_printers(tenant_id, branch_id, name, printer_ip) values (pg_temp.v('t2')::uuid, pg_temp.v('b2')::uuid, 'Stray', '192.168.1.62'); raise exception 'another business must be refused';
  exception when insufficient_privilege then null; end;
end $$;

-- a cashier sees the printers of the branch and can change none of them
select pg_temp.as_user('C');
do $$ declare n int; begin
  assert (select count(*) from receipt_printers) = 2, 'the cashier sees the branch printers';
  begin insert into receipt_printers(tenant_id, branch_id, name, printer_ip) values (pg_temp.v('t')::uuid, pg_temp.v('b')::uuid, 'Mine', '192.168.1.70'); raise exception 'a cashier must not add printers';
  exception when insufficient_privilege then null; end;
  update receipt_printers set printer_ip = '10.0.0.9', has_drawer = true; get diagnostics n = row_count;
  assert n = 0, 'a cashier changes no printer';
  delete from receipt_printers; get diagnostics n = row_count;
  assert n = 0, 'a cashier deletes no printer';
end $$;

-- the other business sees nothing and changes nothing
select pg_temp.as_user('X');
do $$ declare n int; begin
  assert (select count(*) from receipt_printers) = 0, 'another business sees no printer';
  update receipt_printers set printer_ip = '10.0.0.9'; get diagnostics n = row_count;
  assert n = 0, 'another business changes no printer';
end $$;
reset role;
set role anon;
do $$ begin
  begin perform 1 from receipt_printers; raise exception 'a visitor must not read printers';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert (select printer_ip || '/' || has_drawer from receipt_printers where name = 'Counter 1') = '192.168.1.60/true', 'nothing was changed by the others';
end $$;

-- the hub is told the printers that are switched on, with the address only it needs
set role authenticated;
select pg_temp.as_user('O');
insert into px values ('token', public.create_hub(pg_temp.v('b')::uuid, 'Counter PC'));
reset role;
set role anon;
do $$ declare c jsonb; begin
  c := public.hub_config(pg_temp.v('token'), '0.3.0');
  assert jsonb_array_length(c->'receipt_printers') = 1, 'only printers that are switched on: ' || (c->'receipt_printers')::text;
  assert (c->'receipt_printers'->0) - 'id' = '{"name":"Counter 1","ip":"192.168.1.60","port":9100,"width":80,"has_drawer":true,"drawer_pin":2}'::jsonb, 'what the hub needs: ' || (c->'receipt_printers'->0)::text;
  assert c ? 'stations' and c ? 'items' and c ? 'hub', 'the rest of the configuration is as before';
  begin perform public.hub_config('zth_wrong'); raise exception 'a wrong token must fail';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- removing the branch's business removes its printers
do $$ begin
  assert (select count(*) from pg_constraint where conrelid = 'public.receipt_printers'::regclass and contype = 'f' and confdeltype = 'c') = 2, 'printers go with their business and branch';
end $$;

\o
\echo 'ALL RECEIPT PRINTER TESTS PASSED'
