# 开工与上线前置清单

本清单区分「代码已就位」与「上线前必须由人/运维定稿」的事项，避免把产品与合规决策误当作纯技术问题。

## 已就位（可本地开发与自测）

- 规则包 `docs/spec/ruleset.json`（v1.0.0）：6 字段、18 组文案模板、R1–R6、投影白名单、基线闸门、G1 保守冷启动先验。
- `@tuoda/core`：状态机、决策引擎、红线机检、投影闸门、基线闸门、纯 TS HMAC-SHA256。
- `services/api`：`/v1/*` 与 `/admin/v1/*` 完整实现、`api/worker/migrate` 入口、`docs/spec/openapi.yaml`。
- 数据库：`deploy/db/001_server_schema.sql`（按月分区、无 `local_*`）、`002_roles_rls.sql`（`app_api`/`app_worker`/`pb_admin_ro` + RLS + `SECURITY DEFINER` 隔离函数）。
- 部署：`docker-compose.yml` 含自部署 `ocr`、`Dockerfile` 可构建、`nginx*.conf` 托管 `/admin` 与 `/admin/v1/*` 内网反代、CI 流水线与隐私契约检查脚本。
- 客户端：小程序 SPI 接入层、本地加密存储库、原生权限声明与页面契约。

## 上线前必须定稿（人工决策）

| 项 | 责任方 | 口径 / 验收方式 |
| --- | --- | --- |
| L1 群体先验校准 | 产品 + 合规 | G1 的 `cold_start_priors` 为保守占位（见 `cold-start-prior.md`），界面须标注「待校准的群体先验」；G2 首个满足 `n>=20/30`、滞后 30 天的匿名批次发布后替换 |
| 月度盐 KMS/Vault | 运维 + 安全 | 实现 `KMS_URL` 的 HTTP 协议：`GET /v1/salts/{month}/retrieve`（返回 `{salt}`，仅内存缓存 ≤60s）、`POST /v1/salts/{month}`、`POST /v1/salts/destroy-expired`、`GET /v1/salts`；`KMS_TOKEN` 经 Docker secrets 注入；`destroy_after = 月份结束 + 30 天` |
| 社区复核责任人与 SLA | 运营 | 指定双人复核名单、24h SLA、驳回必填理由；G2 前不得打开 `COMMUNITY_ENABLED` |
| 微信支付商户资质 | 产品 + 商务 | 商户号/证书序列号/收款单组件接入；未配置时 `/v1/payment-tickets` 返回 `dev_placeholder`，禁止对外宣称已支持收款 |
| 微信 `code2session` 凭据 | 运维 | 配置 `WECHAT_APPID` / `WECHAT_SECRET`；未配置时仅开发态确定性模拟 |
| 个人主体 → 企业主体迁移 | 产品 + 法务 + 运维 | 换企业 AppID 后 `identity_map(app_id)` 按新作用域分配 UID；执行 `003_subject_migration_readiness.sql` 升级存量库；设置 `SUBJECT_TYPE=enterprise` 并提升 `CONSENT_POLICY_VERSION`，旧同意失效须重新确认；同步域名备案主体与微信隐私保护指引 |
| 企业 IdP/OIDC + MFA | 运维 | 内网 `admin.tuoda.internal`、VPN/安全组、真实 `ADMIN_IP_ALLOWLIST`；`ADMIN_ENABLED` 默认关闭 |
| 隐私政策与同意文案 | 法务 + 产品 | opt-in 开关、删除权与注销入口文案；`DELETE /v1/account` 抹除 `identity_map` 与 `user_consent` |
| 监控告警阈值与备份演练 | 运维 | 告警：解析 P95>2s、5xx 率、投影拒绝率突增、复核 SLA 超时、盐到期未销毁、发件箱积压；每日 `pg_dump` 加密备份保留 30 天、季度恢复演练 |

## G1 / G2 / G3 开关基线

- G1：`COMMUNITY_ENABLED=false`、`PROJECTION_ENABLED=false`、`ADMIN_ENABLED=false`、`OCR_PROVIDER=self_hosted`。
- G2：打开 `PROJECTION_ENABLED`、`COMMUNITY_ENABLED`、`ADMIN_ENABLED`；完成 KMS 与 IdP 接入后上线复核队列、开关与规则包、运营看板与员工权限。
- G3：打开 `ADMIN_BASELINE_PUBLISH`，由 Worker 发布合规匿名批次并启用盐轮换告警与举报闭环。
