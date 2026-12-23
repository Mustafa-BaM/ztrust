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

  -- ---------------------------------------------------------------- branches are paid for
  assert public._plan_price('business','monthly',1) = 2900 and public._plan_price('business','monthly',2) = 4400 and public._plan_price('business','monthly',3) = 5900
     and public._plan_price('pro','monthly',1) = 6900 and public._plan_price('pro','monthly',3) = 6900 and public._plan_price('pro','monthly',10) = 15300
     and public._plan_price('pro','monthly',20) = 27300 and public._plan_price('pro','annual',4) = 81000, 'price list by branches';
  assert not exists (select 1 from plans where max_users is null or max_items is null or max_branches is null), 'no package is unlimited';
  -- upgrade straight away: the whole Starter month is still unused, so it is taken off
  r := public.request_plan_change(v_t, 'business', 'monthly', 2);
  assert (r->>'credit_cents')::int between 1490 and 1500 and (r->>'amount_cents')::int + (r->>'credit_cents')::int = 4400, 'unused time credited: ' || r::text;
  perform public.activate_subscription((r->>'request_id')::uuid, 'test', 'ref-2');
  assert (public.plan_position(v_t)->'limits') = '{"branches":2,"users":30,"items":10000}'::jsonb, 'limits follow paid branches: ' || (public.plan_position(v_t)->'limits')::text;
  update branches set is_active = true where id = v_b;                                             -- the second branch now fits
  begin insert into branches(tenant_id, code, name) values (v_t, 'B03', 'Third'); assert false, 'third branch is not paid for';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_plan_change(v_t, 'business', 'monthly', 2); assert false, 'same package, same branches';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_plan_change(v_t, 'business', 'monthly', 1); assert false, 'cannot pay for fewer branches than are open';
  exception when sqlstate 'ZT422' then null; end;
  begin perform public.request_plan_change(v_t, 'business', 'monthly', 4); assert false, 'Business stops at 3';
  exception when sqlstate 'ZT422' then null; end;
  -- one more branch: only the difference is due
  r := public.request_plan_change(v_t, 'business', 'monthly', 3);
  assert (r->>'amount_cents')::int between 1500 and 1510, 'only the extra branch is due: ' || r::text;
  begin perform public.request_plan_change(v_t, 'pro', 'monthly', 21); assert false, 'Pro stops at 20';
  exception when sqlstate 'ZT422' then null; end;
  -- one paid business and two unpaid ones are fine; a third unpaid one is refused
  perform public.create_tenant('{"name":"Second","country_code":"KW","business_profile":"cafe"}');
  perform public.create_tenant('{"name":"Third","country_code":"KW","business_profile":"cafe"}');
  begin perform public.create_tenant('{"name":"Fourth","country_code":"KW","business_profile":"cafe"}'); assert false, 'two unpaid businesses at most';
  exception when sqlstate 'ZT422' then null; end;
  -- halfway through the month the credit is half
  update tenants set plan_renews_at = now() + (now() + interval '1 month' - now()) / 2 where id = v_t;
  r := public.request_plan_change(v_t, 'pro', 'monthly', 10);
  assert (r->>'credit_cents')::int between 2190 and 2200 and (r->>'amount_cents')::int between 13100 and 13110, 'half a month credited: ' || r::text;
  r := public.activate_subscription((r->>'request_id')::uuid, 'test', 'ref-3');
  assert (public.plan_position(v_t)->'limits'->>'branches')::int = 10, 'ten branches paid';
  -- moving down: what was paid turns into time on the smaller package, nothing is lost
  r := public.request_plan_change(v_t, 'business', 'monthly', 2);
  assert r->>'status' = 'active' and (r->>'renews_at')::timestamptz between now() + interval '95 days' and now() + interval '110 days', 'credit becomes time: ' || r::text;
  assert (select plan = 'business' and paid_branches = 2 from tenants where id = v_t) and public._plan_credit(v_t) between 15200 and 15300, 'the value is kept: ' || public._plan_credit(v_t);
  -- renewal is possible when it is due
  update tenants set plan_renews_at = now() - interval '1 day' where id = v_t;
  r := public.request_plan_change(v_t, 'business', 'monthly', 2);
  assert r->>'status' = 'pending_payment' and (r->>'amount_cents')::int = 4400, 'renewal at full price: ' || r::text;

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
end $$;
rollback;
\o
\echo subscriptions_flow ok
