import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './db.js';
import { ACCOUNT_KIND, TRANSACTION_KIND } from './values.js';

// These tests do not use postTransaction. They send SQL straight to the database,
// so the only thing that can reject the data is the database itself.

let db: Database;

beforeAll(async () => {
  db = await createDatabase();
  await db.migrate('up');
});
afterAll(async () => {
  await db.drop();
});

async function account(currency = 'EUR') {
  const { rows } = await db.pool.query<{ id: string }>(
    'INSERT INTO accounts (kind, owner_id, currency) VALUES ($1, $2, $3) RETURNING id',
    [ACCOUNT_KIND.userWallet, randomUUID(), currency],
  );
  return rows[0]!.id;
}

/** BEGIN, the work, COMMIT, all on one connection. If anything fails, it rolls back and rethrows. */
async function inTransaction(work: (client: pg.PoolClient) => Promise<void>) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await work(client);
    await client.query('COMMIT');
  } catch (error) {
    // After a COMMIT that failed, Postgres has already ended the transaction.
    // ROLLBACK then does nothing and only gives a warning, not an error.
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function insertTransaction(client: pg.PoolClient, key: string, currency = 'EUR') {
  // payload_hash is NOT NULL since migration 0002. Any text works here: only the database is under test.
  return client.query<{ id: string }>(
    `INSERT INTO transactions (idempotency_key, kind, currency, payload_hash)
     VALUES ($1, $2, $3, 'not-used')
     RETURNING id`,
    [key, TRANSACTION_KIND[0], currency],
  );
}

function insertEntry(
  client: pg.PoolClient,
  transactionId: string,
  accountId: string,
  direction: 'debit' | 'credit',
  amount: number,
  currency = 'EUR',
) {
  return client.query(
    `INSERT INTO entries (transaction_id, account_id, direction, amount, currency)
     VALUES ($1, $2, $3, $4, $5)`,
    [transactionId, accountId, direction, amount, currency],
  );
}

/**
 * Counts what is saved, using the pool: a different connection from the one that ran the work,
 * so it only sees committed rows. Entries are counted by account, not by transaction,
 * so they are found even if the transaction row is missing.
 */
async function saved(key: string, accountIds: string[]) {
  const transactions = await db.pool.query<{ count: string }>(
    'SELECT count(*) FROM transactions WHERE idempotency_key = $1',
    [key],
  );
  const entries = await db.pool.query<{ count: string }>(
    'SELECT count(*) FROM entries WHERE account_id = ANY($1)',
    [accountIds],
  );
  return {
    transactions: Number(transactions.rows[0]!.count),
    entries: Number(entries.rows[0]!.count),
  };
}

describe('the database rejects by itself', () => {
  it('unbalanced entries: COMMIT fails and nothing is saved', async () => {
    const [from, to] = [await account(), await account()];
    const key = randomUUID();

    await expect(
      inTransaction(async (client) => {
        const { rows } = await insertTransaction(client, key);
        await insertEntry(client, rows[0]!.id, from, 'debit', 1000);
        await insertEntry(client, rows[0]!.id, to, 'credit', 999);
      }),
    ).rejects.toMatchObject({ constraint: 'entries_balanced' });

    expect(await saved(key, [from, to])).toEqual({ transactions: 0, entries: 0 });
  });

  it('a single entry: COMMIT fails and nothing is saved', async () => {
    const from = await account();
    const key = randomUUID();

    await expect(
      inTransaction(async (client) => {
        const { rows } = await insertTransaction(client, key);
        await insertEntry(client, rows[0]!.id, from, 'debit', 1000);
      }),
    ).rejects.toMatchObject({ constraint: 'entries_balanced' });

    expect(await saved(key, [from])).toEqual({ transactions: 0, entries: 0 });
  });

  it('a transaction with zero entries: COMMIT fails and nothing is saved', async () => {
    const key = randomUUID();

    await expect(
      inTransaction(async (client) => {
        await insertTransaction(client, key);
      }),
    ).rejects.toMatchObject({ constraint: 'transactions_have_entries' });

    expect(await saved(key, [])).toEqual({ transactions: 0, entries: 0 });
  });

  it('an entry with a currency different from its transaction: the INSERT fails and nothing is saved', async () => {
    // The account is USD and the entry is USD, so only the transaction (EUR) does not match.
    const usdAccount = await account('USD');
    const key = randomUUID();

    await expect(
      inTransaction(async (client) => {
        const { rows } = await insertTransaction(client, key, 'EUR');
        await insertEntry(client, rows[0]!.id, usdAccount, 'debit', 1000, 'USD');
      }),
    ).rejects.toMatchObject({ constraint: 'entries_transaction_currency_fk' });

    expect(await saved(key, [usdAccount])).toEqual({ transactions: 0, entries: 0 });
  });

  it('an entry with a currency different from its account: the INSERT fails and nothing is saved', async () => {
    // The transaction is EUR and the entry is EUR, so only the account (USD) does not match.
    const usdAccount = await account('USD');
    const key = randomUUID();

    await expect(
      inTransaction(async (client) => {
        const { rows } = await insertTransaction(client, key, 'EUR');
        await insertEntry(client, rows[0]!.id, usdAccount, 'debit', 1000, 'EUR');
      }),
    ).rejects.toMatchObject({ constraint: 'entries_account_currency_fk' });

    expect(await saved(key, [usdAccount])).toEqual({ transactions: 0, entries: 0 });
  });
});
