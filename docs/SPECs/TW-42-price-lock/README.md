# TW-42 — Price Lock at Checkout

> **An invented example** for the demo shop in this repository. Nothing here is built or
> planned for a real product; it shows what a spec looks like, and gives `docs_search_work`
> something to find.

**Status: planned, not built.** What checkout does today is in
[Checkout Flow](../../business/checkout-flow.md).

## Metadata

- **Version:** 1.0
- **Updated at:** 2026-11-18

## Intent

TW-42: Price Lock at Checkout

Today a price that moves while the customer is entering an address ends in a 409 at the
fourth stage of checkout, and the customer has to confirm the basket again. We want the price
the customer saw when they started checkout to hold until they finish, for a limited time.

This touches `products-service`, which owns prices and order creation, and `host-frontend`,
which shows the basket. It must not weaken the stock check: a lock holds a price, never a
product.

## Summary

A customer who starts checkout keeps the prices they were shown for 15 minutes, even if the
catalogue changes in the meantime.

## Implementors

| Role | Person |
| --- | --- |
| BA / PO | Checkout product owner |
| Architect | Products domain architect |
| Developer | Not assigned |
| Manual QA | Not assigned |

## Progress

- [x] Requirements *(Stage A — BA)* — 2026-11-11
- [x] Non-technical design: UI/UX + business rules *(Stage A — BA)* — 2026-11-11
- [x] Technical design: architecture / API / types *(Stage B — Architect/Dev)* — 2026-11-18
- [x] Task breakdown *(Stage B — Architect/Dev)* — 2026-11-18
- [ ] Implementation
- [ ] Unit tests
- [ ] MR merged
- [ ] Docs delivered
- [ ] Manual testing on `test`
- [ ] Promoted to `prod`

## Spec Files

| File | Description |
| --- | --- |
| [requirements.md](./requirements.md) | Business requirements and EARS acceptance criteria |
| [design.md](./design.md) | UX and business rules, then architecture, types and data models |
| [tasks.md](./tasks.md) | Task index, tracking, and the dependency graph |

## Open Decisions

- [ ] Does a price that *drops* during the lock reach the customer? The draft says yes, the
      customer always pays the lower of the two — owner: BA / PO
