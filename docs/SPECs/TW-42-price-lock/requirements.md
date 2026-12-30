# Requirements Document: Price Lock at Checkout

> An invented example for the demo shop. **Planned, not built.**

## Introduction

This spec covers holding a customer's prices from the start of checkout to order creation. It
touches `products-service` and `host-frontend`.

**External dependency:** none.

## Glossary

- **Price lock**: a promise to one customer that the prices of the lines in their basket will
  not rise until the lock expires.
- **Locked price**: the price of a line at the moment the lock was created.

## Out of Scope

- Reserving stock. A product can still sell out while its price is locked.
- Locking prices in the basket before checkout starts.
- Discounts and vouchers.

## Requirements

### Requirement 1: The price holds during checkout

**User Story:** As a customer, I want the prices I saw when I started checkout to hold while I
pay, so that the total does not change under me.

#### Acceptance Criteria

1. WHEN a customer starts checkout, THE System SHALL lock the current price of every line in
   the basket for 15 minutes.
2. WHEN an order is created while the lock is valid, THE System SHALL charge the locked price,
   even if the catalogue price has risen since.
3. IF the catalogue price has fallen since the lock was created, THEN THE System SHALL charge
   the lower price.
4. IF a product is out of stock when the order is created, THEN THE System SHALL refuse the
   order and show which line is unavailable, whatever the state of the lock.

### Requirement 2: The lock expires visibly

**User Story:** As a customer, I want to know how long my prices will hold, so that an expired
lock does not surprise me at the last step.

#### Acceptance Criteria

1. WHILE a lock is valid, THE System SHALL show the remaining time on every checkout page.
2. WHEN a lock expires and a price has changed, THE System SHALL show the changed lines and
   ask the customer to confirm the basket again.
3. WHEN a customer's lock has expired, THE System SHALL allow one new lock for the same basket
   within an hour.
