import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { loadConfig } from './config.js';
import { logInfo } from './logger.js';

const config = loadConfig();
const dir = resolve(process.cwd(), 'deploy/db');
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const client = new pg.Client({ connectionString: config.databaseUrl });

try {
  await client.connect();
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  for (const file of files) {
    const exists = await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [file]);
    if (exists.rowCount) {
      logInfo('migrate.skip', { file });
      continue;
    }
    const sql = readFileSync(resolve(dir, file), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations(filename) VALUES ($1)', [file]);
      await client.query('COMMIT');
      logInfo('migrate.applied', { file });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
} finally {
  await client.end();
}
