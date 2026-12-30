# Should the Recalculations Queue Move to Redis Streams?

> An invented example for the demo shop.

**Date:** 2026-08-20

## The Question

Would Redis Streams with a consumer group stop `products-sync-service` from losing queued
recalculations when it crashes in the middle of a batch, or when the cache restarts?

## The Verdict

**No, as of August 2026: we keep the Set.** Streams would fix the crash: an entry stays pending
until the worker acknowledges it. They would not fix the restart, because the shared cache runs
without persistence and a stream is lost with everything else. The full benefit needs a second,
persistent server, and what it would save is a recalculation that anybody can post again.

## How It Was Investigated

A throwaway worker on a local cache server, 500 categories, killed after the first batch of 100:

| | Set (`SPOP`) | Stream (`XREADGROUP`, `XACK`) |
| --- | --- | --- |
| Lost when the worker is killed | up to 100 | 0, claimed again after 30 s |
| Lost when the cache restarts | everything queued | everything queued |
| The same category posted five times | recalculated once | recalculated five times |

The third row was the surprise. A Set removes duplicates and a stream does not, so the worker
would need its own check, which is a second structure to keep consistent.

## What Would Change the Answer

- A queue on this cache that holds work nobody can post again, such as an order or a payment.
- A persistent Redis-compatible server that the team already runs for another reason.
- Recalculations that take minutes, so that repeating a lost batch becomes expensive.
