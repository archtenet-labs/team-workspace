# Implementation Plan: TW-42 — Price Lock at Checkout

> An invented example for the demo shop. **Planned, not built.**

## Overview

| Repo | Role in this feature |
| --- | --- |
| `backend/products-service` | Stores the lock, honours it at order creation |
| `frontend/host-frontend` | Creates the lock and shows the remaining time |

## Tasks

- [ ] 1. Store and return price locks in `products-service`: the model, `POST /v1/price-locks`,
      and the limit of one extra lock per hour. *(added 2026-11-18)*
- [ ] 2. Honour the lock at order creation: the lower price wins, the stock check stays.
      *(added 2026-11-18)*
- [ ] 3. Create the lock and show the countdown in `host-frontend`. *(added 2026-11-18)*

## Task Dependency Graph

```json
{
  "waves": [
    ["1"],
    ["2", "3"]
  ]
}
```

## Ordering Rules

- Task 3 needs the endpoint of task 1 on `test`.
- Tasks 1 and 2 ship before task 3, so the browser never shows a countdown the server ignores.
