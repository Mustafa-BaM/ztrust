-- Subscriptions: trial status, plan limits, free downgrade, paid request → gateway confirmation, owner-only.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;
\o /dev/null
begin;
do $$
declare v_t uuid; r jsonb; v_req uuid; v_b uuid;
begin
  perform set_config('request.jwt.claim.sub', '70000000-0000-0000-0000-000000000001', true);
  v_t := public.create_tenant('{"name":"Sub Shop","country_code":"KW","business_profile":"grocery","business_type":"retail","branch_name":"Main","display_name":"Owner","pin":"4321"}');
  r := public.subscription_status(v_t);
  assert r->>'state' = 'trial' and (r->>'trial_days_left')::int = 14, 'new business starts a 14-day trial: ' || r::text;
  assert (r->'usage'->>'branches')::int = 1 and (r->'usage'->>'users')::int = 1, 'usage counted';

  -- trial is unlimited: a second branch is fine
  insert into branches(tenant_id, code, name) values (v_t, 'B02', 'Second') returning id into v_b;

  -- free plan allows one branch → refused while two are active
  begin r := public.request_plan_change(v_t, 'free'); assert false, 'free with 2 branches must fail';
  exception when sqlstate 'ZT422' then null; end;
  update branches set is_active = false where id = v_b;
  r := public.request_plan_change(v_t, 'free');
  assert r->>'status' = 'active' and (select plan from tenants where id = v_t) = 'free', 'free applies at once';
  -- the limit now blocks a second branch
  begin update branches set is_active = true where id = v_b; assert false, 'plan limit must block';
  exception when sqlstate 'ZT422' then null; end;

  -- paid plan: pending until the gateway confirms
  r := public.request_plan_change(v_t, 'business', 'annual');
  assert r->>'status' = 'pending_payment' and (r->>'amount_cents')::int = 29000, 'annual business = 290 USD: ' || r::text;
  assert (select plan from tenants where id = v_t) = 'free', 'plan unchanged before payment';
  v_req := (r->>'request_id')::uuid;
  assert (public.subscription_status(v_t)->'pending'->>'to_plan') = 'business', 'pending shown';
  -- a new request replaces the old one
  r := public.request_plan_change(v_t, 'starter', 'monthly');
  assert (select status from subscription_events where id = v_req) = 'cancelled', 'old request cancelled';
  v_req := (r->>'request_id')::uuid;
  r := public.activate_subscription(v_req, 'test', 'ref-1');
  assert r->>'status' = 'active' and (select plan from tenants where id = v_t) = 'starter', 'activated';
  assert (select plan_renews_at from tenants where id = v_t) between now() + interval '27 days' and now() + interval '32 days', 'renews in a month';
  assert public.activate_subscription(v_req, 'test', 'ref-1')->>'status' = 'already_active', 'webhook retry is safe';
  assert public.subscription_status(v_t)->>'state' = 'active', 'state active';

  -- ---------------------------------------------------------------- sizes
  assert (select jsonb_object_agg(code, jsonb_build_array(monthly_cents, annual_cents, max_branches, max_users, max_items)) from plans)
       = '{"free":[0,0,1,1,30],"starter":[1500,15000,1,3,3000],"business":[2900,29000,3,5,10000],"pro":[6900,69000,5,15,100000]}'::jsonb, 'price list';
  assert public._plan_price('business','monthly',3) = 2900 and public._plan_price('pro','annual',5) = 69000, 'no price per extra branch';
  -- upgrade straight away: the whole Starter month is still unused, so it is taken off
  r := public.request_plan_change(v_t, 'business', 'monthly');
  assert (r->>'credit_cents')::int between 1490 and 1500 and (r->>'amount_cents')::int + (r->>'credit_cents')::int = 2900, 'unused time credited: ' || r::text;
  perform public.activate_subscription((r->>'request_id')::uuid, 'test', 'ref-2');
  assert (public.plan_position(v_t)->'limits') = '{"branches":3,"users":5,"items":10000}'::jsonb, 'Business: 3 branches, 5 users in all: ' || (public.plan_position(v_t)->'limits')::text;
  update branches set is_active = true where id = v_b;
  insert into branches(tenant_id, code, name) values (v_t, 'B03', 'Third');
  begin insert into branches(tenant_id, code, name) values (v_t, 'B04', 'Fourth'); assert false, 'Business stops at 3 branches';
  exception when sqlstate 'ZT422' then null; end;
  insert into memberships(tenant_id, user_id, role) select v_t, gen_random_uuid(), 'cashier' from generate_series(1, 4);
  begin insert into memberships(tenant_id, user_id, role) values (v_t, gen_random_uuid(), 'cashier'); assert false, 'Business stops at 5 users';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_plan_change(v_t, 'business', 'monthly'); assert false, 'same package';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_plan_change(v_t, 'business', 'monthly', 4); assert false, 'Business cannot be bought for 4';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_plan_change(v_t, 'starter', 'monthly'); assert false, 'Starter does not hold 3 branches';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_plan_change(v_t, 'pro', 'monthly', 6); assert false, 'Pro stops at 5; more is a quote';
  exception when sqlstate 'ZT422' then null; end;
  -- one paid business and two unpaid ones are fine; a third unpaid one is refused
  perform public.create_tenant('{"name":"Second","country_code":"KW","business_profile":"cafe"}');
  perform public.create_tenant('{"name":"Third","country_code":"KW","business_profile":"cafe"}');
  begin perform public.create_tenant('{"name":"Fourth","country_code":"KW","business_profile":"cafe"}'); assert false, 'two unpaid businesses at most';
  exception when sqlstate 'ZT422' then null; end;
  -- halfway through the month the credit is half
  update tenants set plan_renews_at = now() + (now() + interval '1 month' - now()) / 2 where id = v_t;
  r := public.request_plan_change(v_t, 'pro', 'monthly');
  assert (r->>'credit_cents')::int between 1440 and 1500 and (r->>'amount_cents')::int + (r->>'credit_cents')::int = 6900, 'half a month credited: ' || r::text;
  r := public.activate_subscription((r->>'request_id')::uuid, 'test', 'ref-3');
  assert (public.plan_position(v_t)->'limits') = '{"branches":5,"users":15,"items":100000}'::jsonb, 'Pro: 5 branches, 15 users';
  -- moving down: what was paid turns into time on the smaller package, nothing is lost
  r := public.request_plan_change(v_t, 'business', 'monthly');
  assert r->>'status' = 'active' and (r->>'renews_at')::timestamptz between now() + interval '65 days' and now() + interval '76 days', 'credit becomes time: ' || r::text;
  assert (select plan = 'business' and paid_branches = 3 from tenants where id = v_t) and public._plan_credit(v_t) between 6850 and 6900, 'the value is kept: ' || public._plan_credit(v_t);
  -- renewal is possible when it is due
  update tenants set plan_renews_at = now() - interval '1 day' where id = v_t;
  r := public.request_plan_change(v_t, 'business', 'monthly');
  assert r->>'status' = 'pending_payment' and (r->>'amount_cents')::int = 2900, 'renewal at full price: ' || r::text;

  -- ---------------------------------------------------------------- larger than Pro: a quote
  r := '{"name":"Sara","business":"Ten Cafes","phone":"+965 9999 0000","branches":"10","users":"40","lang":"en"}'::jsonb;
  assert public.request_quote(r || jsonb_build_object('tenant_id', v_t))->>'status' = 'received', 'a quote is asked for';
  assert (select phone = '+96599990000' and branches = 10 and tenant_id = v_t from quote_requests), 'the request is kept with its business';
  perform public.request_quote(r || '{"website":"spam"}');
  assert (select count(*) from quote_requests) = 1, 'a robot is answered and not kept';
  begin perform public.request_quote(r - 'phone'); assert false, 'a way to answer is required'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_quote(r || '{"branches":"many"}'); assert false, 'branches is a number'; exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_quote(r || '{"email":"nobody"}'); assert false, 'the e-mail is checked'; exception when sqlstate 'ZT422' then null; end;
  perform public.request_quote(r || jsonb_build_object('tenant_id', gen_random_uuid())); perform public.request_quote(r);
  assert (select count(*) from quote_requests where tenant_id is null) = 2, 'another business cannot be named';
  begin perform public.request_quote(r); assert false, 'three a day from one number'; exception when sqlstate 'ZT422' then null; end;

  -- a stranger cannot change the plan
  perform set_config('request.jwt.claim.sub', '70000000-0000-0000-0000-00000000dead', true);
  begin perform public.request_plan_change(v_t, 'pro'); assert false, 'stranger refused';
  exception when sqlstate 'ZT403' then null; end;
end $$;
-- the plan cannot be edited directly, and the gateway function is not callable by users
do $$ begin
  assert not has_function_privilege('authenticated', 'public.activate_subscription(uuid,text,text)', 'execute'), 'activate is service-only';
  assert has_function_privilege('authenticated', 'public.request_plan_change(uuid,text,text,int)', 'execute') and not has_function_privilege('anon', 'public.request_plan_change(uuid,text,text,int)', 'execute'), 'owners can ask';
  assert not has_function_privilege('authenticated', 'public._plan_credit(uuid)', 'execute') and not has_function_privilege('authenticated', 'public._apply_plan(uuid,text,text,timestamptz,int,int)', 'execute'), 'internals are closed';
  assert has_table_privilege('anon', 'public.plans', 'select'), 'pricing is public';
  assert has_function_privilege('anon', 'public.request_quote(jsonb)', 'execute') and not has_table_privilege('anon', 'public.quote_requests', 'select')
     and not has_table_privilege('authenticated', 'public.quote_requests', 'select') and not has_table_privilege('anon', 'public.quote_requests', 'insert'), 'a quote can be asked for, not read';
end $$;
rollback;
\o
\echo subscriptions_flow ok
