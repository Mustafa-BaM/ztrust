# Deploying the database to a new Supabase project

Run the four files in **SQL Editor → New query**, in order, each with **Run**:
`part1.sql` → `part2.sql` → `part3.sql` → `part4.sql` → `part5.sql`.

`part7.sql` (migration 0038: advances can be changed and cancelled, customers can be archived) can be applied on its own to a database that already has parts 1–6.

`part6.sql` (migrations 0033–0037: countries and currencies, tasks and priorities, package limits, report views, expense accounts) can be applied on its own to a database that already has parts 1–5.

`part8.sql` (migration 0039: packages priced by branch) can be applied on its own to a database that already has parts 1–7. Order for going live:
`part8.sql` first, then the app, then the site (`node site/build.mjs` stops if the prices table is still the old one). Businesses already paying are moved to the package
that holds everything they had until they renew; requests waiting for payment at the old prices are cancelled.

`part9.sql` (migration 0040: selling never stops because of the package, 14-day trial) can be applied on its own to a database that already has parts 1–8.

`part10.sql` (migration 0041: Free sells only, Business 3 branches / 5 users, Pro 5 branches / 15 users, what only Pro opens, quote requests) can be applied on its own to a database that already has parts 1–9. Same order: `part10.sql`, then the app, then the site.
Quote requests are read in Table Editor → `quote_requests`; no e-mail is sent for them.

`part50.sql` (migration 0050, numbered apart from the package migrations so the two never collide: errors from the app kept for the operator, approval PINs out of reach of staff, staff cannot raise their own access,
credit limits, webhook addresses, fixed search path) can be applied on its own to a database that already has parts 1–9. Apply it before the app
that goes with it; the app from before keeps working on it. To read the errors: `select last_seen, hits, kind, route, app_version, message from
client_errors order by last_seen desc limit 50;` in the SQL editor. The Edge Functions `invite-staff` and `dispatch-events` changed with it
(`supabase functions deploy invite-staff dispatch-events`).

`part51.sql` (migration 0051: cash moves only inside the person's own open shift; store credit, exchanges, refunds and payment links cannot create money;
an item outside the catalogue needs approval; expenses and supplier payments can come from the safe; sales made without internet keep their time and price)
and `part52.sql` (migration 0052: the tax return by rate, zero-rated and exempt apart) need every part up to 50, in this order, and go in before the app that goes with them.
What staff will notice: a cash sale, refund or collection asks for an open shift, and an expense paid from the drawer lowers the cash expected at closing.

`part60.sql` (migration 0060, numbered apart again: the service charge and staff tips, moving a table's order and putting two tables on one bill,
the owner's download of all data, two-step sign-in) needs every part up to 52 and goes in before the app that goes with it. Run it as one transaction.
It starts by checking that it may read and delete `auth.mfa_factors` and stops before changing anything if not, because every screen asks that table
whether a second step is waiting. It changes `complete_sale`, `cash_move`, `shift_summary`, `_kitchen_from_sale`, `is_member`, `my_role`,
`can_see_branch`, `set_my_pin` and `create_tenant` in place, and the policies `at_read` (attendance) and `dl_read` (deliveries), and stops with a
clear message if one of them no longer has the text it looks for.
Nothing changes for a business until it uses the new settings. Two-step sign-in also needs TOTP switched on in the dashboard:
Authentication → Multi-Factor → Authenticator app (TOTP): enabled. Without it the app's "Switch on" button reports an error and nothing else is affected.
When someone switches it on, the sign-in service ends their sessions on other devices: those ask for the password and then the code; sales waiting
on a device stay there and are sent after the code.
After it: `select count(*) from accounts where system_key = 'tips_payable'` equals the number of businesses;
`select proname from pg_proc where pronamespace = 'public'::regnamespace and proname in ('is_member','my_role','can_see_branch','set_my_pin','create_tenant') and prosrc not like '%_mfa_ok()%'`
returns no rows; and, signed in as an existing member, the app still lists the business (a quick read of `memberships` is enough).

`part61.sql` (migration 0061: receipt printers on the shop network, for printing through the Branch Hub and opening the cash drawer) needs
part 60 and goes in before the app that goes with it. Run it as one transaction. It adds the table `receipt_printers` with its policies and
changes `hub_config` in place so the hub is told the printers; it stops with a clear message if `hub_config` no longer has the text it looks for.
Running it twice changes nothing. A hub older than 0.3.0 ignores the new list and keeps working.
After it: `select count(*) from pg_policy where polrelid = 'public.receipt_printers'::regclass` is 2, and
`select position('receipt_printers' in pg_get_functiondef('public.hub_config(text, text)'::regprocedure)) > 0` is true.

`part62.sql` (migration 0062: staff join with a link, no e-mail sending and no edge function) needs part 60 and goes in before the app that
goes with it. Run it as one transaction. It adds the table `staff_invites` (closed to the app: functions only) and five functions:
`create_staff_invite`, `staff_invites_open`, `revoke_staff_invite`, `staff_invite_info` (the only one open to visitors who are not signed in)
and `accept_staff_invite`. It changes no existing function. Running it twice changes nothing.
After it: `select count(*) from information_schema.role_table_grants where table_name = 'staff_invites' and grantee in ('anon','authenticated')` is 0,
and `select public.staff_invite_info(repeat('0', 48))->>'status'` is `unknown`.
With e-mail confirmation on, add `<app address>/join/*` to Authentication → URL configuration → Redirect URLs, so that an invitation
confirmed on another device ends at the invitation.

`part63.sql` (migration 0063: speed as data grows, deposits in the payment reports, and rights) needs part 62. Run it as one transaction, outside
busy hours: it adds indexes, and a table cannot be written while its index is built (seconds on a small database). Running it twice changes
nothing. The app that goes with it also works without it. It adds indexes on links between records; rewrites the read rules so that rights are looked
up once per query (who reads what stays the same, except that a deposit on a work order can now be read by whoever may read the work order, so the
payment reports count it); recreates four report views; closes `promo_allowance`, `role_has` and `role_limit` to the app; and checks a staff link
without an address again when it is used.
After it: `select count(*) from pg_policy where polcmd = 'r' and polrelid = 'public.sales'::regclass and pg_get_expr(polqual, polrelid) ~ 'my_branch_ids'` is 1,
and `select reloptions from pg_class where relname in ('v_daily_sales','v_hourly_sales','v_rep_sales','v_rep_customer_sales')` shows `security_invoker=true` four times.

After part 50, and after every part applied later, this must return no rows. A row means a later change brought back a function
that checks approval PINs against the staff table, where the hash no longer is, and approvals by PIN would be refused:
`select proname from pg_proc where pronamespace = 'public'::regnamespace and prosrc ~ 'crypt\(p_pin, m\.pin_hash\)';`
A new migration that recreates `_require`, `approve_po` or `post_journal_draft` must start from the version in migration 0050.

`part5.sql` (migrations 0030–0032: sample data per business type, gym calendar default, subscriptions and plans) can be applied on its own to a database that already has parts 1–4.

For e-mail to reach customers: Authentication → URL Configuration (Site URL and Redirect URLs = the app address) and Authentication → SMTP (the built-in sender only writes to members of the Supabase organization).

They are the 29 migrations in `supabase/migrations`, split where an enum value added in one migration is used by the next
(PostgreSQL does not allow that inside one transaction). Each part was tested as a single transaction on a fresh database.
Regenerate after adding migrations; for later updates run only the new migration files.

## Hosting status (handoff)
- Supabase project ref: `xmjoqkuelerctfjqmsqo` (`https://xmjoqkuelerctfjqmsqo.supabase.co`) — created, database still EMPTY.
- The Supabase connector must be authorized for the organization that owns this project (reconnect it and pick that organization).
- Next steps for the session:
  1. Apply part1 → part4 (each in one run; e.g. a notebook with one cell per part, run in order) and check 111 public tables / 191 functions.
  2. Auth: disable "Confirm email" for the pilot; set Site URL to the Cloudflare Pages URL.
  3. Frontend: Cloudflare Pages from GitHub `Mustafa-BaM/ztrust`, branch `z-trust-mvp`, root `app`, build `npm ci && npm run build`, output `dist`,
     env `VITE_SUPABASE_URL=https://xmjoqkuelerctfjqmsqo.supabase.co`, `VITE_SUPABASE_ANON_KEY=<publishable key>`, `VITE_PUBLIC_APP_URL=<pages URL>`.
  4. GitHub Actions: nightly `pg_dump` backup to a private repo, daily keep-alive query (free projects pause after 7 days idle).
