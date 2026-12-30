# Stale Owner Names in the Catalogue

> An invented example for the demo shop. It names no commits, because there are none.

**Date:** 2026-09-14

## Were We Affected?

**Yes, in production, between 09:12 and 09:58 UTC.** Product pages showed the previous name of
an owner for up to 70 seconds after each change. No data was lost and nothing was charged
wrongly.

## What Each Person Has to Run

Nothing. The old entries expired on their own.

## What Happened

- **09:12** — A one-off script started correcting the spelling of 4,000 user names. It wrote to
  the users store directly.
- **09:20** — Support forwarded the first report: an owner had a new name on the profile page
  of one browser tab and the old one in the catalogue.
- **09:31** — We suspected the catalogue's own cache and refreshed one product with
  `Cache-Control: no-cache`. It showed the right name, which looked like proof. It was not: the
  header also refreshes the owner's entry.
- **09:44** — The `users-service` log had no `Invalidation removed` line for any of the changed
  users, so the writes had never passed through the service.
- **09:58** — The script finished, and the last old entry expired a minute later.

## How It Reached Us

The cached copy of a user is dropped by `UsersService`, after each write that goes through it.
The script wrote past it, so nothing dropped the copies, and `products-service` kept reading them
until their TTL ran out: 60 seconds for the user, and 10 more for the composed product page.

## What Changed as a Result

- The script now calls `PUT /v1/users/:id`, one request per user, like any other client.
- The review checklist for one-off scripts asks one new question: does it write data that a
  service caches?
- The database user for scripts can read the users store and no longer write to it.

## What Would Still Not Be Caught

- A script that runs with a service's own database user.
- A new write path inside `users-service` that forgets to go through `UsersService`. Only review
  catches that.
- Staleness itself. Nothing alerts on it; a person has to notice.
