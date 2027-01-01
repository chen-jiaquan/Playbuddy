# 页面与客户端契约（7 页面）

四端页面输入事件、状态、导航与文案占位符保持一致；UI 与动效按平台规范实现。占位符 `{client}`、`{amount}`、`{delivery}`、`{due_date}`、`{overdue_days}`、`{promise_text}` 仅在本机内存渲染，出口唯一为 `ClipboardPort.writeText`。

| 页面 | 输入事件 | 核心状态 | 导航 | 占位符来源 |
| --- | --- | --- | --- | --- |
| Home | 选截图 / 粘贴文字 / 极简补录 / 老客户档案 | `source_channel`、`待判断` | → Summary | — |
| Summary | 编辑 6 字段、确认 | `fields[]`、`confidence`、`low_conf_fields`；用户改过 `conf=0` | → Decision | 端侧 OCR 或 `/v1/parse/*` |
| Decision | 选 `now`/`wait3`、选档位 0..2 | `recommend_timing`、`reason`、`evidence`、`n`、`tone_cap`、`timing_compare`、`baseline_ref`、`provisional` | → Deliver | `ruleset.json` + 本机字段 + `/v1/baseline`（G3 匿名批次） |
| Deliver | 复制文案 + 生成收款单 + 「我已发出」 | `emitted_at`、`ticket_id` | → Status | `renderTone()` |
| Status | 标记已承诺 / 已到账 / 承诺又拖 | `promised_date_exact`、`result_code`、`broken_links[BL1..BL3]` | → Home / Decision | 本机 `local_decision_log` |
| Community | 切换 `rules/patterns/benchmark/honor`、投稿、采用、举报 | 匿名条目、`adopt_count`、`sample_note`、`individual_ranking=false` | → Decision（仅用户显式采用） | `/v1/community/*`、`/v1/community/reports` |
| Account | 同意开关、E2EE 同步设置、留存策略、一键清除 | `opted_in`、`cloud_sync`、`retention_days`、`pairing_code`、`purgeAll()` | 注销 | `/v1/consent`、`/v1/sync/*`、`DELETE /v1/account` |

## 平台接入与一致性

- 小程序：`clients/miniprogram/runtime.js` 实现完整 SPI，由 `npm run build:miniprogram` 打包 `@paybuddy/core` 与 `@paybuddy/local-core` 为 `docs/miniprogram/utils/paybuddy-core.js` 并同步 `docs/miniprogram/utils/runtime.js`；`docs/miniprogram/utils/service.js` 承接 7 页面状态、四张 `local_*` 加密表与出站闸门。Community 页 G1 按 `/v1/capabilities` 的 `community_enabled` 开关隐藏。
- 原生：见 `clients/native/README.md`；Kotlin/Swift/ArkTS 内核须通过 `scripts/generate-native-golden.mjs` 生成的 `clients/native/golden-vectors.json` 20 组向量与 `npm run check:native` 闸门。
- 出站拦截：`clients/local-core/src/api-client.ts` 在 `postProjection` 前执行白名单与 `findForbiddenFields` 自检，确保 `local_*` 四表字段永不进入 HTTP 请求体。
- 本地加密：`clients/local-core/src/encrypted-store.ts` 提供 `EncryptedStore`（AES-256-GCM + 可插拔 `StorageAdapter`/`CipherPort`），`purgeAll()` 清除全部本地记录与规则缓存。
- 跨设备同步（可选）：`clients/local-core/src/e2ee-sync.ts` 提供 X25519 + AES-256-GCM 密文 blob、恢复密钥托管、设备配对与 90/180/365 天留存；仅 `cloud_sync=1` 时启用，服务端不可读、不建内容索引。
