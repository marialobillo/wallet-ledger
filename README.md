# wallet-ledger

Double-entry wallet ledger on Postgres: idempotent webhooks, holds and payouts that hold up under concurrent requests.

> Practice project. The payment processors are simulated. No real money moves here.

## What this is

A small ledger for a creator platform. It follows one scenario from start to end:

1. Ana pays 10 EUR by card. The processor sends us a webhook.
2. Ana buys a photo from Marta for 10 EUR. Marta gets 8, the platform gets 2.
3. Marta asks for a payout of 8 EUR. We hold the money first, then pay.
4. Later, Ana asks for a refund. (Last chapter.)

Each step is a chapter. Each chapter has a problem, a guarantee, and a test that tries to break it.

## Design decisions

- Entries have a direction (debit or credit) and an amount that is always positive.
- The balance is never stored. It is always calculated from the entries.
- One currency for now. The `currency` column stays, so it can grow later.
- Tests run against a real Postgres. Concurrency can't be tested with mocks.
- Everything runs local with Docker Compose.
- TypeScript and Node.

## Tables

| Table | What it holds |
|---|---|
| `accounts` | User wallets and platform accounts (revenue, processor, payouts) |
| `transactions` | One money move. Has a unique idempotency key |
| `entries` | The lines of a transaction. Debits equal credits |
| `webhook_events` | The raw event from the processor. Provider + event id is unique |
| `holds` | Money reserved for a payout, not yet paid |

ER diagram: `docs/er-diagram.png` (to add)

## Guarantees

- In every transaction, debits equal credits.
- A transaction is saved fully or not at all.
- Sending the same request twice gives the same result.
- No user wallet goes below zero.
- A webhook event is processed once, however many times it arrives.
- Reserved money can't be spent twice.

## How we work

- One GitHub issue per chapter. It says the problem, the guarantee, the cases, the tests and when it is done.
- The test comes first, and we see it fail.
- Then we break the solution on purpose (remove the lock or the unique index) and the test must go red. If it doesn't, the test proves nothing.
- The measured result goes in the README.

## Out of scope

Real processors, user interface, login, row level security, crypto, several currencies, reconciliation, moderation.

## Chapters

1. Design the schema
2. Post a transaction
3. Account balance
4. Concurrent transfers
5. Webhook ingest
6. Purchase split
7. Hold and payout
8. Refund

## Results

Nothing measured yet.