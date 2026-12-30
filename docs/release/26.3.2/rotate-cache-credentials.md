# Rotate the Shared Cache Passwords

> An invented example for the demo shop: an operation written down for release 26.3.2.

## When It Runs

After the version promotion is synced and healthy, inside the same release window. The cache
goes first, then the services.

The cache server reads its ACL file only when it starts, so new passwords need a restart. The
server keeps nothing on disk, so **the restart empties the cache and the recalculations
queue.** That is why this waits for a window.

## Preconditions

The queue is empty. The answer must be `(integer) 0`; if it is not, wait 30 seconds and ask
again.

```bash
kubectl -n team-workspace-prod exec deploy/cache -- \
  valkey-cli --user products-sync-service --pass "$OLD_SYNC_PASSWORD" \
  SCARD products-sync-service_queue
```

Three new passwords exist in the secret manager, one per service, long and random.

## The Commands

1. Put the new passwords in the `cache-credentials` Secret and their SHA-256 hashes in the ACL
   file, in **one** change, and sync it. Nothing restarts yet.

   ```bash
   printf '%s' "$NEW_SYNC_PASSWORD" | shasum -a 256
   ```

2. Restart the cache. Expected: `deployment "cache" successfully rolled out`.

   ```bash
   kubectl -n team-workspace-prod rollout restart deploy/cache
   kubectl -n team-workspace-prod rollout status deploy/cache
   ```

3. Restart the three services, so they read the new passwords.

   ```bash
   kubectl -n team-workspace-prod rollout restart \
     deploy/users-service deploy/products-service deploy/products-sync-service
   ```

## How Long It Takes

About three minutes. Between steps 2 and 3 the services cannot log in to the cache: reads go to
the source of truth and are slower, and `POST /v1/recalculations` answers
`503 CACHE_UNAVAILABLE`. Nothing fails for a customer.

## How to Verify

The **old** password is refused. This check fails if the rotation did nothing:

```bash
kubectl -n team-workspace-prod exec deploy/cache -- \
  valkey-cli --user products-sync-service --pass "$OLD_SYNC_PASSWORD" PING
# WRONGPASS invalid username-password pair or user is disabled.
```

Then `/health` of each service shows `"store": "redis"` and `"disabled": false`.

## How to Roll Back

Put the old passwords and hashes back in one change, then repeat steps 2 and 3. This empties the
cache a second time. Recalculations that were queued after the precondition check are lost either
way: post them again.

## Rehearsal

Run on `test` on 2026-08-27: 2 minutes 40 seconds, no customer-visible errors.
