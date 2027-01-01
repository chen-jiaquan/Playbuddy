# 妥搭

> 不是催款工具，是关系感知的决策层。成功定义：到账 × 关系保全。

三条红线：**零录入 · 可解释 · 不代发**。全系统不存在 `auto_send` / `send_message` 字段与接口；文案只进剪贴板，由用户切回原聊天窗口亲手粘上发出。

## 仓库结构

| 目录 | 内容 |
| --- | --- |
| `spec/` | **纳入版本管理的契约与规则资产**：`ruleset.json`、`openapi.yaml`、`field-mapping.json`、`schema.sql`（构建、CI 与数据库字典生成均依赖此目录） |
| `reports/` | 版本化生成报告：`performance-baseline.json`（`npm run bench:api`）、`数据库字典.xlsx`（`npm run docs:db-dict`） |
| `docs/` | **仅存本地项目文档**（架构、隐私政策、开发任务清单、数据库字典、性能报告、页面契约等），不存可运行代码；已加入 `.gitignore`，不同步到 GitHub |
| `prototypes/index.html` | Web 交互原型（8 步用户流程 + 独立 Web 管理后台示意） |
| `clients/miniprogram/` | 微信小程序 G1 可上线完整工程（7 页面真实内核、加密四表、出站闸门；直接用微信开发者工具导入此目录） |
| `packages/core/` | `@tuoda/core`：零 I/O 共享领域内核（状态机、决策引擎、红线机检、投影闸门、基线闸门、HMAC） |
| `services/api/` | 模块化单体：`api` / `worker` / `migrate` 三个入口，实现 `/v1/*` 与 `/admin/v1/*` |
| `services/admin/` | 独立内网管理后台静态 SPA（`edge` 托管，G2 启用） |
| `clients/` | 本地加密存储与 E2EE 同步库、API 客户端、小程序接入层、三端原生工程/内核移植与商店合规材料 |
| `deploy/` | Docker Compose、Nginx、KMS/OCR 参考服务、数据库初始化/角色授权、可观测性与灾备脚本 |

## 本地开工

需要 Node.js 22+（推荐 22 LTS）与 npm 11+。

```bash
npm ci
npm run build                # 构建内核/API 并打包小程序 CommonJS 内核与 SPI
npm test                     # 内核 + API + 小程序 + golden vector + 隐私回归测试
npm run test:miniprogram     # 小程序 7 页面契约、加密落盘、出站抓包与端云联调
npm run lint
npm run check:contract       # OpenAPI 契约与红线/不代发静态扫描
npm run check:native         # 三端 golden vector 对齐与商店合规清单校验
npm run native:golden        # 规则包变更后重新生成四端共享 golden-vectors.json
npm run docs:db-dict         # SQL 变更后同步生成 reports/数据库字典.xlsx
npm run bench:api            # 本地 API 容量基线压测
```

## 一键 Docker 启动与调试

**IDE 运行和调试一键按钮**：打开左侧「运行和调试」面板（Ctrl+Shift+D），下拉框选择 `▶ 妥搭: Docker 一键调试（F5）`，点击绿色 ▶ 或按 `F5` 即完成构建、迁移、启动与健康检查；随后选择 `🐞 妥搭: 附加到 API 容器 Inspector` 可断点调试容器内 API（`127.0.0.1:19229`）。也可选择 `▶ 妥搭: Docker 一键启动（生产态）`、`▶ 妥搭: 本地内存 API（无 Docker）` 或 `▶ 妥搭: Docker 启动并附加调试器`。对应任务定义在 `.vscode/launch.json` 与 `.vscode/tasks.json`（`Ctrl+Shift+P` → `Tasks: Run Task` 可直接点选）。

首次运行会自动从 `deploy/.env.example` 生成 `deploy/.env`（随机 `POSTGRES_PASSWORD` / `JWT_SECRET`，已被 `.gitignore` 忽略），并执行迁移与健康检查：

```bash
npm run docker:up          # 一键启动：edge/api/worker/postgres/redis/ocr + 自动迁移
npm run docker:debug       # 一键调试：G2/G3 全开 + Node Inspector 19229 + PG 15433 / Redis 16380 宿主端口
npm run docker:logs -- api # 跟踪指定服务日志（api/worker/edge/postgres/redis/ocr/kms）
npm run docker:status      # 查看容器状态
npm run docker:migrate     # 手动重放数据库迁移（幂等）
npm run docker:down        # 停止服务
npm run docker:reset -- --yes  # 清空数据卷并重建（仅本地调试）
```

`docker:debug` 会启用开发态 KMS 参考服务、`COMMUNITY_ENABLED=true`、`PROJECTION_ENABLED=true`、`ADMIN_ENABLED=true` 与轻量 OCR 调试桩（`ocr-stub`，仅返回固定样例文本行以打通截图解析链路），默认入口 `http://127.0.0.1:18081`、Inspector `19229`、PostgreSQL `15433`、Redis `16380`；需要真实 PaddleOCR 识别时设 `DEBUG_OCR_URL=http://ocr:8080` 并追加 `npm run docker:debug -- --profile ocr`。若无法直连 Docker Hub，在 `deploy/.env` 覆盖 `BASE_IMAGE` / `EDGE_IMAGE` / `POSTGRES_IMAGE` / `REDIS_IMAGE` / `OCR_PYTHON_IMAGE` 为可达镜像源（如 `docker.m.daocloud.io/library/...`）。

**无 Docker 调试**：本机未启动 Docker daemon 时可直接跑内存驱动 API：

```bash
npm run dev:api            # http://127.0.0.1:8080/healthz, /readyz, /metrics
npm run dev:worker         # 独立 Worker 进程
```

- 小程序调试：先将 `clients/miniprogram/project.config.example.json` 与 `clients/miniprogram/project.private.config.example.json` 分别复制为 `project.config.json`、`project.private.config.json`（两者含本机 AppID/开发者工具私有设置，已被 `.gitignore` 忽略），在 `project.config.json` 中把 `appid` 改为自己的小程序 AppID；`es6`/`enhance` 必须保持 `false`（内核包含 BigInt X25519，转译会把 `**` 降级为 `Math.pow` 导致加载失败，勿重新开启）；再用微信开发者工具导入 `clients/miniprogram/`。开发态自动连 `http://127.0.0.1:18081`，真机或改端口时在 Console 执行 `wx.setStorageSync('tuoda.dev.apiBaseUrl', 'http://<电脑IP>:18081')` 覆盖；开发态静默登录使用本机稳定匿名标识 `tuoda.dev.install_id`（无需 `wx.login` 的一次性 code），保证重新编译后 `uid` 与本机密文仍可读；清除该键或一键清除本机数据会重置开发态身份
- 原型预览：`cd prototypes && python3 -m http.server 8000`，打开 `http://localhost:8000/index.html`
- API 健康检查：`GET /healthz`、`GET /readyz`、`GET /metrics`
- 接口契约：`spec/openapi.yaml`
- 本地文档（不同步 GitHub）：`docs/开发任务清单.md`、`docs/spec/ops-readiness.md`、`docs/隐私政策.md` 等

## 开工状态

Phase 1～5 代码侧已全部实现并打勾：小程序 7 页面真实内核与加密四表、opt-in 投影与社区复核闭环、E2EE 跨设备同步、三端原生工程与内核移植、G3 匿名基准切换/回滚与正向履约荣誉、拆机演练脚本均已完成，共 59 项自动化测试通过。`COMMUNITY_ENABLED=false`、`PROJECTION_ENABLED=false`、`ADMIN_ENABLED=false` 为默认安全态。仍需人工定稿与外部实机验收：P0 定稿、P1-11 微信提审、P2-01/03～05/07/09 真实 PG/KMS/OCR/微信凭据与容量实测、P4 三端工具链编译与商店提审、P5 多机部署演练；详见 `docs/开发任务清单.md` 与 `docs/spec/ops-readiness.md`。
