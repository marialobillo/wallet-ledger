#!/usr/bin/env bash
# Creates the milestones and the 8 chapter issues with gh.
# Run it from inside the cloned repo, after "gh auth login".
set -euo pipefail

for m in "Design" "Core ledger" "Webhooks" "Purchases and payouts" "Refunds"; do
  gh api "repos/:owner/:repo/milestones" -f title="$m" >/dev/null || true
done

create() {
  gh issue create --title "$1" --milestone "$2" --body-file -
}

create "1. Design the schema" "Design" <<'EOF'
## Context
Before any code: where the money moves are stored. Covers the whole scenario.

## Problem
Without a clear schema, money can get lost or counted twice, and every later chapter gets harder.

## Guarantee
Every transaction has debits equal to credits, and the balance is never stored, only calculated from entries.

## Cases to cover
- entries have a direction: debit or credit
- amount is always positive
- one currency per transaction
- account kinds: user wallet, platform revenue, processor, payouts
- tables for webhook events and holds exist
- the migration applies on an empty database and rolls back

## Tests
- migration up on an empty database
- migration down
- inserting an entry with amount zero or negative is rejected
- inserting an entry with a wrong direction is rejected

## Out of scope
- the logic of posting a transaction (next chapter)

## Done when
- [ ] The test was written first and I saw it fail
- [ ] It passes with one command against a real Postgres
- [ ] I broke the solution on purpose and the test went red
- [ ] The ER diagram is in the README
- [ ] The guarantee is written in one sentence in the README

## Cases found while working
(empty at the start)
EOF

create "2. Post a transaction" "Core ledger" <<'EOF'
## Context
The single way money enters the ledger: a transaction with its entries.

## Problem
A transaction can be half saved, unbalanced, or sent twice.

## Guarantee
All entries of a transaction are saved together or none, debits equal credits, and the same idempotency key gives the same result.

## Cases to cover
- balanced entries are saved
- debits different from credits: rejected
- only one entry: rejected
- no entries: rejected
- entries with different currencies: rejected
- same key, same payload, sent twice: one transaction, same answer
- same key, different payload: error
- error on the third entry: nothing saved

## Tests
One test per case, named after the case.

## Out of scope
- balances, webhooks, holds

## Done when
- [ ] The test was written first and I saw it fail
- [ ] It passes with one command against a real Postgres
- [ ] I broke the solution on purpose (remove the unique key, or the balance check) and the test went red
- [ ] The database rejects unbalanced entries, not only the code
- [ ] The guarantee is written in one sentence in the README

## Cases found while working
(empty at the start)
EOF

create "3. Account balance" "Core ledger" <<'EOF'
## Context
Everybody asks "how much does this account have?". The answer must come only from the entries.

## Problem
A stored balance can drift away from the entries.

## Guarantee
The balance comes only from the entries, and the rule for each account kind is written down.

## Cases to cover
- account with no entries: zero
- after a deposit
- after a purchase
- after a payout
- user wallet and platform account: the rule for each is written in the README
- an account with many entries

## Tests
One test per case. At least one compares the result with a calculation done by hand.

## Out of scope
- cached balance (maybe a later chapter)

## Done when
- [ ] The test was written first and I saw it fail
- [ ] It passes with one command against a real Postgres
- [ ] I broke the solution on purpose (change the sign rule) and the test went red
- [ ] The balance rule is in the README
- [ ] The guarantee is written in one sentence in the README

## Cases found while working
(empty at the start)
EOF

create "4. Concurrent transfers" "Core ledger" <<'EOF'
## Context
A fan pays from a wallet while other payments hit the same wallet.

## Problem
With many parallel transfers, two can spend the same money and the wallet goes negative.

## Guarantee
No user wallet goes below zero, and total debits always equal total credits.

## Cases to cover
- 1,000 parallel transfers from one wallet to different wallets
- two transfers racing for the last 10 EUR
- not enough money: rejected, no partial entries saved
- amount zero or negative: rejected
- transfer to the same account: rejected
- same idempotency key at the same time: one transaction
- A to B and B to A at the same time: no deadlock

## Tests
One test per case, named after the case.

## Out of scope
- fees, other currencies, refunds

## Done when
- [ ] The test was written first and I saw it fail
- [ ] It passes with one command against a real Postgres
- [ ] I broke the solution on purpose (remove the lock) and a wallet went negative
- [ ] The time for the 1,000 transfers is in the README
- [ ] The guarantee is written in one sentence in the README

## Cases found while working
(empty at the start)
EOF

create "5. Webhook ingest" "Webhooks" <<'EOF'
## Context
Step 1 of the scenario: the processor tells us Ana paid 10 EUR.

## Problem
The processor sends the same event many times, sometimes out of order, and our server can crash in the middle.

## Guarantee
Each provider event id is processed once, however many times it arrives.

## Cases to cover
- new event: stored raw, deposit made
- same event 100 times, one after the other: one deposit
- same event 100 times at the same time: one deposit
- bad signature: rejected, nothing stored as paid
- event for an account that does not exist: stored, marked as failed, no money moved
- crash after the deposit but before marking the event: on retry, no second deposit

## Tests
One test per case. The processor is simulated with a script that sends fake events.

## Out of scope
- real processors (Segpay, NOWPayments)

## Done when
- [ ] The test was written first and I saw it fail
- [ ] It passes with one command against a real Postgres
- [ ] I broke the solution on purpose (remove the unique index on provider + event id) and duplicates appeared
- [ ] The number of events replayed is in the README
- [ ] The guarantee is written in one sentence in the README

## Cases found while working
(empty at the start)
EOF

create "6. Purchase split" "Purchases and payouts" <<'EOF'
## Context
Step 2 of the scenario: Ana buys a photo from Marta for 10 EUR.

## Problem
One purchase moves money in three accounts. If one move fails, money is lost or created.

## Guarantee
Fan minus 10, creator plus 8, platform plus 2, or nothing at all.

## Cases to cover
- the fan has enough money
- the fan does not have enough: rejected
- an amount where the fee does not divide evenly: no cent is lost (the rounding rule is written in the README)
- error in the middle: nothing saved
- same purchase sent twice with the same key: one purchase
- a creator buying her own content: decide the rule and write it

## Tests
One test per case, named after the case.

## Out of scope
- variable fees, taxes, other currencies

## Done when
- [ ] The test was written first and I saw it fail
- [ ] It passes with one command against a real Postgres
- [ ] I broke the solution on purpose (do the three moves outside one transaction) and the error test went red
- [ ] The rounding rule is in the README
- [ ] The guarantee is written in one sentence in the README

## Cases found while working
(empty at the start)
EOF

create "7. Hold and payout" "Purchases and payouts" <<'EOF'
## Context
Step 3 of the scenario: Marta asks for a payout of 8 EUR.

## Problem
A creator asks two payouts at the same time with money for only one.

## Guarantee
A hold reserves the money, and the available money is the balance minus the active holds.

## Cases to cover
- payout with enough free balance
- payout without enough free balance: rejected
- two parallel payouts, money for one: one is accepted
- processor says the payout failed: hold released, money stays
- processor says the payout worked: hold closed, payout entries created
- payout of zero or negative: rejected

## Tests
One test per case. The processor answer is simulated.

## Out of scope
- hold expiry, real payout providers (Paxum)

## Done when
- [ ] The test was written first and I saw it fail
- [ ] It passes with one command against a real Postgres
- [ ] I broke the solution on purpose (remove the hold check) and both payouts passed
- [ ] The result of the parallel test is in the README
- [ ] The guarantee is written in one sentence in the README

## Cases found while working
(empty at the start)
EOF

create "8. Refund" "Refunds" <<'EOF'
## Context
Step 4 of the scenario: Ana asks for her money back. Do this after chapters 1 to 7 pass.

## Problem
A refund that is retried could pay twice.

## Guarantee
A refund is a new transaction that points to the original one, and it can happen only once.

## Cases to cover
- full refund of a purchase
- same refund sent 10 times: one reversal
- refund of a transaction that does not exist: rejected
- refund of a refund: rejected
- the creator already took the money out: decide the rule and write it

## Tests
One test per case, named after the case.

## Out of scope
- partial refunds, chargebacks

## Done when
- [ ] The test was written first and I saw it fail
- [ ] It passes with one command against a real Postgres
- [ ] I broke the solution on purpose (remove the unique reversal) and the refund was paid twice
- [ ] The rule for "creator already took the money out" is in the README
- [ ] The guarantee is written in one sentence in the README

## Cases found while working
(empty at the start)
EOF