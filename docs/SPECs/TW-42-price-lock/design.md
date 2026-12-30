# Design Document: Price Lock at Checkout

> An invented example for the demo shop. **Planned, not built.**

## Overview

`products-service` stores a lock when checkout starts and reads it when the order is created.
The re-check that answers 409 today stays, but for a customer with a valid lock it compares
stock only.

## UX & Business Rules

- The remaining time appears under the order total, in whole minutes, and in seconds for the
  last minute.
- An expired lock is not an error. The customer sees the same "please confirm again" basket as
  today, with the changed lines highlighted.
- One extra lock per basket per hour, so that nobody can hold an old price for a whole day.

## Architecture

### API Layer

| Endpoint | What it does |
| --- | --- |
| `POST /v1/price-locks` | Locks the prices of the lines in the body; answers `201` with the lock id and `expiresAt` |
| `POST /v1/orders` | Accepts an optional `priceLockId` next to the `Idempotency-Key` header |

### Data Flow

1. `host-frontend` creates the lock when the customer opens the first checkout page.
2. `products-service` writes the lock with the price of each line and an expiry 15 minutes away.
3. At order creation the service loads the lock, checks that it belongs to the customer and has
   not expired, re-checks stock, and charges the lower of the locked and the current price.

## Where the Lock Is Stored

In the products database, **not in the shared cache**. A lock is a promise to a customer, and
the cache may evict any entry that carries a TTL and loses everything when it restarts. A lost
lock would charge the higher price without anyone noticing.

Rejected: signing the prices into a token the browser keeps. It needs no storage, but a token
cannot be counted, so the limit of one extra lock per hour could not be enforced.

## Data Models

| Field | Type | Description |
| --- | --- | --- |
| `id` | `string` | Lock id, returned to the browser |
| `userId` | `string` | The customer the promise was made to |
| `lines` | `{ productId, price }[]` | The locked price of each line |
| `expiresAt` | `Date` | 15 minutes after creation; a database TTL index removes the record a day later |

## Correctness Properties

### Property 1: a lock never raises a price

The amount charged for a line is never higher than its locked price while the lock is valid.

**Validates: Requirements 1.2, 1.3**

### Property 2: a lock never sells what is not there

A valid lock has no effect on the stock check.

**Validates: Requirement 1.4**

## Docs Impact

- `docs/business/checkout-flow.md` — stage 4 compares stock only for a locked basket
- `docs/architecture/api-contracts.md` — the new endpoint
