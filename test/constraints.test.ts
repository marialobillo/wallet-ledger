import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './db.js';
import { ACCOUNT_KIND, HOLD_STATUS, TRANSACTION_KIND, WEBHOOK_STATUS } from './values.js';

let db: Database;

beforeAll(async () => {
  db = await createDatabase();
  await db.migrate('up');
});
afterAll(async () => {
  await db.drop();
});

/** Runs the work in one database transaction and commits it. */
async function commit<T>(work: (client: pg.PoolClient) => Promise<T>) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function account(
  kind: string = ACCOUNT_KIND.userWallet,
  ownerId: string | null = randomUUID(),
  currency = 'EUR',
) {
  const { rows } = await db.pool.query<{ id: string }>(
    'INSERT INTO accounts (kind, owner_id, currency) VALUES ($1, $2, $3) RETURNING id',
    [kind, ownerId, currency],
  );
  return rows[0]!.id;
}

async function transaction(
  client: pg.PoolClient,
  currency = 'EUR',
  key: string = randomUUID(),
  kind: string = TRANSACTION_KIND[0],
) {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO transactions (idempotency_key, currency, kind, payload_hash)
     VALUES ($1, $2, $3, 'not-used')
     RETURNING id`,
    [key, currency, kind],
  );
  return rows[0]!.id;
}

function entry(
  client: pg.PoolClient,
  transactionId: string,
  accountId: string,
  direction: string,
  amount: number,
  currency = 'EUR',
) {
  return client.query(
    `INSERT INTO entries (transaction_id, account_id, direction, amount, currency)
     VALUES ($1, $2, $3, $4, $5)`,
    [transactionId, accountId, direction, amount, currency],
  );
}

/** Saves a balanced transaction of 1000 cents and returns its id. */
async function balanced() {
  const from = await account();
  const to = await account();
  return commit(async (client) => {
    const id = await transaction(client);
    await entry(client, id, from, 'debit', 1000);
    await entry(client, id, to, 'credit', 1000);
    return id;
  });
}

const violates = (constraint: string) => ({ constraint });

describe('entries', () => {
  it('accepts a balanced transaction', async () => {
    await expect(balanced()).resolves.toBeDefined();
  });

  it.each([0, -1])('rejects an amount of %i', async (amount) => {
    const id = await account();
    await expect(
      commit(async (client) => entry(client, await transaction(client), id, 'debit', amount)),
    ).rejects.toMatchObject(violates('entries_amount_positive'));
  });

  it('rejects a wrong direction', async () => {
    const id = await account();
    await expect(
      commit(async (client) => entry(client, await transaction(client), id, 'sideways', 100)),
    ).rejects.toMatchObject(violates('entries_direction_valid'));
  });

  it('rejects a currency different from the transaction', async () => {
    const id = await account(ACCOUNT_KIND.userWallet, randomUUID(), 'USD');
    await expect(
      commit(async (client) =>
        entry(client, await transaction(client, 'EUR'), id, 'debit', 100, 'USD'),
      ),
    ).rejects.toMatchObject(violates('entries_transaction_currency_fk'));
  });

  it('rejects a currency different from the account', async () => {
    const id = await account(ACCOUNT_KIND.userWallet, randomUUID(), 'USD');
    await expect(
      commit(async (client) => entry(client, await transaction(client), id, 'debit', 100)),
    ).rejects.toMatchObject(violates('entries_account_currency_fk'));
  });
});

describe('debits equal credits', () => {
  it('rejects different totals at commit', async () => {
    const from = await account();
    const to = await account();
    await expect(
      commit(async (client) => {
        const id = await transaction(client);
        await entry(client, id, from, 'debit', 1000);
        await entry(client, id, to, 'credit', 999);
      }),
    ).rejects.toMatchObject(violates('entries_balanced'));
  });

  it('rejects deleting one entry of a saved transaction', async () => {
    const id = await balanced();
    await expect(
      db.pool.query(`DELETE FROM entries WHERE transaction_id = $1 AND direction = 'debit'`, [id]),
    ).rejects.toMatchObject(violates('entries_balanced'));
  });

  it('rejects changing the amount of a saved entry', async () => {
    const id = await balanced();
    await expect(
      db.pool.query(`UPDATE entries SET amount = 1 WHERE transaction_id = $1 AND direction = 'debit'`, [id]),
    ).rejects.toMatchObject(violates('entries_balanced'));
  });

  it('rejects moving an entry to another transaction', async () => {
    const source = await balanced();
    const target = await balanced();
    await expect(
      db.pool.query(
        `UPDATE entries SET transaction_id = $2 WHERE transaction_id = $1 AND direction = 'debit'`,
        [source, target],
      ),
    ).rejects.toMatchObject(violates('entries_balanced'));
  });
});

describe('accounts', () => {
  it.each([ACCOUNT_KIND.platformRevenue, ACCOUNT_KIND.processor, ACCOUNT_KIND.payouts])(
    'allows only one %s account per currency',
    async (kind) => {
      await account(kind, null);
      await expect(account(kind, null)).rejects.toMatchObject(
        violates('accounts_kind_owner_currency_unique'),
      );
    },
  );

  it('rejects an unknown kind', async () => {
    await expect(account('savings', null)).rejects.toMatchObject(violates('accounts_kind_valid'));
  });

  it('requires an owner for a user wallet', async () => {
    await expect(account(ACCOUNT_KIND.userWallet, null)).rejects.toMatchObject(
      violates('accounts_owner_only_for_wallets'),
    );
  });

  it('rejects an owner on a platform account', async () => {
    await expect(account(ACCOUNT_KIND.processor, randomUUID(), 'GBP')).rejects.toMatchObject(
      violates('accounts_owner_only_for_wallets'),
    );
  });
});

describe('transactions', () => {
  it.each(TRANSACTION_KIND)('accepts the kind %s', async (kind) => {
    const from = await account();
    const to = await account();
    await expect(
      commit(async (client) => {
        const id = await transaction(client, 'EUR', randomUUID(), kind);
        await entry(client, id, from, 'debit', 1000);
        await entry(client, id, to, 'credit', 1000);
        return id;
      }),
    ).resolves.toBeDefined();
  });

  it('rejects an unknown kind', async () => {
    await expect(
      commit((client) => transaction(client, 'EUR', randomUUID(), 'gift')),
    ).rejects.toMatchObject(violates('transactions_kind_valid'));
  });

  it('rejects a repeated idempotency key', async () => {
    const key = randomUUID();
    const from = await account();
    const to = await account();
    await commit(async (client) => {
      const id = await transaction(client, 'EUR', key);
      await entry(client, id, from, 'debit', 1000);
      await entry(client, id, to, 'credit', 1000);
    });
    await expect(commit((client) => transaction(client, 'EUR', key))).rejects.toMatchObject(
      violates('transactions_idempotency_key_unique'),
    );
  });
});

describe('webhook_events', () => {
  const insert = (eventId: string, status: string = WEBHOOK_STATUS[0]) =>
    db.pool.query(
      `INSERT INTO webhook_events (provider, event_id, payload, status) VALUES ('fake', $1, '{}', $2)`,
      [eventId, status],
    );

  it('rejects the same provider and event id twice', async () => {
    const id = randomUUID();
    await insert(id);
    await expect(insert(id)).rejects.toMatchObject(violates('webhook_events_provider_event_unique'));
  });

  it('rejects an unknown status', async () => {
    await expect(insert(randomUUID(), 'lost')).rejects.toMatchObject(
      violates('webhook_events_status_valid'),
    );
  });
});

describe('holds', () => {
  const insert = async (amount: number, status: string = HOLD_STATUS[0]) =>
    db.pool.query(
      `INSERT INTO holds (account_id, currency, amount, status) VALUES ($1, 'EUR', $2, $3)`,
      [await account(), amount, status],
    );

  it('accepts an active hold', async () => {
    await expect(insert(800)).resolves.toBeDefined();
  });

  it.each([0, -1])('rejects an amount of %i', async (amount) => {
    await expect(insert(amount)).rejects.toMatchObject(violates('holds_amount_positive'));
  });

  it('rejects an unknown status', async () => {
    await expect(insert(800, 'lost')).rejects.toMatchObject(violates('holds_status_valid'));
  });
});
