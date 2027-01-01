# 性能与容量基线

- **目标**（`docs/architecture.md` 8.1，1W DAU：均值 ~2 QPS、晚高峰 ~10 QPS）：API P95 < 200ms，解析 P95 < 2s，端侧决策 < 100ms。
- **本地基线脚本**：`npm run bench:api`（`scripts/bench-api.mjs`），在进程内 Fastify + `MemoryStore` + `MemoryRedisRuntime` 下各 400 并发请求，输出 `docs/performance-baseline.json`。
- **本地实测**（开发机，非生产网络，不含 OCR 模型推理与数据库 I/O）：

| 端点 | P50 | P95 | P99 | 吞吐 |
| --- | --- | --- | --- | --- |
| `GET /v1/capabilities` | 63.79ms | 81.76ms | 83.68ms | 4692.8 rps |
| `GET /v1/ruleset`（ETag） | 113.46ms | 113.76ms | 113.81ms | 3508.4 rps |
| `POST /v1/parse/text` | 102.72ms | 126.17ms | 128.05ms | 3097.9 rps |

- **端侧决策**：`@paybuddy/core` 为纯计算零 I/O，7 页面测试中运行全链路 < 100ms（受小程序 JSCore 真机性能影响，提审前需在真机复测）。
- **生产验收**：仍须在分离部署（PostgreSQL 16 + Redis + 自部署 OCR + 2 API 副本）环境按 1W DAU 复测 P95 与 OCR 推理耗时（P2-09 的完整验收依赖 P0-2/P0-3 与真实部署环境）。
