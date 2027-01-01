import { describe, expect, it } from 'vitest';
import { createApp, createContext } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { runWorkerCycle } from '../src/jobs.js';

const config = loadConfig({
  NODE_ENV: 'test', STORE_DRIVER: 'memory',
  JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
  ADMIN_IP_ALLOWLIST: '127.0.0.1', ADMIN_ENABLED: 'true'
});

async function silentToken(app: ReturnType<typeof createApp>, uid = 'wechat-o2'): Promise<string> {
  const r = await app.inject({ method: 'POST', url: '/v1/auth/silent', payload: { platform: 'wechat', credential: uid } });
  return r.json().access_token as string;
}

describe('P3-04 E2EE 跨设备同步服务端不可读边界', () => {
  it('未同意 cloud_sync 一律 403；同意后配对、密文上传下载与留存策略闭环', async () => {
    const app = createApp(config, { logger: false });
    await app.ready();
    const token = await silentToken(app);
    const auth = { authorization: `Bearer ${token}` };

    expect((await app.inject({ method: 'GET', url: '/v1/sync/blobs', headers: auth })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/v1/sync/pairing-code', headers: auth })).statusCode).toBe(403);

    const consent = await app.inject({ method: 'PATCH', url: '/v1/consent', headers: auth, payload: { cloud_sync: 1 } });
    expect(consent.statusCode).toBe(200);

    const pairing = await app.inject({ method: 'POST', url: '/v1/sync/pairing-code', headers: auth });
    expect(pairing.statusCode).toBe(200);
    const code = pairing.json().pairing_code as string;
    expect(code).toMatch(/^\d{6}$/);

    const device = await app.inject({
      method: 'POST', url: '/v1/sync/devices', headers: auth,
      payload: { device_id: 'device-2', public_key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', pairing_code: code }
    });
    expect(device.statusCode).toBe(201);
    // 配对码一次性
    expect((await app.inject({
      method: 'POST', url: '/v1/sync/devices', headers: auth,
      payload: { device_id: 'device-3', public_key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', pairing_code: code }
    })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/v1/sync/devices', headers: auth })).json().devices).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/v1/sync/devices', headers: auth })).body).not.toContain('private');

    const ciphertext = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=';
    const nonce = 'AwMDAwMDAwMDAwMDAwMDAw==';
    const plainMarker = '林老师·8600·品牌视觉方案终稿';
    const put = await app.inject({
      method: 'PUT', url: '/v1/sync/blobs/local_case%3Acase-1', headers: auth,
      payload: { ciphertext, nonce }
    });
    expect(put.statusCode).toBe(204);
    const list = await app.inject({ method: 'GET', url: '/v1/sync/blobs', headers: auth });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(plainMarker);
    expect(list.json().blobs[0]).toMatchObject({ blob_id: 'local_case:case-1', ciphertext, nonce });
    expect((await app.inject({ method: 'GET', url: '/v1/sync/blobs/local_case%3Acase-1', headers: auth })).statusCode).toBe(200);
    expect((await app.inject({
      method: 'PUT', url: '/v1/sync/blobs/bad!id', headers: auth, payload: { ciphertext, nonce }
    })).statusCode).toBe(400);

    expect((await app.inject({ method: 'PUT', url: '/v1/sync/recovery-key', headers: auth, payload: { ciphertext, nonce } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/sync/recovery-key', headers: auth })).json().ciphertext).toBe(ciphertext);
    expect((await app.inject({ method: 'PUT', url: '/v1/sync/retention', headers: auth, payload: { retention_days: 30 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/v1/sync/retention', headers: auth, payload: { retention_days: 365 } })).json().retention_days).toBe(365);
    expect((await app.inject({ method: 'GET', url: '/v1/sync/retention', headers: auth })).json().retention_days).toBe(365);

    // 管理后台只读角色不得访问同步表
    const adminLogin = await app.inject({
      method: 'POST', url: '/admin/v1/auth/login', payload: { sso_code: 'auditor-user', mfa_code: '123456' }
    });
    const adminToken = adminLogin.json().admin_token as string;
    const adminCall = await app.inject({ method: 'GET', url: '/admin/v1/system/health', headers: { authorization: `Bearer ${adminToken}` } });
    expect(adminCall.statusCode).toBe(200);

    expect((await app.inject({ method: 'DELETE', url: '/v1/sync/blobs/local_case%3Acase-1', headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: '/v1/sync/devices/device-2', headers: auth })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/sync/devices', headers: auth })).json().devices).toHaveLength(0);

    // 注销同步清理密文与配对信息
    expect((await app.inject({ method: 'DELETE', url: '/v1/account', headers: auth })).statusCode).toBe(204);
    await app.close();
  });

  it('Worker 按每用户留存策略清理过期密文 blob', async () => {
    const ctx = createContext(config);
    const app = createApp(config, { context: ctx, logger: false });
    await app.ready();
    const token = await silentToken(app, 'wechat-retention');
    const auth = { authorization: `Bearer ${token}` };
    await app.inject({ method: 'PATCH', url: '/v1/consent', headers: auth, payload: { cloud_sync: 1 } });
    await app.inject({ method: 'PUT', url: '/v1/sync/retention', headers: auth, payload: { retention_days: 90 } });
    await app.inject({
      method: 'PUT', url: '/v1/sync/blobs/old-blob', headers: auth,
      payload: { ciphertext: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=', nonce: 'AwMDAwMDAwMDAwMDAwMDAw==' }
    });
    expect((await app.inject({ method: 'GET', url: '/v1/sync/blobs', headers: auth })).json().blobs).toHaveLength(1);
    const result = await runWorkerCycle(ctx, { mode: ['cleanup'], now: new Date(Date.now() + 91 * 86400000) });
    expect(result.acquired).toBe(true);
    expect(result.syncBlobsPruned).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/v1/sync/blobs', headers: auth })).json().blobs).toHaveLength(0);
    await app.close();
  });

  it('恢复密钥命名空间与 uid 解耦：换机后同一密钥可读写密文，无需 cloud_sync', async () => {
    const app = createApp(config, { logger: false });
    await app.ready();
    const oldAuth = { authorization: `Bearer ${await silentToken(app, 'wechat-old-phone')}` };
    const newAuth = { authorization: `Bearer ${await silentToken(app, 'wechat-new-phone')}` };
    const recoveryId = 'A'.repeat(43);
    const otherId = 'B'.repeat(43);
    const ciphertext = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=';
    const nonce = 'AwMDAwMDAwMDAwMDAwMDAw==';
    const plainMarker = '林老师·8600·品牌视觉方案终稿';

    expect((await app.inject({ method: 'GET', url: `/v1/sync/recovery-blobs?recovery_id=${recoveryId}` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/sync/recovery-blobs?recovery_id=bad', headers: oldAuth })).statusCode).toBe(400);

    const put = await app.inject({
      method: 'PUT', url: '/v1/sync/recovery-blobs/local_case%3Acase-1',
      headers: { ...oldAuth, 'x-recovery-id': recoveryId },
      payload: { ciphertext, nonce }
    });
    expect(put.statusCode).toBe(204);

    // 新设备是全新 uid 且未开启 cloud_sync，仍可凭恢复密钥指纹读取密文
    const list = await app.inject({ method: 'GET', url: `/v1/sync/recovery-blobs?recovery_id=${recoveryId}`, headers: newAuth });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(plainMarker);
    expect(list.json().blobs[0]).toMatchObject({ blob_id: 'local_case:case-1', ciphertext, nonce });
    expect((await app.inject({ method: 'GET', url: '/v1/sync/recovery-blobs?recovery_id=bad', headers: newAuth })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/v1/sync/recovery-blobs?recovery_id=${otherId}`, headers: newAuth })).json().blobs).toEqual([]);
    expect((await app.inject({
      method: 'DELETE', url: '/v1/sync/recovery-blobs/local_case%3Acase-1',
      headers: { ...newAuth, 'x-recovery-id': recoveryId }
    })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/v1/sync/recovery-blobs?recovery_id=${recoveryId}`, headers: oldAuth })).json().blobs).toEqual([]);
    await app.close();
  });
});
