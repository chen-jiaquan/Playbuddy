// 微信小程序 CommonJS 内核包入口：仅导出零 Node 依赖的领域内核与本地加密存储。
// 由 scripts/build-miniprogram.mjs 打包至 clients/miniprogram/utils/tuoda-core.js。
export * from '@tuoda/core';
export { EncryptedStore, MemoryStorageAdapter } from '../clients/local-core/dist/encrypted-store.js';
export * from '../clients/local-core/dist/e2ee-sync.js';
export { gcm } from '@noble/ciphers/aes.js';
