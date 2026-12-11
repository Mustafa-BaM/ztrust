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
  assert r->>'state' = 'trial' and (r->>'trial_days_left')::int = 7, 'new business starts a 7-day trial: ' || r::text;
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
  assert r->>'status' = 'pending_payment' and (r->>'amount_cents')::int = 19000, 'annual business = 190 USD: ' || r::text;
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

  -- a stranger cannot change the plan
  perform set_config('request.jwt.claim.sub', '70000000-0000-0000-0000-00000000dead', true);
  begin perform public.request_plan_change(v_t, 'pro'); assert false, 'stranger refused';
  exception when sqlstate 'ZT403' then null; end;
end $$;
-- the plan cannot be edited directly, and the gateway function is not callable by users
do $$ begin
  assert not has_function_privilege('authenticated', 'public.activate_subscription(uuid,text,text)', 'execute'), 'activate is service-only';
  assert has_table_privilege('anon', 'public.plans', 'select'), 'pricing is public';
end $$;
rollback;
\o
\echo subscriptions_flow ok
