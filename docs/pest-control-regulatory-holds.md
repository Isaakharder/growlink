# Pest Control: regulatory holds and how a wrong link is corrected

Migration 0185 lets the database decide whether a Pest Control chemical that
is linked to a catalog product may be used. This page describes what a hold
blocks, what stays possible, and the only ways a hold caused by wrong data is
corrected. There is no override: no setting, role or tool lets a chemical be
used while the registration that applies to it doesn't permit use.

## Which registration applies

The organization's registration country is set once by an owner or admin on
**Pest Control → Products → Link chemicals**. For a linked chemical, the
registration that applies is the product's registration in that country whose
number is the chemical's own registration number.

- A chemical without a number uses the product's registration in the country
  only when the product has exactly one there.
- A number that matches none of the product's registrations in the country
  makes the chemical **unknown**: it is never judged by another registration
  of the same product.

| Eligibility | Meaning | New jobs and tanks |
|---|---|---|
| Can be used | The applicable registration is `registered` | Allowed |
| No longer sold | GrowLink archived the product for a commercial reason and the applicable registration is still `registered` | Allowed: existing stock can be used |
| Can't be used | The applicable registration is suspended, cancelled or discontinued, or GrowLink archived the product for a regulatory reason | Blocked |
| Unknown | No country set, no registration in the country, the chemical's number matches none, no number while the product has several, an unknown status, or archived without a stated reason | Blocked |
| Not linked | A chemical from before the catalog | Allowed, as before |

A discontinued registration is blocked until verified use-up periods are
recorded; the eligibility function is the single place a use-up period would
be added.

## What a hold blocks, and what stays possible

Blocked, in the database whatever client sends it:

- putting the chemical on a new job, moving a job onto it, or reopening a job that uses it;
- adding a tank to an open job, whether it is sent as started or as already finished;
- removing the chemical's link, relinking it to a product its registration number doesn't match, or editing its registration number.

Still possible:

- closing the tank in use and recording its leftover;
- correcting recorded tanks (each correction is kept in the tank history);
- recording row and valve progress;
- completing the job (stock is deducted once, for what was mixed) or cancelling it;
- an owner or admin recording a tank that was applied before the hold but
  never reached GrowLink, for example one started on a phone that was
  offline. It needs when the tank was applied (not in the future, not before
  the job existed) and a reason of at least 10 characters. It is saved as
  finished, never as a tank in use, with the eligibility at the time and the
  person who recorded it.

Offline work keeps its times. Each tank change stores when it was done on the
device and whether it waited in the offline queue, next to when GrowLink
received it and who sent it. GrowLink's own time is what every check uses. A
tank started offline that reaches GrowLink after a hold is refused like any
other new tank. It stays in the phone's queue with its original time, and an
owner or admin records it as described above if it was applied before the
hold.

## Correcting a hold caused by wrong data

Every correction below is made by a named person, needs a reason, and is kept
in the chemical's link history with the values before and after. None of
them can unblock a chemical whose own registration is suspended, cancelled or
discontinued.

1. **Linked to the wrong product, with the right registration number.** Link
   it to the product its number belongs to (**Link to a different product**).
   While it is held, the new product's registration must match the chemical's
   number. Needs Pest Control edit and IPM edit.

2. **The chemical's own registration number is wrong or missing.** This applies
   when the number matches none of the linked product's registrations in the
   country, or the number is missing and the product has several. An owner or
   admin uses **Correct registration number** and enters the number from the
   label, with a reason. The number must be a registration in the country that
   the catalog lists:
   - If it is one of the linked product's registrations, eligibility is then
     judged by that registration. A suspended one stays blocked.
   - If it belongs to another product, the chemical stays blocked until it is
     linked to that product (step 1).

   This correction isn't offered when the chemical's number already matches a
   registration of the linked product: that registration's status is what
   applies.

3. **Both the link and the number are wrong.** Correct the number first
   (step 2), then relink (step 1). The chemical is blocked until both are done.

4. **The catalog itself is wrong**, for example a registration status, or an
   archive recorded as regulatory instead of commercial. Ask GrowLink through a
   catalog correction request. GrowLink staff publish a corrected version,
   which is versioned and needs multi-factor authentication. Every linked
   chemical then follows the corrected information.

Not possible, by design: removing a held chemical's link, editing a held
chemical's registration number outside step 2, or reactivating a deactivated
chemical to clear a hold. Deactivating and reactivating don't change
eligibility.

## Races

The job and tank checks lock the chemical, its link, the product and the
organization's settings before reading them. Every writer of those rows locks
the same rows, so whichever change commits second sees the first. This is
tested with two real PostgreSQL sessions in
`server/src/routes/__tests__/pestRegulatoryEligibility.concurrency.pg.test.ts`.
That test runs when `GROWLINK_TEST_PG_BIN` names a local PostgreSQL `bin`
folder, and it creates and deletes its own throwaway cluster.
