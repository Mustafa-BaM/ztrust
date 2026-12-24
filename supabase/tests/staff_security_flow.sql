-- Staff and approval security: PIN hashes out of reach, no self-promotion, roles with authority given only by who holds it,
-- credit limits, helpers that answered for any business, webhook addresses.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

create temp table c(k text primary key, v text);
grant all on c to authenticated, anon, service_role;
create or replace function pg_temp.v(text) returns text language sql as $$ select v from c where k = $1 $$;
create or replace function pg_temp.t() returns uuid language sql as $$ select v::uuid from c where k = 't' $$;
create or replace function pg_temp.refused(q text) returns text language plpgsql as $$
begin execute q; return 'allowed'; exception when others then return sqlstate; end $$;
create or replace function pg_temp.why(q text) returns text language plpgsql as $$
begin execute q; return 'allowed'; exception when others then return sqlerrm; end $$;
create or replace function pg_temp.as_user(u text) returns void language sql as $$ select set_config('request.jwt.claim.sub', u, false) $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;

-- ---------- a business with an owner, a manager, HR, an accountant, a cashier and a kitchen screen
set role authenticated;
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
insert into c values ('t', public.create_tenant('{"name":"Guard House","country_code":"KW","business_type":"food","branch_name":"Main","display_name":"Owner","pin":"7777"}')::text);
reset role;
insert into memberships(tenant_id, user_id, role, display_name, pin_hash) values
  (pg_temp.t(), 'a1000000-0000-0000-0000-000000000002', 'manager',    'Mona',  extensions.crypt('4321', extensions.gen_salt('bf'))),
  (pg_temp.t(), 'a1000000-0000-0000-0000-000000000003', 'hr',         'Hadi',  null),
  (pg_temp.t(), 'a1000000-0000-0000-0000-000000000004', 'accountant', 'Aisha', extensions.crypt('2468', extensions.gen_salt('bf'))),
  (pg_temp.t(), 'a1000000-0000-0000-0000-000000000005', 'cashier',    'Ali',   extensions.crypt('1111', extensions.gen_salt('bf'))),
  (pg_temp.t(), 'a1000000-0000-0000-0000-000000000006', 'kitchen',    'Karim', null);

-- ---------- PIN hashes: nowhere a member can read them
do $$ begin
  assert not exists (select 1 from memberships where pin_hash like '$2%'), 'no hash is left in the staff table, however it was written';
  assert (select count(*) from member_pins where tenant_id = pg_temp.t()) = 4, 'owner, manager, accountant and cashier have a PIN on file';
  assert (select count(*) from memberships where tenant_id = pg_temp.t() and pin_hash = 'set') = 4, 'the staff table only says that a PIN is set';
end $$;
set role authenticated;
select pg_temp.as_user('a1000000-0000-0000-0000-000000000006');   -- the kitchen screen account
do $$ begin
  assert (select count(*) from memberships where tenant_id = pg_temp.t()) = 6, 'a member still sees the staff list';
  assert (select string_agg(distinct coalesce(pin_hash, '-'), ',' order by coalesce(pin_hash, '-')) from memberships where tenant_id = pg_temp.t()) = '-,set', 'and reads no hash in it';
  assert pg_temp.refused('select count(*) from public.member_pins') = '42501', 'the table that holds the hashes cannot be read';
  assert pg_temp.refused($q$insert into public.member_pins values (pg_temp.t(), auth.uid(), 'x')$q$) = '42501', 'nor written';
end $$;
reset role;

-- approvals still work with the PIN, and a wrong PIN is still refused
select pg_temp.as_user('a1000000-0000-0000-0000-000000000005');
do $$ begin
  assert public._require(pg_temp.t(), 'sale.cancel', null, '4321') = 'a1000000-0000-0000-0000-000000000002', 'the manager''s PIN approves for the cashier';
  assert public._require(pg_temp.t(), 'sale.cancel', null, '7777') = 'a1000000-0000-0000-0000-000000000001', 'the owner''s PIN approves';
  assert pg_temp.refused($q$select public._require(pg_temp.t(), 'sale.cancel', null, '0000')$q$) = 'ZT403', 'a wrong PIN is refused';
  assert pg_temp.refused($q$select public._require(pg_temp.t(), 'sale.cancel', null, '1111')$q$) = 'ZT403', 'a PIN of someone without the permission is refused';
  assert pg_temp.refused($q$select public._require(pg_temp.t(), 'sale.cancel', null, 'set')$q$) = 'ZT401', 'the marker is not a PIN';
end $$;
-- wrong tries are limited: after 8 in 10 minutes even the right PIN waits, for this caller only; then it opens again
select pg_temp.as_user('a1000000-0000-0000-0000-000000000006');
do $$ declare b text := lpad((hashtext(pg_temp.t()::text || 'a1000000-0000-0000-0000-000000000006')::bigint & 255)::text, 3, '0');
              other text := lpad((hashtext(pg_temp.t()::text || 'a1000000-0000-0000-0000-000000000005')::bigint & 255)::text, 3, '0'); started bigint; begin
  perform setval(format('zt_guard.t_%s', b)::regclass, 0);   -- a clean window for this test
  for i in 1..8 loop
    assert pg_temp.refused(format($q$select public._require(pg_temp.t(), 'sale.cancel', null, '%s')$q$, 5000 + i)) = 'ZT403', 'wrong try ' || i || ' is refused as a wrong PIN';
    if i = 1 then perform setval(format('zt_guard.t_%s', b)::regclass, extract(epoch from now())::bigint - 590); end if;   -- as if the tries began 590 seconds ago
  end loop;
  execute format('select last_value from zt_guard.t_%s', b) into started;
  assert started >= extract(epoch from now())::bigint - 5, 'the wait is counted from the eighth wrong try, not from the first';
  assert pg_temp.refused($q$select public._require(pg_temp.t(), 'sale.cancel', null, '5009')$q$) = 'ZT429', 'the ninth try is not even looked at';
  assert pg_temp.refused($q$select public._require(pg_temp.t(), 'sale.cancel', null, '4321')$q$) = 'ZT429', 'nor is the right PIN, until the wait is over';
  assert pg_temp.why($q$select public._require(pg_temp.t(), 'sale.cancel', null, '4321')$q$) = 'too many wrong PINs. Wait 10 minutes and try again.', 'and the person is told to wait';
  if other <> b then
    perform pg_temp.as_user('a1000000-0000-0000-0000-000000000005');
    assert public._require(pg_temp.t(), 'sale.cancel', null, '4321') = 'a1000000-0000-0000-0000-000000000002', 'another till is not stopped by it';
    perform pg_temp.as_user('a1000000-0000-0000-0000-000000000006');
  end if;
  perform setval(format('zt_guard.t_%s', b)::regclass, extract(epoch from now())::bigint - 601);   -- ten minutes later
  assert public._require(pg_temp.t(), 'sale.cancel', null, '4321') = 'a1000000-0000-0000-0000-000000000002', 'after the wait the right PIN approves again';
end $$;
select pg_temp.as_user('a1000000-0000-0000-0000-000000000005');
-- a new PIN: stored away from the staff table, with more work; the old one stops working
set role authenticated;
select public.set_my_pin(pg_temp.t(), '909090');
reset role;
do $$ begin
  assert (select pin_hash from memberships where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000005') = 'set', 'a new PIN leaves only the marker';
  assert (select pin_hash like '$2a$10$%' and pin_hash = extensions.crypt('909090', pin_hash) and pin_hash <> extensions.crypt('1111', pin_hash)
            from member_pins where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000005'), 'the new PIN is on file, the old one is gone';
end $$;

-- ---------- the manager: cannot promote themselves, write a PIN, or hand out authority over the books
set role authenticated;
select pg_temp.as_user('a1000000-0000-0000-0000-000000000002');
do $$ declare k text := 'tenant_id = pg_temp.t() and user_id = '; begin
  assert not has_perm(pg_temp.t(), 'finance.manage'), 'a manager does not manage the books';
  assert pg_temp.refused('update memberships set role = ''accountant'' where ' || k || 'auth.uid()') = '42501', 'a manager cannot change their own role';
  assert pg_temp.refused('update memberships set branch_ids = null, is_active = false where ' || k || 'auth.uid()') = '42501', 'nor their own access';
  assert pg_temp.refused('update memberships set display_name = ''Mona K'' where ' || k || 'auth.uid()') = 'allowed', 'their own name is theirs to change';
  assert not has_perm(pg_temp.t(), 'finance.manage') and my_role(pg_temp.t()) = 'manager', 'still a manager';
  assert pg_temp.refused('update memberships set pin_hash = extensions.crypt(''5555'', extensions.gen_salt(''bf'')) where ' || k || '''a1000000-0000-0000-0000-000000000004''') = '42501', 'a manager cannot write a colleague''s PIN';
  assert pg_temp.refused('update memberships set pin_hash = ''set'' where ' || k || '''a1000000-0000-0000-0000-000000000006''') = '42501', 'not even the marker';
  assert pg_temp.refused('update memberships set role = ''supervisor'' where ' || k || '''a1000000-0000-0000-0000-000000000006''') = 'allowed', 'a manager gives an ordinary role';
  assert pg_temp.refused('update memberships set role = ''accountant'' where ' || k || '''a1000000-0000-0000-0000-000000000006''') = '42501', 'but not the accountant''s';
  assert pg_temp.refused('update memberships set role = ''hr'' where ' || k || '''a1000000-0000-0000-0000-000000000006''') = '42501', 'nor one that runs payroll';
  assert pg_temp.refused('update memberships set role = ''cashier'' where ' || k || '''a1000000-0000-0000-0000-000000000004''') = '42501', 'and cannot take the accountant''s role away';
  assert pg_temp.refused('update memberships set pin_hash = null where ' || k || '''a1000000-0000-0000-0000-000000000004''') = '42501', 'or clear the accountant''s PIN';
  assert pg_temp.refused('update memberships set pin_hash = null where ' || k || '''a1000000-0000-0000-0000-000000000005''') = 'allowed', 'a cashier''s PIN can be cleared';
  assert pg_temp.refused('update memberships set is_active = false where ' || k || '''a1000000-0000-0000-0000-000000000004''') = 'allowed', 'anyone''s access can be stopped';
  assert pg_temp.refused('update memberships set is_active = true where ' || k || '''a1000000-0000-0000-0000-000000000004''') = '42501', 'giving it back to an accountant is the owner''s call';
  assert pg_temp.refused('delete from memberships where ' || k || '''a1000000-0000-0000-0000-000000000004''') = '42501', 'and an accountant is not removed by a manager';
  assert pg_temp.refused($q$insert into memberships(tenant_id, user_id, role, display_name) values (pg_temp.t(), 'a1000000-0000-0000-0000-000000000099', 'accountant', 'Second me')$q$) = '42501', 'no second account with the accountant''s role';
  assert pg_temp.refused($q$insert into memberships(tenant_id, user_id, role, display_name, pin_hash) values (pg_temp.t(), 'a1000000-0000-0000-0000-000000000098', 'cashier', 'P', 'set')$q$) = '42501', 'no new member arrives with a PIN';
  assert pg_temp.refused($q$insert into memberships(tenant_id, user_id, role, display_name) values (pg_temp.t(), 'a1000000-0000-0000-0000-000000000097', 'waiter', 'Wael')$q$) = 'allowed', 'an ordinary member can be added';
  -- owner rows stay out of reach (the row rule), so nothing changes and nothing is said
  update memberships set role = 'cashier' where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000001';
end $$;
reset role;
do $$ begin
  assert (select role from memberships where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000001') = 'owner', 'the owner is still the owner';
  assert not exists (select 1 from member_pins where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000005'), 'clearing the marker removed the PIN itself';
  assert exists (select 1 from member_pins where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000004'), 'the accountant''s PIN is untouched';
end $$;

-- ---------- HR: manages staff, but cannot become or appoint an accountant or a manager
set role authenticated;
select pg_temp.as_user('a1000000-0000-0000-0000-000000000003');
do $$ declare k text := 'tenant_id = pg_temp.t() and user_id = '; begin
  assert pg_temp.refused('update memberships set role = ''accountant'' where ' || k || 'auth.uid()') = '42501', 'HR cannot make themselves an accountant';
  assert pg_temp.refused('update memberships set role = ''manager'' where ' || k || '''a1000000-0000-0000-0000-000000000005''') = '42501', 'nor appoint a manager';
  assert pg_temp.refused('update memberships set role = ''waiter'' where ' || k || '''a1000000-0000-0000-0000-000000000005''') = 'allowed', 'HR still moves people between ordinary roles';
  assert can_grant_role(pg_temp.t(), 'hr') and can_grant_role(pg_temp.t(), 'cashier') and not can_grant_role(pg_temp.t(), 'accountant') and not can_grant_role(pg_temp.t(), 'owner'), 'what HR may give';
end $$;
-- someone who does not manage staff gives nothing
select pg_temp.as_user('a1000000-0000-0000-0000-000000000006');
do $$ begin assert not can_grant_role(pg_temp.t(), 'cashier'), 'a member without "manage staff" gives no role'; end $$;

-- ---------- the owner does all of it, and it is written down
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
update memberships set is_active = true where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000004';
update memberships set role = 'accountant' where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000006';
reset role;
do $$ begin
  assert (select role from memberships where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000006') = 'accountant', 'the owner gives any role';
  assert (select count(*) from audit_log where tenant_id = pg_temp.t() and action = 'staff.access' and reason !~ '^added') = 6, 'every change of role or access is in the audit log: ' || (select count(*) from audit_log where tenant_id = pg_temp.t() and action = 'staff.access');
  assert exists (select 1 from audit_log where tenant_id = pg_temp.t() and action = 'staff.access' and reason = 'added as waiter' and user_id = 'a1000000-0000-0000-0000-000000000002'), 'a member added is in the log, with who added them';
  assert exists (select 1 from audit_log where tenant_id = pg_temp.t() and action = 'staff.access' and reason = 'kitchen → supervisor' and user_id = 'a1000000-0000-0000-0000-000000000002'), 'with who did it and what changed';
end $$;

-- ---------- customers: a credit limit is not set by whoever adds the customer
update memberships set role = 'cashier', is_active = true where tenant_id = pg_temp.t() and user_id = 'a1000000-0000-0000-0000-000000000005';
insert into price_lists(tenant_id, name) values (pg_temp.t(), 'Wholesale');
set role authenticated;
select pg_temp.as_user('a1000000-0000-0000-0000-000000000005');
do $$ begin
  assert pg_temp.refused($q$insert into customers(tenant_id, name, phone, credit_limit) values (pg_temp.t(), 'Friend', '+96550000001', 999999999)$q$) = '42501', 'a cashier cannot add a customer with a credit limit';
  assert pg_temp.refused($q$insert into customers(tenant_id, name, phone, price_list_id) select pg_temp.t(), 'Friend', '+96550000001', id from price_lists where tenant_id = pg_temp.t()$q$) = '42501', 'nor with a price list';
  assert pg_temp.refused($q$insert into customers(tenant_id, name, phone, credit_limit) values (pg_temp.t(), 'Walk-in Sara', '+96550000002', 0)$q$) = 'allowed', 'a plain customer is added as before';
end $$;
select pg_temp.as_user('a1000000-0000-0000-0000-000000000002');
do $$ begin
  assert pg_temp.refused($q$insert into customers(tenant_id, name, phone, credit_limit) values (pg_temp.t(), 'Office Co', '+96550000003', 50000)$q$) = 'allowed', 'someone who manages customers sets the limit';
end $$;
reset role;

-- ---------- points and recipe cost answer only for the caller's own business
insert into loyalty_ledger(tenant_id, customer_id, points, kind) select pg_temp.t(), id, 4242, 'earn' from customers where tenant_id = pg_temp.t() and name = 'Office Co';
insert into items(tenant_id, name, price, cost) values (pg_temp.t(), 'Beans', 0, 1234), (pg_temp.t(), 'Espresso', 900, 0);
insert into recipe_lines(tenant_id, item_id, ingredient_id, qty)
select pg_temp.t(), (select id from items where tenant_id = pg_temp.t() and name = 'Espresso'), (select id from items where tenant_id = pg_temp.t() and name = 'Beans'), 1;
insert into c select 'cust', id::text from customers where tenant_id = pg_temp.t() and name = 'Office Co';
insert into c select 'dish', id::text from items where tenant_id = pg_temp.t() and name = 'Espresso';
set role authenticated;
do $$ begin
  assert public.customer_points(pg_temp.v('cust')::uuid) = 4242 and public.recipe_cost(pg_temp.v('dish')::uuid) = 1234, 'a member reads the points and the cost of their own business';
end $$;
select pg_temp.as_user('b2000000-0000-0000-0000-000000000001');
insert into c values ('other', public.create_tenant('{"name":"Next Door","country_code":"KW","business_type":"retail","branch_name":"Main","display_name":"Other owner","pin":"3333"}')::text);
do $$ begin
  assert public.customer_points(pg_temp.v('cust')::uuid) = 0, 'another business reads no points';
  assert public.recipe_cost(pg_temp.v('dish')::uuid) = 0, 'and no cost';
end $$;

-- ---------- webhooks: public https addresses only
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
select public.set_feature(pg_temp.t(), 'integrations', true);
do $$ declare u text; begin
  foreach u in array array['http://hooks.acme.com/z', 'https://169.254.169.254/latest/meta-data', 'https://10.0.0.5/x', 'https://localhost/x', 'https://localhost:8443/x',
                           'https://db.internal/x', 'https://printer.local/x', 'https://[::1]/x', 'https://intranet/x', 'https://user:pw@hooks.acme.com/x', 'ftp://hooks.acme.com/x', 'https://hooks.acme.com/a b'] loop
    assert pg_temp.refused(format($q$select public.save_webhook(pg_temp.t(), jsonb_build_object('name', 'x', 'url', %L, 'events', jsonb_build_array('sale.completed')))$q$, u)) = 'ZT422', 'refused: ' || u;
    assert pg_temp.why(format($q$select public.save_webhook(pg_temp.t(), jsonb_build_object('name', 'x', 'url', %L, 'events', jsonb_build_array('sale.completed')))$q$, u)) like 'enter a full URL%', 'refused for its address: ' || u;
  end loop;
  foreach u in array array['https://hooks.acme.com/z', 'https://hooks.acme.co.uk:8443/in?key=1', 'https://n8n.acme.io'] loop
    assert pg_temp.refused(format($q$select public.save_webhook(pg_temp.t(), jsonb_build_object('name', 'x', 'url', %L, 'events', jsonb_build_array('sale.completed')))$q$, u)) = 'allowed', 'accepted: ' || u;
  end loop;
end $$;
reset role;
\o
select 'ALL STAFF SECURITY TESTS PASSED';
