-- 换机/重装 E2EE 恢复：按恢复密钥指纹命名空间保存不透明密文，与 uid 解耦。
-- 服务端不可读、不建内容索引；访问权由 256-bit 恢复密钥持有证明限定。
CREATE TABLE IF NOT EXISTS sync_recovery_blob (
  recovery_id          TEXT NOT NULL,
  blob_id              TEXT NOT NULL,
  ciphertext           TEXT NOT NULL,
  nonce                TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  PRIMARY KEY (recovery_id, blob_id)
);
CREATE INDEX IF NOT EXISTS idx_sync_recovery_blob_updated ON sync_recovery_blob(updated_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON sync_recovery_blob TO app_api;
GRANT SELECT, DELETE ON sync_recovery_blob TO app_worker;
