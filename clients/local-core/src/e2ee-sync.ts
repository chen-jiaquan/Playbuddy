// G2 可选 E2EE 跨设备同步（P3-04）：端侧 X25519 + AES-256-GCM。
// 服务端仅保存不可读密文 blob 与公钥，不建内容索引、不关联域一字段、不掌握密钥。
// 运行环境：浏览器 / 微信小程序 / Node，零 Node 内置模块依赖。
import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0, b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (b === undefined ? 0 : b >> 4)];
    if (b !== undefined) out += B64[((b & 15) << 2) | (c === undefined ? 0 : c >> 6)];
    else out += '=';
    if (c !== undefined) out += B64[c & 63];
    else out += '=';
  }
  return out;
}

export function base64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) {
    throw new Error('INVALID_BASE64');
  }
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean[i] ?? '';
    const c1 = clean[i + 1] ?? '';
    const c2 = clean[i + 2] ?? '';
    const c3 = clean[i + 3] ?? '';
    const n = (B64.indexOf(c0) << 18)
      | (B64.indexOf(c1) << 12)
      | ((c2 ? B64.indexOf(c2) : 0) << 6)
      | (c3 ? B64.indexOf(c3) : 0);
    out[p++] = (n >> 16) & 255;
    if (c2) out[p++] = (n >> 8) & 255;
    if (c3) out[p++] = n & 255;
  }
  return out;
}

export interface X25519KeyPair {
  publicKey: string;   // base64, 32B
  privateKey: string;  // base64, 32B
}

export function generateX25519KeyPair(): X25519KeyPair {
  const pair = x25519.keygen();
  return {
    publicKey: bytesToBase64(pair.publicKey),
    privateKey: bytesToBase64(pair.secretKey)
  };
}

/** 由本机私钥与对端公钥协商共享密钥，HKDF 派生 32B 同步密钥。 */
export function deriveSyncKey(privateKeyB64: string, peerPublicKeyB64: string, uid: string): string {
  const shared = x25519.getSharedSecret(base64ToBytes(privateKeyB64), base64ToBytes(peerPublicKeyB64));
  const ikm = hkdf(sha256, shared, utf8ToBytes('tuoda-e2ee-sync-v1'), utf8ToBytes(uid), 32);
  return bytesToBase64(ikm);
}

/** 由用户恢复密钥派生同 uid 设备组主密钥（HKDF-SHA256，保留兼容）。 */
export function deriveKeyFromRecovery(recoveryKeyB64: string, uid: string): string {
  const ikm = hkdf(sha256, base64ToBytes(recoveryKeyB64), utf8ToBytes('tuoda-recovery-v1'), utf8ToBytes(uid), 32);
  return bytesToBase64(ikm);
}

function recoveryKeyBytes(recoveryKeyB64: string): Uint8Array {
  let bytes: Uint8Array;
  try { bytes = base64ToBytes(recoveryKeyB64); }
  catch { throw new Error('INVALID_RECOVERY_KEY'); }
  if (bytes.length !== 32) throw new Error('INVALID_RECOVERY_KEY');
  return bytes;
}

/** 恢复密钥指纹：base64url(SHA-256(recoveryKey))，与 uid 无关，作为跨设备/换机恢复命名空间 */
export function recoveryIdFromKey(recoveryKeyB64: string): string {
  return bytesToBase64(sha256(recoveryKeyBytes(recoveryKeyB64))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 由用户恢复密钥直接派生跨设备主密钥（与 uid 解耦，换机/重装后同一恢复密钥可解同一密文） */
export function deriveRecoverySyncKey(recoveryKeyB64: string): string {
  return bytesToBase64(hkdf(sha256, recoveryKeyBytes(recoveryKeyB64), utf8ToBytes('tuoda-recovery-v1'), utf8ToBytes('tuoda-recovery-sync-key'), 32));
}

export function generateRecoveryKey(): string {
  return bytesToBase64(randomBytes(32));
}

/** 恢复密钥托管：仅将恢复密钥用服务端公钥加密后存储，服务端不可解密。 */
export function wrapRecoveryKey(recoveryKeyB64: string, serverPublicKeyB64: string): { ciphertext: string; nonce: string } {
  const ephem = generateX25519KeyPair();
  const key = deriveSyncKey(ephem.privateKey, serverPublicKeyB64, 'recovery-escrow');
  const nonce = randomBytes(12);
  const ct = gcm(base64ToBytes(key), nonce, utf8ToBytes('tuoda-recovery-escrow')).encrypt(utf8ToBytes(recoveryKeyB64));
  return {
    ciphertext: bytesToBase64(concat(base64ToBytes(ephem.publicKey), ct)),
    nonce: bytesToBase64(nonce)
  };
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export interface EncryptedBlob {
  ciphertext: string; // base64(X25519 公钥 32B || AES-256-GCM 密文+tag)，服务端不可读
  nonce: string;      // base64, 12B
  updated_at: string;
}

/** 端侧加密 local_* 记录；AAD 绑定 blob_id，防止跨 blob 重放。 */
export function encryptBlob(keyB64: string, blobId: string, plaintextJson: string): EncryptedBlob {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(blobId)) throw new Error('INVALID_BLOB_ID');
  const nonce = randomBytes(12);
  const ct = gcm(base64ToBytes(keyB64), nonce, utf8ToBytes(`blob:${blobId}`))
    .encrypt(utf8ToBytes(plaintextJson));
  return { ciphertext: bytesToBase64(ct), nonce: bytesToBase64(nonce), updated_at: new Date().toISOString() };
}

export function decryptBlob(keyB64: string, blobId: string, blob: Pick<EncryptedBlob, 'ciphertext' | 'nonce'>): string {
  const ct = base64ToBytes(blob.ciphertext);
  const nonce = base64ToBytes(blob.nonce);
  if (nonce.length !== 12 || ct.length < 16) throw new Error('INVALID_CIPHERTEXT');
  return new TextDecoder().decode(
    gcm(base64ToBytes(keyB64), nonce, utf8ToBytes(`blob:${blobId}`)).decrypt(ct)
  );
}

/** 保留策略：仅允许 90 / 180 / 365 天；到期由服务端清理密文 blob。 */
export const RETENTION_DAYS = [90, 180, 365] as const;
export type RetentionDays = (typeof RETENTION_DAYS)[number];

export function isRetentionDays(value: number): value is RetentionDays {
  return (RETENTION_DAYS as readonly number[]).includes(value);
}
