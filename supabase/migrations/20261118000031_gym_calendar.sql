-- Gyms book classes and personal-training sessions: the calendar is on by default (the till already opens in calendar mode).
update public.business_profiles set modules = modules || '{"appointments": 2}'::jsonb where key = 'gym';
