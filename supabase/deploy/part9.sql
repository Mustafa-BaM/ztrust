-- Z Trust · migration 0040: selling never stops because of the package; the trial is 14 days.
-- Apply to a database that already has parts 1–8. Running it twice changes nothing more.

-- ===== 20261118000040_trial_and_selling.sql =====
-- A business is never stopped from selling because of its package, and the trial is 14 days.
-- Over the limits (a trial that ended, a move to a smaller package, a paid period that lapsed) nothing more can be added:
-- items_plan_limit, memberships_plan_limit and branches_plan_limit still hold. Sales carry on, and the app says what is over.

drop trigger if exists sales_plan_gate on public.sales;
drop function if exists public.sale_plan_gate();

alter table public.tenants alter column trial_ends_at set default now() + interval '14 days';

-- businesses that signed up in the last 14 days get the longer trial too
do $$ begin
  perform set_config('zt.trusted', 'on', true);
  update public.tenants set trial_ends_at = created_at + interval '14 days'
   where plan = 'trial' and created_at > now() - interval '14 days' and trial_ends_at < created_at + interval '14 days';
  perform set_config('zt.trusted', 'off', true);
end $$;
