-- Found in the audit of December 2026: links between records have an index, helpers of the database are closed to the app,
-- and a staff link without an address does not hand over rights its role was given later.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

-- ---------- a posting, a shift or a product finds its records without reading those of every business
do $$ declare v text; begin
  select string_agg(conrelid::regclass || '.' || a.attname, ', ' order by 1) into v
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.contype = 'f' and c.connamespace = 'public'::regnamespace and array_length(c.conkey, 1) = 1
     and c.confrelid::regclass::text in ('sales','sale_lines','payments','shifts','items','customers','suppliers','journal_entries','stock_movements','stock_batches','kitchen_tickets',
         'open_orders','work_orders','purchase_orders','deliveries','employees','gift_cards','customer_packages','appointments','sales_docs')
     and c.conrelid::regclass::text not in ('punch_programs')
     and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1]);
  assert v is null, 'no index on: ' || v;
end $$;

-- ---------- reading a big table asks for the rights once, not once per row
do $$ declare v text; begin
  select string_agg(polrelid::regclass || '.' || polname, ', ' order by 1) into v
    from pg_policy where polcmd in ('r', '*') and polrelid::regclass::text in ('sales','sale_lines','payments','stock_movements','journal_entries','journal_lines','accounts','items','categories',
         'customers','branches','shifts','cash_moves','expenses','audit_log','kitchen_tickets','work_orders','appointments','loyalty_ledger','event_outbox','attendance','deliveries')
     and pg_get_expr(polqual, polrelid) ~ '\m(has_perm|is_member|can_see_branch|my_role)\(';
  assert v is null, 'rights looked up for every row: ' || v;
end $$;

-- ---------- helpers of the database, not of the app
do $$ declare r text; f text; begin
  foreach r in array array['anon', 'authenticated'] loop
    foreach f in array array['public.promo_allowance(uuid, timestamptz, jsonb, text)', 'public.role_has(uuid, text, text)', 'public.role_limit(uuid, text, text)', 'public._front_line_role(uuid, text)'] loop
      assert not has_function_privilege(r, f, 'execute'), r || ' must not run ' || f;
    end loop;
  end loop;
end $$;

-- ---------- staff link without an address
create temp table ax(k text primary key, v text);
grant all on ax to authenticated;
insert into ax values ('O','c3000000-0000-0000-0000-00000000000a'),('H','c3000000-0000-0000-0000-00000000000b');
create or replace function pg_temp.v(k text) returns text language sql as $$ select v from ax where ax.k = $1 $$;
create or replace function pg_temp.as_user(k text) returns void language sql as $$ select set_config('request.jwt.claim.sub', (select v from ax where ax.k = $1), false) $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;
insert into auth.users(id, email, email_confirmed_at) values (pg_temp.v('O')::uuid, 'owner3@example.com', now()), (pg_temp.v('H')::uuid, 'holder3@example.com', now()) on conflict (id) do nothing;
set role authenticated;
select pg_temp.as_user('O');
insert into ax values ('t', public.create_tenant('{"name":"Link Shop","country_code":"KW","business_type":"retail","pin":"9999"}')::text);
insert into ax values ('k', public.create_staff_invite(pg_temp.v('t')::uuid, 'cashier', 'Holder')->>'token');
reset role;
insert into role_permissions(tenant_id, role, permission) values (pg_temp.v('t')::uuid, 'cashier', 'staff.manage');
set role authenticated;
select pg_temp.as_user('H');
do $$ begin
  begin perform public.accept_staff_invite(pg_temp.v('k')); raise exception 'the link must not give rights added after it was made';
  exception when sqlstate 'ZT422' then assert sqlerrm like 'this role has more rights now%', sqlerrm; end;
  assert not public.is_member(pg_temp.v('t')::uuid), 'nobody joined';
end $$;
reset role;
delete from role_permissions where tenant_id = pg_temp.v('t')::uuid and role = 'cashier' and permission = 'staff.manage';
set role authenticated;
do $$ begin
  assert public.accept_staff_invite(pg_temp.v('k'))->>'role' = 'cashier', 'with the role as it was, the link works';
end $$;
reset role;

\o
\echo 'ALL AUDIT SPEED AND RIGHTS TESTS PASSED'
