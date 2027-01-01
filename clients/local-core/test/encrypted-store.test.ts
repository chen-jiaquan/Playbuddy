import { describe, expect, it } from 'vitest';
import { ApiClient, EncryptedStore, MemoryStorageAdapter, WebCryptoCipher } from '../src/index.js';

describe('域一本地加密存储', () => {
  it('AES-GCM 加解密、按表查询与 purgeAll', async () => {
    const adapter = new MemoryStorageAdapter();
    const store = new EncryptedStore(adapter, EncryptedStore.deriveKeyFromSeed('device-seed-001'), new WebCryptoCipher());
    const record = { local_client_id: 'c1', display_name: '林老师', amount_exact: '¥8,600', generated_text: '文案原文' };
    await store.put('local_client', 'c1', record);
    const raw = await adapter.getItem(store['namespace'] + ':local_client:c1');
    expect(raw).not.toContain('林老师');
    expect(raw).not.toContain('8,600');
    expect(await store.get('local_client', 'c1')).toEqual(record);
    expect(await store.list('local_client')).toEqual([record]);
    await store.purgeAll();
    expect(await store.get('local_client', 'c1')).toBeNull();
    expect(await adapter.keys()).toEqual([]);
  });

  it('要求 32 字节密钥', () => {
    expect(() => new EncryptedStore(new MemoryStorageAdapter(), new Uint8Array(16))).toThrow(/32_BYTES/);
  });

  it('动态密钥在 uid 变更后即时生效，且可跳过旧身份不可读密文', async () => {
    const adapter = new MemoryStorageAdapter();
    let currentKey = EncryptedStore.deriveKeyFromSeed('seed-before-login');
    const store = new EncryptedStore(adapter, () => currentKey, new WebCryptoCipher());
    await store.put('local_client', 'c1', { display_name: '林老师' });
    currentKey = EncryptedStore.deriveKeyFromSeed('seed-after-login');
    await store.put('local_case', 'case-1', { case_id: 'case-1' });
    expect(await store.get('local_case', 'case-1')).toEqual({ case_id: 'case-1' });
    await expect(store.list('local_client')).rejects.toThrow();
    expect(await store.list('local_client', { skipInvalid: true })).toEqual([]);
    expect(await store.list('local_case')).toEqual([{ case_id: 'case-1' }]);
  });
});

describe('出站隐私闸门', () => {
  it('ApiClient 拒绝携带域一字段的投影请求', async () => {
    const calls: string[] = [];
    const client = new ApiClient({
      baseUrl: 'https://api.example',
      fetchImpl: (async (url: string) => {
        calls.push(url);
        return new Response('{}', { status: 200 });
      }) as typeof fetch
    });
    await expect(client.postProjection({
      event_id: 'e1', case_fingerprint: 'a'.repeat(64), contribution_month: '2026-09',
      amount_bucket: '2k-1w', term_bucket: '14-30d', client_type_coarse: '小微',
      overdue_bucket: '8-30', blocker_code: '走流程', timing_choice: 'wait3', tone_level: 1,
      action_params: 'no_link', used_pattern_ids: [], outcome_code: 'right_censored',
      days_to_pay: null, relation_damage_score: 2, emitted_flag: 1, opted_in: 1,
      uploaded_at: '2026-12-01', display_name: '林老师'
    } as never)).rejects.toThrow(/UNKNOWN_FIELDS/);
    expect(calls).toEqual([]);
  });
});
