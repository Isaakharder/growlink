# GrowLink Owner: multi-factor authentication and recovery

GrowLink Owner's sensitive platform operations need a session that has passed
multi-factor authentication (Supabase `aal2`). These are staff management, and
publishing and archiving in the central catalog. The factor is a standard
Supabase Auth TOTP factor: a code from an authenticator app. Customers are never
asked to enroll.

GrowLink has **no MFA bypass**: no recovery codes, no override setting, no
support route. Recovery uses only Supabase's own administrative tools. Those can
be reached only by someone who can sign in to the Supabase project (the project
owner), or who holds the service-role key. So the real protection for Owner is
the security of the accounts around GrowLink.

## Before anything goes wrong

1. **Keep a backup of the authenticator.** When you enroll on `/admin/staff`,
   also save the setup key (shown under "Can't scan it?") in your password
   manager, or scan the QR code on a second device at the same time. Either one
   produces the same codes. With a backup you never need the procedure below.
2. **Protect the accounts that can remove a factor.** Turn on MFA for:
   - the Supabase account that owns the project;
   - the Railway account, which holds `PLATFORM_OWNER_USER_IDS` and the
     service-role key;
   - the GitHub account that can merge to `main`.

   Anyone with one of these accounts can already change who Owner is, so they
   matter more than the authenticator.
3. Never store the service-role key anywhere other than the server's
   environment and your own local `.env`.

## If the authenticator is lost (no backup)

Only the Owner, or the Supabase project owner acting for them, may do this.
Confirm the request in person or over a trusted channel first; never act on an
email or chat message alone.

1. **Change the Owner account's password** if the phone may have been stolen.
   A stolen phone alone isn't enough to sign in, but don't leave the password
   unchanged.
2. **Remove the lost factor** with one of Supabase's supported admin methods:

   - **Supabase dashboard (SQL editor).** Sign in to the Supabase dashboard,
     open the project, then the SQL editor, and run:

     ```sql
     -- Check first: the Owner's factors
     select id, factor_type, status, created_at
       from auth.mfa_factors
      where user_id = '<owner user id>';

     -- Remove them
     delete from auth.mfa_factors where user_id = '<owner user id>';
     ```

     The Owner's user id is the value of `PLATFORM_OWNER_USER_IDS` on Railway.

   - **Supabase Auth admin API.** This runs on a trusted machine with the
     service-role key, read from the environment and never printed or
     committed:

     ```js
     const { data } = await supabase.auth.admin.mfa.listFactors({ userId: OWNER_ID });
     for (const f of data.factors) {
       await supabase.auth.admin.mfa.deleteFactor({ id: f.id, userId: OWNER_ID });
     }
     ```

   Some versions of the dashboard also offer this on the user's page under
   Authentication → Users. It does the same thing.

3. **End the old sessions.** The Owner should sign out of GrowLink everywhere
   and sign in again. If a device may be compromised, also end the Owner's
   sessions in the SQL editor:

   ```sql
   delete from auth.sessions where user_id = '<owner user id>';
   ```

4. **Enroll again.** The Owner signs in to GrowLink, opens `/admin/staff`,
   chooses "Set up authenticator app" and, this time, keeps a backup (see
   above).
5. **Check.** In the SQL editor (read-only), confirm there is exactly one
   verified factor:

   ```sql
   select factor_type, status, created_at from auth.mfa_factors where user_id = '<owner user id>';
   ```

   Then review `/admin/staff` → History, to confirm nobody changed staff
   permissions in the meantime.

## What a lost factor does and doesn't affect

- Only staff management (and, once the catalog exists, publishing and
  archiving by the Owner) is unavailable until recovery.
- Customers, delegates' existing permissions and platform-admin pages work as
  normal.
- Removing a factor never changes platform permissions or their history.

## If a delegate loses their authenticator

Delegates need MFA only for publish and archive. Use the same factor removal
for the delegate's user id, after confirming who is asking. Their platform
permissions don't change. To stop a delegate entirely, revoke their permissions
on `/admin/staff` instead. That takes effect on their next request.

Keep real user ids, emails and keys out of this repository (it is public): use
them only in the dashboard or on your own machine.
