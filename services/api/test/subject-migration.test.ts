import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MemoryStore } from '../src/store.js';

const root = resolve(import.meta.dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const apps: FastifyInstance[] = [];

function makeApp(overrides: Record<string, string> = {}, store?: MemoryStore): FastifyInstance {
  const config = loadConfig({
    NODE_ENV: 'test',
    STORE_DRIVER: 'memory',
    JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
    ADMIN_IP_ALLOWLIST: '127.0.0.1',
    ...overrides
  });
  const app = createApp(config, { logger: false, context: store ? { store } : {} });
  apps.push(app);
  return app;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

describe('个人主体 → 企业主体与 AppID 迁移预留', () => {
  it('SQL 契约包含 app_id、policy_version、subject_type 与幂等迁移', () => {
    const s001 = read('deploy/db/001_server_schema.sql');
    const s002 = read('deploy/db/002_roles_rls.sql');
    const s003 = read('deploy/db/003_subject_migration_readiness.sql');
    expect(s001).toContain('app_id               TEXT NOT NULL DEFAULT');
    expect(s001).toContain('UNIQUE (platform, app_id, external_subject)');
    expect(s001).toContain("policy_version       TEXT NOT NULL DEFAULT 'v1-personal'");
    expect(s001).toContain("subject_type         TEXT NOT NULL DEFAULT 'personal' CHECK (subject_type IN ('personal','enterprise'))");
    expect(s002).toContain("p_app_id TEXT DEFAULT '',");
    expect(s002).toContain("p_subject_type TEXT DEFAULT 'personal'");
    expect(s003).toContain('ADD COLUMN IF NOT EXISTS');
    expect(s003).toContain('DROP FUNCTION IF EXISTS pb_resolve_uid(TEXT, TEXT, TEXT)');
    expect(s003).toContain('identity_map_platform_app_subject_key');
    // 三域边界未放宽：后台角色仍禁读 identity_map
    expect(s002).toContain('严禁授予 pb_admin_ro 对 identity_map / agg_event 明细的 SELECT 权限');
  });

  it('同一 openid 在不同 AppID 下映射到不同 uid，且同意版本可追踪', async () => {
    // 模拟企业主体配置下的同一数据库身份表
    const sharedStore = new MemoryStore('v2-enterprise', 'enterprise');
    const personal = makeApp({ WECHAT_APPID: 'wx-personal-appid', SUBJECT_TYPE: 'personal', CONSENT_POLICY_VERSION: 'v1-personal' }, sharedStore);
    const enterprise = makeApp({ WECHAT_APPID: 'wx-enterprise-appid', SUBJECT_TYPE: 'enterprise', CONSENT_POLICY_VERSION: 'v2-enterprise' }, sharedStore);
    const same = makeApp({ WECHAT_APPID: 'wx-personal-appid', SUBJECT_TYPE: 'personal', CONSENT_POLICY_VERSION: 'v1-personal' }, sharedStore);

    const auth = async (app: FastifyInstance) => {
      const r = await app.inject({
        method: 'POST', url: '/v1/auth/silent',
        payload: { platform: 'wechat', credential: 'wx-code-for-same-user' }
      });
      expect(r.statusCode).toBe(200);
      return r.json() as { uid: string; access_token: string };
    };
    const a = await auth(personal);
    const b = await auth(enterprise);
    const c = await auth(same);
    expect(a.uid).not.toBe(b.uid); // AppID 变更不误认旧 openid
    expect(a.uid).toBe(c.uid); // 同 AppID 同 openid 稳定映射

    const cb = await enterprise.inject({ method: 'GET', url: '/v1/consent', headers: { authorization: `Bearer ${b.access_token}` } });
    expect(cb.json()).toMatchObject({ opted_in: 0, subject_type: 'enterprise', policy_version: 'v2-enterprise' });
    const patched = await enterprise.inject({
      method: 'PATCH', url: '/v1/consent',
      headers: { authorization: `Bearer ${b.access_token}` },
      payload: { opted_in: 1 }
    });
    expect(patched.json()).toMatchObject({ opted_in: 1, subject_type: 'enterprise', policy_version: 'v2-enterprise' });
  });

  it('存量个人主体同意版本在主体切换后不被覆盖，可据此触发重新确认', async () => {
    const legacyStore = new MemoryStore('v1-personal', 'personal');
    const legacy = makeApp({ WECHAT_APPID: 'wx-personal-appid', SUBJECT_TYPE: 'personal', CONSENT_POLICY_VERSION: 'v1-personal' }, legacyStore);
    const r = await legacy.inject({
      method: 'POST', url: '/v1/auth/silent',
      payload: { platform: 'wechat', credential: 'wx-code-for-same-user' }
    });
    const token = r.json().access_token as string;
    const enterprise = makeApp({ WECHAT_APPID: 'wx-enterprise-appid', SUBJECT_TYPE: 'enterprise', CONSENT_POLICY_VERSION: 'v2-enterprise' }, legacyStore);
    const patched = await enterprise.inject({
      method: 'PATCH', url: '/v1/consent',
      headers: { authorization: `Bearer ${token}` },
      payload: { opted_in: 1 }
    });
    expect(patched.json()).toMatchObject({ opted_in: 1, subject_type: 'personal', policy_version: 'v1-personal' });
  });
});
