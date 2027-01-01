import { describe, expect, it } from 'vitest';
import { gcm } from '@noble/ciphers/aes.js';
import { base64ToBytes, bytesToBase64, decryptBlob, deriveKeyFromRecovery, deriveRecoverySyncKey, deriveSyncKey, encryptBlob, generateRecoveryKey, generateX25519KeyPair, isRetentionDays, recoveryIdFromKey, wrapRecoveryKey } from '../src/e2ee-sync.js';

describe('P3-04 E2EE 跨设备同步内核', () => {
  it('base64 编解码与 X25519 协商两端一致', () => {
    const raw = new Uint8Array([0, 1, 2, 250, 251, 255, 65, 66]);
    expect([...base64ToBytes(bytesToBase64(raw))]).toEqual([...raw]);
    expect(bytesToBase64(base64ToBytes('aGVsbG8='))).toBe('aGVsbG8=');

    const a = generateX25519KeyPair();
    const b = generateX25519KeyPair();
    expect(base64ToBytes(a.publicKey).length).toBe(32);
    expect(deriveSyncKey(a.privateKey, b.publicKey, 'uid-1')).toBe(deriveSyncKey(b.privateKey, a.publicKey, 'uid-1'));
    expect(deriveSyncKey(a.privateKey, b.publicKey, 'uid-1')).not.toBe(deriveSyncKey(a.privateKey, b.publicKey, 'uid-2'));
  });

  it('AES-256-GCM 密文不含域一原文，AAD 绑定 blob_id', () => {
    const key = bytesToBase64(new Uint8Array(32).fill(9));
    const plain = JSON.stringify({ client: '林老师', amount: '8600', delivery: '品牌视觉方案终稿' });
    const blob = encryptBlob(key, 'local_case:case-1', plain);
    expect(blob.ciphertext).not.toContain('林老师');
    expect(blob.ciphertext).not.toContain('8600');
    expect(base64ToBytes(blob.nonce).length).toBe(12);
    expect(decryptBlob(key, 'local_case:case-1', blob)).toBe(plain);
    expect(() => decryptBlob(key, 'local_case:case-2', blob)).toThrow();
    expect(() => encryptBlob(key, '../etc/passwd', plain)).toThrow('INVALID_BLOB_ID');
  });

  it('恢复密钥托管密文仅可由服务端私钥解开，且可派生同一同步密钥', () => {
    const server = generateX25519KeyPair();
    const recovery = generateRecoveryKey();
    const wrapped = wrapRecoveryKey(recovery, server.publicKey);
    const raw = base64ToBytes(wrapped.ciphertext);
    const ephemPub = raw.slice(0, 32);
    const ct = raw.slice(32);
    // 服务端用自己的私钥与临时公钥协商，解开后得到恢复密钥
    const shared = deriveSyncKey(server.privateKey, bytesToBase64(ephemPub), 'recovery-escrow');
    const unwrapped = new TextDecoder().decode(
      gcm(base64ToBytes(shared), base64ToBytes(wrapped.nonce), new TextEncoder().encode('tuoda-recovery-escrow')).decrypt(ct)
    );
    expect(unwrapped).toBe(recovery);
    expect(deriveKeyFromRecovery(unwrapped, 'uid-1')).toBe(deriveKeyFromRecovery(recovery, 'uid-1'));
    expect(deriveKeyFromRecovery(recovery, 'uid-1')).not.toBe(deriveKeyFromRecovery(recovery, 'uid-2'));
  });

  it('恢复密钥派生与 uid 解耦，换机/重装后同一密钥可恢复密文', () => {
    const recovery = generateRecoveryKey();
    const rid = recoveryIdFromKey(recovery);
    expect(rid).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rid).toBe(recoveryIdFromKey(recovery));
    expect(deriveRecoverySyncKey(recovery)).toBe(deriveRecoverySyncKey(recovery));

    const plain = JSON.stringify({ client: '林老师', amount: '8600', delivery: '品牌视觉方案终稿' });
    const blobId = 'local_case:case-1';
    const blob = encryptBlob(deriveRecoverySyncKey(recovery), blobId, plain);
    expect(blob.ciphertext).not.toContain('林老师');
    expect(decryptBlob(deriveRecoverySyncKey(recovery), blobId, blob)).toBe(plain);

    const other = generateRecoveryKey();
    expect(recoveryIdFromKey(other)).not.toBe(rid);
    expect(() => decryptBlob(deriveRecoverySyncKey(other), blobId, blob)).toThrow();
    expect(() => recoveryIdFromKey('not-base64')).toThrow('INVALID_RECOVERY_KEY');
  });

  it('留存策略仅允许 90 / 180 / 365 天', () => {
    expect([90, 180, 365].every(isRetentionDays)).toBe(true);
    expect(isRetentionDays(30)).toBe(false);
    expect(isRetentionDays(730)).toBe(false);
  });
});
