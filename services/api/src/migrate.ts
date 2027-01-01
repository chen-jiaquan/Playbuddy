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
  // PostgreSQL 容器 initdb 已执行 001/002 时，将其登记为已应用，避免重复建表
  const initialized = await client.query("SELECT to_regclass('public.identity_map') IS NOT NULL AS ok");
  if (initialized.rows[0]?.ok) {
    for (const file of ['001_server_schema.sql', '002_roles_rls.sql']) {
      await client.query(
        'INSERT INTO schema_migrations(filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
        [file]
      );
    }
  }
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
