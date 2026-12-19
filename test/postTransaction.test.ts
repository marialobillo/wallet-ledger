import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IdempotencyConflictError, postTransaction } from '../src/postTransaction.js';
import { createDatabase, type Database } from './db.js';
import { ACCOUNT_KIND, TRANSACTION_KIND } from './values.js';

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

type Entry = { accountId: string; direction: 'debit' | 'credit'; amount: number; currency: string };

/** A transaction input in EUR. Each test changes only what it is about. */
function input(entries: Entry[], idempotencyKey: string = randomUUID()) {
  return { idempotencyKey, kind: TRANSACTION_KIND[0], currency: 'EUR', entries };
}

/** How many transactions and entries are saved under this key. */
async function saved(idempotencyKey: string) {
  const { rows } = await db.pool.query<{ transactions: string; entries: string }>(
    `SELECT count(DISTINCT t.id) AS transactions, count(e.id) AS entries
     FROM transactions t LEFT JOIN entries e ON e.transaction_id = t.id
     WHERE t.idempotency_key = $1`,
    [idempotencyKey],
  );
  return { transactions: Number(rows[0]!.transactions), entries: Number(rows[0]!.entries) };
}

describe('post a transaction', () => {
  it('balanced entries are saved', async () => {
    const [from, to] = [await account(), await account()];
    const key = randomUUID();

    await postTransaction(
      db.pool,
      input(
        [
          { accountId: from, direction: 'debit', amount: 1000, currency: 'EUR' },
          { accountId: to, direction: 'credit', amount: 1000, currency: 'EUR' },
        ],
        key,
      ),
    );

    expect(await saved(key)).toEqual({ transactions: 1, entries: 2 });
  });

  it('debits different from credits: rejected', async () => {
    const [from, to] = [await account(), await account()];
    const key = randomUUID();

    await expect(
      postTransaction(
        db.pool,
        input(
          [
            { accountId: from, direction: 'debit', amount: 1000, currency: 'EUR' },
            { accountId: to, direction: 'credit', amount: 999, currency: 'EUR' },
          ],
          key,
        ),
      ),
    ).rejects.toThrow();

    expect(await saved(key)).toEqual({ transactions: 0, entries: 0 });
  });

  it('only one entry: rejected', async () => {
    const from = await account();
    const key = randomUUID();

    await expect(
      postTransaction(
        db.pool,
        input([{ accountId: from, direction: 'debit', amount: 1000, currency: 'EUR' }], key),
      ),
    ).rejects.toThrow();

    expect(await saved(key)).toEqual({ transactions: 0, entries: 0 });
  });

  it('no entries: rejected', async () => {
    const key = randomUUID();

    await expect(postTransaction(db.pool, input([], key))).rejects.toThrow();

    expect(await saved(key)).toEqual({ transactions: 0, entries: 0 });
  });

  it('entries with different currencies: rejected', async () => {
    const [from, to] = [await account('EUR'), await account('USD')];
    const key = randomUUID();

    await expect(
      postTransaction(
        db.pool,
        input(
          [
            { accountId: from, direction: 'debit', amount: 1000, currency: 'EUR' },
            { accountId: to, direction: 'credit', amount: 1000, currency: 'USD' },
          ],
          key,
        ),
      ),
    ).rejects.toThrow();

    expect(await saved(key)).toEqual({ transactions: 0, entries: 0 });
  });

  it('same key, same payload, sent twice: one transaction and the same answer', async () => {
    const [from, to] = [await account(), await account()];
    const key = randomUUID();
    const payload = input(
      [
        { accountId: from, direction: 'debit', amount: 1000, currency: 'EUR' },
        { accountId: to, direction: 'credit', amount: 1000, currency: 'EUR' },
      ],
      key,
    );

    const first = await postTransaction(db.pool, payload);
    const second = await postTransaction(db.pool, payload);

    expect(second).toEqual(first);
    expect(await saved(key)).toEqual({ transactions: 1, entries: 2 });
  });

  it('same key, different payload: error', async () => {
    const [from, to] = [await account(), await account()];
    const key = randomUUID();
    const entries = (amount: number): Entry[] => [
      { accountId: from, direction: 'debit', amount, currency: 'EUR' },
      { accountId: to, direction: 'credit', amount, currency: 'EUR' },
    ];

    await postTransaction(db.pool, input(entries(1000), key));

    await expect(postTransaction(db.pool, input(entries(2000), key))).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    );
    expect(await saved(key)).toEqual({ transactions: 1, entries: 2 });
  });

  it('error on the third entry: nothing saved', async () => {
    const [from, to] = [await account(), await account()];
    const missing = randomUUID(); // balanced, but this account does not exist: the database fails here
    const key = randomUUID();

    await expect(
      postTransaction(
        db.pool,
        input(
          [
            { accountId: from, direction: 'debit', amount: 1000, currency: 'EUR' },
            { accountId: to, direction: 'credit', amount: 500, currency: 'EUR' },
            { accountId: missing, direction: 'credit', amount: 500, currency: 'EUR' },
          ],
          key,
        ),
      ),
    ).rejects.toThrow();

    expect(await saved(key)).toEqual({ transactions: 0, entries: 0 });
  });
});
