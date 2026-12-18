import { createHash } from 'node:crypto';
import type pg from 'pg';

export type Entry = {
  accountId: string;
  direction: 'debit' | 'credit';
  amount: number; // cents
  currency: string;
};

export type PostTransactionInput = {
  idempotencyKey: string;
  kind: string;
  currency: string;
  entries: Entry[];
};

export class IdempotencyConflictError extends Error {
  constructor(idempotencyKey: string) {
    super(`idempotency key ${idempotencyKey} was already used with a different payload`);
  }
}

/** Fast checks, before touching the database. The database checks the same rules again at COMMIT. */
function validate({ currency, entries }: PostTransactionInput) {
  if (entries.length < 2) {
    throw new Error('a transaction needs at least two entries');
  }
  if (entries.some((entry) => entry.currency !== currency)) {
    throw new Error(`all entries must be in ${currency}`);
  }
  let balance = 0;
  for (const entry of entries) {
    balance += entry.direction === 'debit' ? entry.amount : -entry.amount;
  }
  if (balance !== 0) {
    throw new Error('debits are different from credits');
  }
}

/** The same request always gives the same hash. Each field is named, so the order of keys does not matter. */
function hashPayload({ kind, currency, entries }: PostTransactionInput) {
  const payload = {
    kind,
    currency,
    entries: entries.map((e) => ({
      accountId: e.accountId,
      direction: e.direction,
      amount: e.amount,
      currency: e.currency,
    })),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function postTransaction(pool: pg.Pool, input: PostTransactionInput) {
  validate(input);
  const payloadHash = hashPayload(input);

  // One client = one connection, so BEGIN and COMMIT happen in the same database transaction.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // If the key already exists, DO NOTHING returns no row. If another request is inserting
    // the same key right now, this waits until that request commits or rolls back.
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO transactions (idempotency_key, kind, currency, payload_hash)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [input.idempotencyKey, input.kind, input.currency, payloadHash],
    );

    if (inserted.rows.length === 0) {
      // The key was used before. Same hash: return the original. Different hash: conflict.
      const { rows } = await client.query<{ id: string; payload_hash: string }>(
        'SELECT id, payload_hash FROM transactions WHERE idempotency_key = $1',
        [input.idempotencyKey],
      );
      const original = rows[0]!;
      if (original.payload_hash !== payloadHash) {
        throw new IdempotencyConflictError(input.idempotencyKey);
      }
      await client.query('COMMIT');
      return { id: original.id };
    }

    const id = inserted.rows[0]!.id;
    for (const entry of input.entries) {
      await client.query(
        `INSERT INTO entries (transaction_id, account_id, direction, amount, currency)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, entry.accountId, entry.direction, entry.amount, entry.currency],
      );
    }

    // The deferred triggers (entries_balanced, transactions_have_entries) run here.
    // If one fails, COMMIT throws and nothing is saved.
    await client.query('COMMIT');
    return { id };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
