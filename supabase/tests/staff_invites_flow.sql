-- Adding staff with a link: who may make one, what the link holder sees, joining once, e-mail-bound links, the package's users.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

create temp table px(k text primary key, v text);
grant all on px to authenticated, anon, service_role;
insert into px values ('O','c2000000-0000-0000-0000-00000000000a'),('C','c2000000-0000-0000-0000-00000000000b'),('N','c2000000-0000-0000-0000-00000000000c'),
  ('M','c2000000-0000-0000-0000-00000000000d'),('X','c2000000-0000-0000-0000-00000000000e'),('P','c2000000-0000-0000-0000-00000000000f');
create or replace function pg_temp.v(k text) returns text language sql as $$ select v from px where px.k = $1 $$;
create or replace function pg_temp.as_user(k text) returns void language sql as
$$ select set_config('request.jwt.claim.sub', (select v from px where px.k = $1), false) $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;
insert into auth.users(id, email, email_confirmed_at) values
  (pg_temp.v('N')::uuid, 'Noura@Example.com', now()), (pg_temp.v('M')::uuid, 'mona@example.com', null), (pg_temp.v('P')::uuid, 'someone@example.com', now())
on conflict (id) do nothing;

set role authenticated;
select pg_temp.as_user('O');
insert into px values ('t', public.create_tenant('{"name":"Invite Shop","name_ar":"متجر الدعوات","country_code":"KW","business_type":"retail","pin":"9999"}')::text);
select pg_temp.as_user('X');
insert into px values ('t2', public.create_tenant('{"name":"Other Shop","country_code":"KW","business_type":"retail","pin":"9999"}')::text);
reset role;
insert into px select 'b', id::text from branches where tenant_id = pg_temp.v('t')::uuid;
insert into px select 'b2', id::text from branches where tenant_id = pg_temp.v('t2')::uuid;
insert into memberships(tenant_id, user_id, role, display_name) values (pg_temp.v('t')::uuid, pg_temp.v('C')::uuid, 'cashier', 'Ali');

-- the table itself is closed to the app
do $$ begin
  assert not has_table_privilege('authenticated', 'public.staff_invites', 'select') and not has_table_privilege('anon', 'public.staff_invites', 'select'), 'nobody reads invitations directly';
  assert not has_function_privilege('anon', 'public.create_staff_invite(uuid, text, text, text, uuid[])', 'execute'), 'a visitor makes no invitation';
  assert not has_function_privilege('anon', 'public.accept_staff_invite(text)', 'execute'), 'a visitor joins nothing';
  assert not has_function_privilege('authenticated', 'public._invite_hash(text)', 'execute'), 'the fingerprint helper is not for the app';
end $$;

-- the owner makes invitations; what is not a role, a name or an address is refused
set role authenticated;
select pg_temp.as_user('O');
do $$ declare r jsonb; begin
  r := public.create_staff_invite(pg_temp.v('t')::uuid, 'cashier', '  Noura  ');
  assert r->>'token' ~ '^[0-9a-f]{48}$' and (r->>'expires_at')::timestamptz > now() + interval '6 days', 'a link good for a week: ' || r::text;
  insert into px values ('k1', r->>'token'), ('i1', r->>'id');
  -- a role that manages staff or money needs an address
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'manager', 'Mona', null); raise exception 'a manager link without an address was made';
  exception when sqlstate 'ZT422' then assert sqlerrm like 'this role needs the person''s e-mail%', sqlerrm; end;
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'accountant', 'Adel', '  '); raise exception 'an accountant link without an address was made';
  exception when sqlstate 'ZT422' then assert sqlerrm like 'this role needs the person''s e-mail%', sqlerrm; end;
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'supervisor', 'Samir', null); raise exception 'a supervisor link without an address was made';
  exception when sqlstate 'ZT422' then assert sqlerrm like 'this role needs the person''s e-mail%', sqlerrm; end;
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'storekeeper', 'Salem', null); raise exception 'a storekeeper link without an address was made';
  exception when sqlstate 'ZT422' then assert sqlerrm like 'this role needs the person''s e-mail%', sqlerrm; end;
  r := public.create_staff_invite(pg_temp.v('t')::uuid, 'manager', 'Mona', ' Mona@Example.com ', array[pg_temp.v('b')::uuid]);
  insert into px values ('k2', r->>'token');
  r := public.create_staff_invite(pg_temp.v('t')::uuid, 'supervisor', 'Noura again', 'noura@example.com');
  insert into px values ('k3', r->>'token');
  r := public.create_staff_invite(pg_temp.v('t')::uuid, 'waiter', 'To cancel');
  insert into px values ('k4', r->>'token'), ('i4', r->>'id');
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'owner', 'Boss'); raise exception 'owner must be refused'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'wizard', 'Nobody'); raise exception 'an unknown role must be refused'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'cashier', '   '); raise exception 'a name is needed'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'cashier', 'Bad', 'not-an-address'); raise exception 'a bad address must be refused'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'cashier', 'Bad', null, array[pg_temp.v('b2')::uuid]); raise exception 'another business''s branch must be refused'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.create_staff_invite(pg_temp.v('t2')::uuid, 'cashier', 'Stray'); raise exception 'another business must be refused'; exception when insufficient_privilege then null; end;
  assert jsonb_array_length(public.staff_invites_open(pg_temp.v('t')::uuid)) = 4, 'four open invitations';
  assert public.staff_invites_open(pg_temp.v('t')::uuid)::text !~ pg_temp.v('k1'), 'the list never shows a link''s secret';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from staff_invites where token_hash ~ pg_temp.v('k1') or token_hash = pg_temp.v('k1')), 'only a fingerprint of the secret is kept';
  assert (select email from staff_invites where display_name = 'Mona') = 'mona@example.com', 'the address is kept in small letters';
end $$;

-- a cashier makes, lists and cancels none
set role authenticated;
select pg_temp.as_user('C');
do $$ begin
  begin perform public.create_staff_invite(pg_temp.v('t')::uuid, 'cashier', 'Friend'); raise exception 'a cashier must not invite'; exception when insufficient_privilege then null; end;
  begin perform public.staff_invites_open(pg_temp.v('t')::uuid); raise exception 'a cashier must not list'; exception when insufficient_privilege then null; end;
  begin perform public.revoke_staff_invite(pg_temp.v('i1')::uuid); raise exception 'a cashier must not cancel'; exception when insufficient_privilege then null; end;
end $$;
reset role;

-- anyone holding the link sees the business and the role; without the link, nothing
set role anon;
do $$ declare r jsonb; begin
  r := public.staff_invite_info(pg_temp.v('k1'));
  assert r->>'status' = 'open' and r->>'business' = 'Invite Shop' and r->>'business_ar' = 'متجر الدعوات' and r->>'role' = 'cashier' and r->>'role_name' = 'Cashier' and r->>'display_name' = 'Noura'
     and (r->>'email_needed')::boolean = false, 'what the link shows: ' || r::text;
  r := public.staff_invite_info(pg_temp.v('k2'));
  assert (r->>'email_needed')::boolean and r->>'email_hint' = 'mo•••@example.com' and r::text !~ 'mona@', 'the address is hinted, not shown: ' || r::text;
  assert public.staff_invite_info('nope')->>'status' = 'unknown' and public.staff_invite_info(repeat('0', 48))->>'status' = 'unknown' and public.staff_invite_info(null)->>'status' = 'unknown', 'a wrong link shows nothing';
  assert not (public.staff_invite_info(repeat('0', 48)) ? 'business'), 'and names no business';
end $$;
reset role;

-- joining: once, with the role chosen, and written in the audit log
set role authenticated;
select pg_temp.as_user('N');
do $$ declare r jsonb; begin
  begin perform public.accept_staff_invite('x'); raise exception 'a wrong link must fail'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.accept_staff_invite(pg_temp.v('k2')); raise exception 'a link for another address must fail'; exception when insufficient_privilege then null; end;
  r := public.accept_staff_invite(pg_temp.v('k1'));
  assert r->>'tenant_id' = pg_temp.v('t') and r->>'role' = 'cashier', 'joined: ' || r::text;
  assert public.is_member(pg_temp.v('t')::uuid) and public.my_role(pg_temp.v('t')::uuid) = 'cashier', 'the new member is a cashier';
  begin perform public.accept_staff_invite(pg_temp.v('k1')); raise exception 'a used link must fail'; exception when sqlstate 'ZT422' then null; end;
  -- the address matches (capital letters do not matter) but this person is already in
  begin perform public.accept_staff_invite(pg_temp.v('k3')); raise exception 'someone already in must not join twice'; exception when sqlstate 'ZT422' then null; end;
  assert public.my_role(pg_temp.v('t')::uuid) = 'cashier', 'and keeps the role they had';
end $$;
select pg_temp.as_user('P');
do $$ begin
  begin perform public.accept_staff_invite(pg_temp.v('k1')); raise exception 'a used link must fail for anyone'; exception when sqlstate 'ZT422' then null; end;
  assert not public.is_member(pg_temp.v('t')::uuid), 'and lets nobody in';
end $$;
-- an invitation made for an address waits until the address is confirmed
select pg_temp.as_user('M');
do $$ begin
  begin perform public.accept_staff_invite(pg_temp.v('k2')); raise exception 'an unconfirmed address must wait'; exception when insufficient_privilege then null; end;
end $$;
reset role;
update auth.users set email_confirmed_at = now() where id = pg_temp.v('M')::uuid;
set role authenticated;
select pg_temp.as_user('M');
do $$ declare r jsonb; begin
  r := public.accept_staff_invite(pg_temp.v('k2'));
  assert r->>'role' = 'manager', 'the manager joined';
end $$;
reset role;
do $$ begin
  assert (select branch_ids from memberships where tenant_id = pg_temp.v('t')::uuid and user_id = pg_temp.v('M')::uuid) = array[pg_temp.v('b')::uuid], 'with the branches chosen';
  assert (select display_name from memberships where tenant_id = pg_temp.v('t')::uuid and user_id = pg_temp.v('N')::uuid) = 'Noura', 'under the name given';
  assert (select count(*) from audit_log where tenant_id = pg_temp.v('t')::uuid and action = 'staff.invite') = 4
     and (select count(*) from audit_log where tenant_id = pg_temp.v('t')::uuid and action = 'staff.join') = 2, 'invitations and joins are in the audit log';
  assert (select pin_hash is null from memberships where tenant_id = pg_temp.v('t')::uuid and user_id = pg_temp.v('N')::uuid), 'no PIN comes with a link';
end $$;

-- cancelled and expired links
set role authenticated;
select pg_temp.as_user('O');
do $$ begin
  perform public.revoke_staff_invite(pg_temp.v('i4')::uuid);
  begin perform public.revoke_staff_invite(pg_temp.v('i1')::uuid); raise exception 'a used invitation is not cancelled'; exception when sqlstate 'ZT422' then null; end;
  assert jsonb_array_length(public.staff_invites_open(pg_temp.v('t')::uuid)) = 1, 'one invitation is still open';
end $$;
select pg_temp.as_user('X');
do $$ begin
  begin perform public.revoke_staff_invite(pg_temp.v('i1')::uuid); raise exception 'another business must not cancel'; exception when insufficient_privilege then null; end;
end $$;
select pg_temp.as_user('P');
do $$ begin
  assert public.staff_invite_info(pg_temp.v('k4'))->>'status' = 'cancelled', 'the link says it was cancelled';
  begin perform public.accept_staff_invite(pg_temp.v('k4')); raise exception 'a cancelled link must fail'; exception when sqlstate 'ZT422' then null; end;
end $$;
reset role;
update staff_invites set expires_at = now() - interval '1 minute' where display_name = 'Noura again';
set role authenticated;
select pg_temp.as_user('P');
do $$ begin
  assert public.staff_invite_info(pg_temp.v('k3'))->>'status' = 'expired', 'the link says it has expired';
end $$;
reset role;

-- the package's number of users: open invitations count, and joining is held to it as well
do $$ declare v_free int; begin
  select max_users into v_free from plans where code = 'free';
  update tenants set plan = 'free', trial_ends_at = now() - interval '1 day' where id = pg_temp.v('t2')::uuid;
  insert into px values ('free', v_free::text);
end $$;
set role authenticated;
select pg_temp.as_user('X');
do $$ begin
  begin perform public.create_staff_invite(pg_temp.v('t2')::uuid, 'cashier', 'One too many'); raise exception 'the free package has no room';
  exception when sqlstate 'ZT422' then assert sqlerrm like 'Your plan allows%', sqlerrm; end;
end $$;
reset role;
-- a link made while there was room cannot be used once the room is gone
update tenants set plan = 'pro', trial_ends_at = now() + interval '10 days' where id = pg_temp.v('t2')::uuid;
set role authenticated;
select pg_temp.as_user('X');
insert into px values ('k9', public.create_staff_invite(pg_temp.v('t2')::uuid, 'cashier', 'Late')->>'token');
reset role;
update tenants set plan = 'free', trial_ends_at = now() - interval '1 day' where id = pg_temp.v('t2')::uuid;
set role authenticated;
select pg_temp.as_user('P');
do $$ begin
  begin perform public.accept_staff_invite(pg_temp.v('k9')); raise exception 'joining must respect the package';
  exception when sqlstate 'ZT422' then assert sqlerrm like 'Your plan allows%', sqlerrm; end;
  assert not public.is_member(pg_temp.v('t2')::uuid), 'nobody joined';
end $$;
reset role;
do $$ begin
  assert (select accepted_at is null from staff_invites where display_name = 'Late'), 'and the link is still unused';
end $$;

\o
\echo 'ALL STAFF INVITE TESTS PASSED'
