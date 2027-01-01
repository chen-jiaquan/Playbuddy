// 域一 local_* 本地加密存储：明文永不离开设备，密钥仅存平台安全区/授权种子。
import { hmacSha256Hex } from '@tuoda/core';

export interface StorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  clear(): Promise<void>;
  keys(): Promise<string[]>;
}

export class MemoryStorageAdapter implements StorageAdapter {
  private readonly map = new Map<string, string>();
  async getItem(k: string) { return this.map.get(k) ?? null; }
  async setItem(k: string, v: string) { this.map.set(k, v); }
  async removeItem(k: string) { this.map.delete(k); }
  async clear() { this.map.clear(); }
  async keys() { return [...this.map.keys()]; }
}

export interface CipherPort {
  encrypt(plaintext: string, key: Uint8Array): Promise<{ iv: string; ciphertext: string }>;
  decrypt(iv: string, ciphertext: string, key: Uint8Array): Promise<string>;
}

/** WebCrypto AES-256-GCM（Node 22+ 与浏览器可用；小程序/原生由平台 CryptoPort 实现） */
export class WebCryptoCipher implements CipherPort {
  async encrypt(plaintext: string, key: Uint8Array): Promise<{ iv: string; ciphertext: string }> {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error('WEBCRYPTO_UNAVAILABLE: provide platform CipherPort');
    const cryptoKey = await subtle.importKey('raw', key as BufferSource, { name: 'AES-GCM' }, false, ['encrypt']);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const buf = await subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, new TextEncoder().encode(plaintext));
    return { iv: Buffer.from(iv).toString('base64'), ciphertext: Buffer.from(buf).toString('base64') };
  }

  async decrypt(iv: string, ciphertext: string, key: Uint8Array): Promise<string> {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error('WEBCRYPTO_UNAVAILABLE: provide platform CipherPort');
    const cryptoKey = await subtle.importKey('raw', key as BufferSource, { name: 'AES-GCM' }, false, ['decrypt']);
    const buf = await subtle.decrypt(
      { name: 'AES-GCM', iv: Buffer.from(iv, 'base64') },
      cryptoKey,
      Buffer.from(ciphertext, 'base64')
    );
    return new TextDecoder().decode(buf);
  }
}

export type LocalTable = 'local_client' | 'local_case' | 'local_decision_log' | 'local_user_adoption';

export class EncryptedStore {
  constructor(
    private readonly adapter: StorageAdapter,
    private readonly key: Uint8Array | (() => Uint8Array),
    private readonly cipher: CipherPort = new WebCryptoCipher(),
    private readonly namespace = 'tuoda.local.v1'
  ) {
    if (this.resolveKey().length !== 32) throw new Error('ENCRYPTED_STORE_KEY_MUST_BE_32_BYTES');
  }

  /** 动态密钥可避免 uid 在登录完成后变化导致已缓存的 store 用旧密钥加解密 */
  private resolveKey(): Uint8Array {
    return typeof this.key === 'function' ? this.key() : this.key;
  }

  static deriveKeyFromSeed(seed: string): Uint8Array {
    const hex = hmacSha256Hex('tuoda.local.key.derivation', seed);
    return new Uint8Array(Buffer.from(hex, 'hex'));
  }

  private storageKey(table: LocalTable, id: string): string {
    return `${this.namespace}:${table}:${id}`;
  }

  async put<T extends object>(table: LocalTable, id: string, record: T): Promise<void> {
    const blob = await this.cipher.encrypt(JSON.stringify(record), this.resolveKey());
    await this.adapter.setItem(this.storageKey(table, id), JSON.stringify(blob));
  }

  async get<T>(table: LocalTable, id: string): Promise<T | null> {
    const raw = await this.adapter.getItem(this.storageKey(table, id));
    if (!raw) return null;
    const { iv, ciphertext } = JSON.parse(raw) as { iv: string; ciphertext: string };
    return JSON.parse(await this.cipher.decrypt(iv, ciphertext, this.resolveKey())) as T;
  }

  async list<T>(table: LocalTable, options: { skipInvalid?: boolean } = {}): Promise<T[]> {
    const prefix = `${this.namespace}:${table}:`;
    const out: T[] = [];
    const key = this.resolveKey();
    for (const k of await this.adapter.keys()) {
      if (!k.startsWith(prefix)) continue;
      const raw = await this.adapter.getItem(k);
      if (!raw) continue;
      try {
        const { iv, ciphertext } = JSON.parse(raw) as { iv: string; ciphertext: string };
        out.push(JSON.parse(await this.cipher.decrypt(iv, ciphertext, key)) as T);
      } catch (err) {
        // 旧身份/旧设备遗留的不可读密文不应阻断启动；默认严格，调用方可显式跳过
        if (!options.skipInvalid) throw err;
        console.warn('[tuoda] 跳过不可读本机密文', k, err instanceof Error ? err.message : String(err));
      }
    }
    return out;
  }

  async remove(table: LocalTable, id: string): Promise<void> {
    await this.adapter.removeItem(this.storageKey(table, id));
  }

  /** 删除权：清除所有 local_* 记录与只读规则缓存 */
  async purgeAll(): Promise<void> {
    await this.adapter.clear();
  }
}
