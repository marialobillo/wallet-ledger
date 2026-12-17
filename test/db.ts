import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import pg from 'pg';

const SERVER = process.env.DATABASE_SERVER_URL ?? 'postgres://ledger:ledger@127.0.0.1:5433';
const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

async function admin(sql: string) {
  const client = new pg.Client({ connectionString: `${SERVER}/ledger` });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** A new, empty database, so each test file starts from nothing. */
export async function createDatabase() {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  await admin(`CREATE DATABASE ${name}`);
  const url = `${SERVER}/${name}`;
  const pool = new pg.Pool({ connectionString: url });

  return {
    pool,
    migrate: (direction: 'up' | 'down') =>
      runner({
        databaseUrl: url,
        dir: MIGRATIONS,
        direction,
        count: Infinity,
        migrationsTable: 'pgmigrations',
        log: () => {},
      }),
    drop: async () => {
      await pool.end();
      await admin(`DROP DATABASE ${name} WITH (FORCE)`);
    },
  };
}

export type Database = Awaited<ReturnType<typeof createDatabase>>;
