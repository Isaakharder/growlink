# Database security checks

`db-access-audit.sql` is a read-only audit of what customers (the `anon` and
`authenticated` roles, and `PUBLIC`) can reach in the database directly,
bypassing the GrowLink server. It returns one row per violation of the access
model described at the top of the file; an empty result means none were found.

Run it against the linked project (it opens a read-only transaction and rolls
back, so it changes nothing):

```
supabase db query --linked -o json -f scripts/security/db-access-audit.sql
```

Run it before and after applying any migration. Every row it reports is either
a regression to fix with the narrowest grant or revoke, or a deliberate change
to the access model that should be reflected in the audit, in
`server/src/__tests__/databaseAccessLockdown.pglite.test.ts` and in
`client/src/lib/__tests__/directDatabaseAccess.contract.test.ts`.

The output can name tables, functions and storage buckets. Share it privately,
not in public issues or pull requests.

GrowLink Owner MFA and its recovery: see
[platform-owner-mfa-recovery.md](platform-owner-mfa-recovery.md).
