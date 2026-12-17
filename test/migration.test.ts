import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './db.js';

const TABLES = ['accounts', 'entries', 'holds', 'transactions', 'webhook_events'];

describe('migration', () => {
  let db: Database;

  beforeEach(async () => {
    db = await createDatabase();
  });
  afterEach(async () => {
    await db.drop();
  });

  async function tables() {
    const { rows } = await db.pool.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> 'pgmigrations'
       ORDER BY tablename`,
    );
    return rows.map((row) => row.tablename);
  }

  it('goes up on an empty database', async () => {
    await db.migrate('up');
    expect(await tables()).toEqual(TABLES);
  });

  it('goes down and leaves nothing behind, then goes up again', async () => {
    await db.migrate('up');
    expect(await tables()).toEqual(TABLES);

    await db.migrate('down');
    expect(await tables()).toEqual([]);
    const functions = await db.pool.query(
      `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace`,
    );
    expect(functions.rows).toEqual([]);

    await db.migrate('up');
    expect(await tables()).toEqual(TABLES);
  });

  it('stores no balance', async () => {
    await db.migrate('up');
    expect(await tables()).toEqual(TABLES);
    const { rows } = await db.pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name ILIKE '%balance%'`,
    );
    expect(rows).toEqual([]);
  });
});
