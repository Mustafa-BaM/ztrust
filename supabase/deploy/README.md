# Deploying the database to a new Supabase project

Run the four files in **SQL Editor → New query**, in order, each with **Run**:
`part1.sql` → `part2.sql` → `part3.sql` → `part4.sql`.

They are the 29 migrations in `supabase/migrations`, split where an enum value added in one migration is used by the next
(PostgreSQL does not allow that inside one transaction). Each part was tested as a single transaction on a fresh database.
Regenerate after adding migrations; for later updates run only the new migration files.
