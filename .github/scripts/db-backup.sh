#!/usr/bin/env bash
# Dumps the database, checks that the dump can be read back, encrypts it, and proves the encrypted file opens again.
# Only the encrypted file is left behind. Needs DB_URL and BACKUP_PASSPHRASE in the environment; PG_BIN may point at the client tools.
#
# To restore:   gpg --decrypt ztrust-YYYY-MM-DD.dump.gpg > ztrust.dump      (asks for the passphrase)
#               pg_restore --no-owner --no-privileges --clean --if-exists -d "<database URL>" ztrust.dump
# Into a new project: first turn on the extensions btree_gist and pgcrypto (Database → Extensions, schema "extensions");
# the dump holds the schemas public, auth and zt_guard. "schema public already exists" during the restore is expected.
set -euo pipefail
[ -n "${DB_URL:-}" ] || { echo "::error::The secret SUPABASE_DB_URL is not set. Nothing was backed up."; exit 1; }
[ "${#BACKUP_PASSPHRASE}" -ge 20 ] 2>/dev/null || { echo "::error::The secret BACKUP_PASSPHRASE is missing or shorter than 20 characters. A backup is never stored unencrypted, so nothing was backed up."; exit 1; }
bin="${PG_BIN:+$PG_BIN/}"
out="ztrust-$(date -u +%Y-%m-%d).dump"

"${bin}pg_dump" "$DB_URL" --no-owner --no-privileges --schema=public --schema=auth --schema=zt_guard -Fc -f "$out"

# a dump that cannot be listed, or that holds no table data, is not a backup
list=$("${bin}pg_restore" --list "$out")
tables=$(grep -c ' TABLE DATA ' <<<"$list" || true)
[ "$tables" -ge "${MIN_TABLES:-50}" ] || { echo "::error::The dump lists only $tables tables with data (expected at least ${MIN_TABLES:-50})."; rm -f "$out"; exit 1; }
for must in 'TABLE DATA public tenants' 'TABLE DATA public sales' 'TABLE DATA public journal_lines' 'TABLE DATA auth users'; do
  grep -q " $must " <<<"$list" || { echo "::error::The dump does not hold: $must"; rm -f "$out"; exit 1; }
done
# the counters behind the limit on wrong PIN tries live in their own schema; approvals by PIN do not work without them
if grep -q ' FUNCTION public _pin_match(' <<<"$list" && ! grep -q ' SEQUENCE zt_guard ' <<<"$list"; then
  echo "::error::The dump does not hold the zt_guard schema."; rm -f "$out"; exit 1
fi
sum=$(sha256sum "$out" | cut -d' ' -f1)

gpg --batch --yes --quiet --pinentry-mode loopback --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 \
    --passphrase-fd 3 -o "$out.gpg" "$out" 3<<<"$BACKUP_PASSPHRASE"
# the encrypted file must open with the passphrase and give back exactly what went in
back=$(gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$out.gpg" 3<<<"$BACKUP_PASSPHRASE" | sha256sum | cut -d' ' -f1)
rm -f "$out"
[ "$back" = "$sum" ] || { echo "::error::The encrypted backup did not decrypt to the same file."; rm -f "$out.gpg"; exit 1; }
echo "Backup ready: $out.gpg ($(du -h "$out.gpg" | cut -f1)), $tables tables with data, encrypted and verified."
