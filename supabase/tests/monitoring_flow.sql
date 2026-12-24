-- Errors reported by the app: counted once per day, capped, unreadable through the API, and no business recorded for a stranger.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null

create temp table c(k text primary key, v text);
grant all on c to authenticated, anon, service_role;
create or replace function pg_temp.v(text) returns text language sql as $$ select v from c where k = $1 $$;
create or replace function pg_temp.refused(q text) returns text language plpgsql as $$
begin execute q; return 'allowed'; exception when others then return sqlstate; end $$;
do $$ declare f record; begin for f in select p.oid::regprocedure s from pg_proc p where p.pronamespace = pg_my_temp_schema() loop execute format('grant execute on function %s to public', f.s); end loop; end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', '91111111-1111-1111-1111-111111111111', false);
insert into c values ('t', public.create_tenant('{"name":"Watch House","country_code":"KW","business_type":"retail","branch_name":"Main","display_name":"Owner","pin":"7777"}')::text);
reset role;
delete from client_errors;

-- signed out: an error is kept, the same one again is only counted
set role anon;
select set_config('request.jwt.claim.sub', '', false);
select public.log_client_error(jsonb_build_object('kind', 'error', 'message', 'x is not a function', 'stack', E'TypeError: x is not a function\n    at Pos (index.js:10:5)', 'route', '/pos', 'version', 'abc1234', 'lang', 'ar', 'ua', 'TestBrowser/1.0'));
select public.log_client_error(jsonb_build_object('kind', 'error', 'message', 'x is not a function', 'stack', E'TypeError: x is not a function\n    at Pos (index.js:10:5)', 'route', '/pos'));
-- nothing useful, a made-up kind, a business id that is not an id, a business the caller is not in: none of them raises
select public.log_client_error('{}'::jsonb);
select public.log_client_error(jsonb_build_object('message', '   '));
select public.log_client_error(jsonb_build_object('kind', 'drop table', 'message', 'odd kind', 'tenant', 'not-a-uuid'));
select public.log_client_error(jsonb_build_object('message', 'stranger', 'tenant', pg_temp.v('t')));
select public.log_client_error(jsonb_build_object('message', repeat('m', 5000), 'stack', repeat('s', 50000), 'route', repeat('r', 900), 'ua', repeat('u', 5000)));
do $$ begin
  assert pg_temp.refused('select count(*) from public.client_errors') = '42501', 'the list cannot be read through the API';
  assert pg_temp.refused($q$insert into public.client_errors(fingerprint, message) values ('x', 'y')$q$) = '42501', 'nor written to directly';
end $$;
reset role;
do $$ declare r client_errors%rowtype; begin
  assert (select count(*) from client_errors) = 4, 'four different errors kept, the empty ones dropped';
  select * into r from client_errors where message = 'x is not a function';
  assert r.hits = 2, 'the same error twice is one row counted twice';
  assert r.route = '/pos' and r.app_version = 'abc1234' and r.lang = 'ar' and r.user_id is null and r.tenant_id is null, 'what was sent is kept';
  assert (select kind from client_errors where message = 'odd kind') = 'error', 'an unknown kind is stored as a plain error';
  assert (select tenant_id is null from client_errors where message = 'stranger'), 'a stranger cannot attach a business to an error';
  select * into r from client_errors where message like 'mmm%';
  assert length(r.message) = 500 and length(r.stack) = 4000 and length(r.route) = 120 and length(r.user_agent) = 300, 'long texts are cut';
end $$;

-- a member: the business and the person are recorded
set role authenticated;
select set_config('request.jwt.claim.sub', '91111111-1111-1111-1111-111111111111', false);
select public.log_client_error(jsonb_build_object('kind', 'render', 'message', 'member fault', 'tenant', pg_temp.v('t')));
reset role;
do $$ begin
  assert (select tenant_id::text = pg_temp.v('t') and user_id = '91111111-1111-1111-1111-111111111111' and kind = 'render' from client_errors where message = 'member fault'), 'a member''s error carries the business';
end $$;

-- a flood from signed-out callers stops at 100 different errors a day and leaves room for signed-in ones; known ones are still counted; old rows go after 60 days
insert into client_errors(day, fingerprint, message) values (current_date - 90, 'old', 'very old');
set role anon;
select set_config('request.jwt.claim.sub', '', false);
select public.log_client_error(jsonb_build_object('message', 'flood ' || g)) from generate_series(1, 400) g;
select public.log_client_error(jsonb_build_object('kind', 'error', 'message', 'x is not a function', 'stack', E'TypeError: x is not a function\n    at Pos (index.js:10:5)', 'route', '/pos'));
set role authenticated;
select set_config('request.jwt.claim.sub', '91111111-1111-1111-1111-111111111111', false);
select public.log_client_error(jsonb_build_object('message', 'member during the flood'));
reset role;
do $$ begin
  assert exists (select 1 from client_errors where message = 'member during the flood'), 'a signed-in person''s error is still kept while signed-out callers flood';
  delete from client_errors where message = 'member during the flood';
  assert (select count(*) from client_errors where day = current_date and user_id is null) = 100, 'no more than 100 different errors a day from signed-out callers';
  assert (select count(*) from client_errors where day = current_date and user_id is not null) = 1, 'the signed-in ones are counted apart';
  assert (select hits from client_errors where message = 'x is not a function') = 3, 'a known error is still counted during a flood';
  assert not exists (select 1 from client_errors where message = 'very old'), 'rows older than 60 days are removed';
  -- every function in the schema now has a fixed search path
  assert not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
                      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) x where x like 'search_path=%')
                      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')), 'no function is left with the caller''s search path';
end $$;
delete from client_errors;
\o
select 'ALL MONITORING AND HARDENING TESTS PASSED';
