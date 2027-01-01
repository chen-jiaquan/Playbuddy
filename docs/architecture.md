# 妥搭系统架构设计

| 项目 | 内容 |
| --- | --- |
| 文档版本 | v1.0 |
| 日期 | 2026-12-31 |
| 依据原型 | `prototypes/index.html`（Web 交互原型）、`docs/spec/schema.sql`、`docs/spec/field-mapping.json` |
| 目标平台 | 微信小程序、Android、iOS、HarmonyOS NEXT |
| 部署形态 | 前后端分离 + Docker Compose 容器化部署 |
| 文档边界 | `docs/` 仅存项目相关文档（架构、规范、契约、政策、任务清单、数据库字典、性能报告），**不存可运行代码**；客户端代码在 `clients/`，交互原型在 `prototypes/` |

---

## 1. 设计目标与原型约束

### 1.1 产品定位与成功定义

原型定义：**「不是催款工具，是关系感知的决策层」**。卡住自由职业者的不是「不知道谁欠钱」，而是「该不该现在催、用什么分寸催、发完怎么接」。

- **成功定义**：到账 × 关系保全（二者缺一不可，回款上升但关系损伤上升视为反证）。
- **北极星指标**：打开 → 发出的犹豫时长中位数下降。

### 1.2 三条红线（架构级不可协商约束）

| 红线 | 原型口径 | 架构强制手段 |
| --- | --- | --- |
| **零录入** | 不空白表单、不读取聊天记录、不自动同步、不账号托管；主入口截图解析，辅入口粘贴文字，降级极简补录，复利老客户档案 | 采集通道抽象为 `CapturePort`；无「聊天记录读取」「后台自动同步」能力接口；服务端不提供 `local_*` 写入接口 |
| **可解释** | 不做黑箱关系分；区间来自同档位匿名聚合；关系资本是上限提示而非打分；选高档给风险提示但不禁止 | 决策引擎为确定性规则 + 群体先验区间；响应必须携带 `reason`、`evidence`、`n`、`tone_cap`；社区内容永不自动改写用户文案 |
| **不代发** | 文案只进剪贴板，由用户切回原聊天窗口亲手粘上发出 | 全系统 **不存在** `auto_send` / `send_message` 字段与接口；`ClipboardPort` 仅提供 `writeText`；状态「已发出」只能由用户主动确认 |

### 1.3 从原型提取的页面与业务能力

| 页面 | 核心能力 | 端侧/服务端归属 |
| --- | --- | --- |
| 浮窗首页 `home` | 待判断卡片、四入口（截图/粘贴/极简补录/老客户档案）、状态回流与同行圈子入口 | 端侧 |
| 对账摘要 `summary` | 6 字段（客户、金额、交付内容、约定账期、对方承诺、当前卡点）+ 置信度；`<85%` 低把握提示；用户改过即视为已确认 | 端侧内核 + 一次性解析服务 |
| 决策卡 `decision` | 时机建议（现在发 / 再等 3 天）、7 日到账区间与关系成本对照、关系资本上限、三档分寸、对方读感预演、接话预案 | 端侧内核 + 只读基线快照 |
| 送达 `deliver` | 文案复制到剪贴板 + 收款单（一屏两件事），保存收款单到相册，用户手动标记「我已发出」 | 端侧 + 支付/收款单服务 |
| 状态回流 `status` | 5 段轨道、3 处断链（生成未发 / 发了没承诺日 / 承诺又拖）、闭环规则 | 端侧状态机 |
| 同行圈子 `community` | 规则公示、措辞经验（G2）、匿名基准与履约荣誉（G3）、红线机检 + 人工复核、采用计数 | 服务端 + 端侧缓存 |
| 身份与隐私 `account` | 静默登录、按需授权、匿名聚合开关、隐私边界、删除权 | 端侧 + 身份/同意服务 |

### 1.4 三域数据边界（来自 `docs/spec/schema.sql`）

```
域一 local_*     本机私有域：称呼、精确金额、交付原文、精确日期、承诺原文、文案原文、承诺日
                 → 仅存用户设备，永不上传，服务端数据库不存在这些表
域二 agg_*       匿名事件域：仅白名单分桶字段 + pattern_id，需 opted_in=1
                 → 唯一入口为受控投影，case_fingerprint 不落展示域
域三 community_* 社区公开域：匿名规则、匿名句式范式、聚合快照
                 → 禁止出现 case_fingerprint / pseudonym_id / openid / 任何个案实体
```

**核心原则**：回流 = 域边界上的受控投影，禁止跨域直传原始记录。

### 1.5 约束 → 架构落地对照

| 约束 | 架构落地 |
| --- | --- |
| 小程序 + Android + iOS + 鸿蒙 | 平台原生 UI + 共享领域内核与声明式规则包 + 平台能力 SPI + 跨端契约测试 |
| Docker 部署 | 模块化单体 API + 独立 Worker + Nginx + PostgreSQL + Redis，全组件容器化、Compose 编排 |
| 前后端分离 | 客户端仅依赖 HTTPS REST JSON；后端无 UI 模板、无会话 Cookie；规则包与基线快照只读下发 |
| 三域零越界 | 端侧加密本地库 + 服务端投影白名单校验 + 数据库级表隔离 + 自动化隐私回归测试 |
| 不代发 | 无消息发送接口；剪贴板为唯一文案出口 |
| 零录入 | 一次性解析（内存处理、TTL ≤ 60s、不落盘、不记日志） |
| L1 冷启动 | 无个人样本时，决策区间取匿名聚合群体先验，个人回款结果只做缓慢收缩，不做在线重拟合 |

---

## 2. 总体架构

### 2.1 上下文视图

```mermaid
flowchart LR
  U["自由职业者 / 用户"]
  MP["微信小程序<br/>原生 WXML/WXSS"]
  AN["Android<br/>Kotlin + Compose"]
  IO["iOS<br/>Swift + SwiftUI"]
  HM["HarmonyOS NEXT<br/>ArkTS + ArkUI"]
  SYS["妥搭服务端<br/>Docker 集群"]
  WX["微信支付<br/>收款单/收款码"]
  MOD["内容复核后台<br/>人工审核队列"]

  U --> MP & AN & IO & HM
  MP --> WX
  AN & IO & HM --> WX
  MP & AN & IO & HM -->|"HTTPS / TLS 1.3<br/>仅白名单字段"| SYS
  SYS --> MOD
```

### 2.2 容器视图

```mermaid
flowchart TB
  subgraph CLIENT["客户端（本地优先，4 端）"]
    UI["表现层：7 页面 + 浮窗/元服务卡片"]
    UC["用例编排层"]
    CORE["共享领域内核 @tuoda/core<br/>状态机 / 决策引擎 / 红线机检 / 投影器"]
    SPI["平台能力 SPI<br/>Capture / Clipboard / Identity / SecureStore / Ticket / Crypto"]
    DB["本地加密库 local_*<br/>绝不上传"]
    UI --> UC --> CORE --> SPI --> DB
  end

  subgraph EDGE["Docker 部署边界"]
    NG["edge · Nginx<br/>TLS 终止 / 限流 / 安全头 / 静态资源"]
    API["api · 模块化单体<br/>Identity / Parse / DecisionRef / Community / Projection / Admin"]
    WK["worker · 批任务<br/>基线聚合 / 月度盐轮换 / 机检 / 清理"]
    PG[("PostgreSQL 16<br/>agg_* / community_* / 运维表")]
    RD[("Redis 7<br/>限流 / 幂等 / 缓存")]
    OT["OTel + Prometheus + Grafana + Loki"]
    NG --> API
    API --> PG & RD
    WK --> PG & RD
    API & WK & NG --> OT
  end

  CLIENT -->|"HTTPS REST · 短时 JWT"| NG
```

### 2.3 前后端分离边界与信任模型

| 维度 | 前端（4 端客户端） | 后端（Docker 服务） |
| --- | --- | --- |
| 职责 | 采集、本地加密存储、决策计算、文案渲染、剪贴板送达、状态机、投影前白名单自检 | 静默身份签发、一次性 OCR/文本解析、规则包与基线快照下发、社区内容治理、受控投影入库、匿名聚合批处理 |
| 数据存储 | `local_*` 全量明文于设备加密区 | 仅 `agg_*`、`community_*` 与身份/同意/复核运维表；**无 `local_*` 表** |
| 通信协议 | HTTPS + JSON（ multipart 仅用于一次性图片解析） | 无状态 REST，短期 JWT，ETag 缓存规则包 |
| 信任边界 | 用户设备是私有域唯一可信执行点 | 服务端对上传内容持「零信任」：投影网关做 schema + 白名单 + 枚举 + 闸门二次校验，拒绝一切未声明字段 |
| 禁止事项 | 禁止自动发送、禁止后台上传聊天原文 | 禁止存图、禁止存精确金额/日期/称呼、禁止存 openid 与 agg_event 的关联 |

### 2.4 关键架构决策（ADR）

| ADR | 决策 | 理由 | 备选与代价 |
| --- | --- | --- | --- |
| ADR-01 | **本地优先（Local-First）**：`local_*` 只在设备，服务端不设私有域表 | 直接满足隐私边界与「不上传原文」；离线可用；页面 7 个流程中 6 个无需联网 | 跨设备同步与订阅必须走 E2EE（见 ADR-06），无法做服务端明文检索 |
| ADR-02 | **平台原生 UI + 共享领域内核**，不做单一跨端 UI 框架 | 鸿蒙 NEXT 以 ArkTS/ArkUI 为原生，uni-app/Taro/Flutter 对鸿蒙与系统级能力（剪贴板图片、HUKS、元服务卡片）支持不一致；原生 UI 能保证「微信口语」交互质感与平台合规 | 需维护 4 端 UI，但通过页面契约 + 契约测试控制漂移；MVP 阶段微信小程序可直接沿用现有原型代码 |
| ADR-03 | **共享内核采用 ArkTS 兼容的 TypeScript 严格子集 + 声明式 JSON 规则包** | 一份纯函数内核可直接被小程序、Web、后端 Node.js、HarmonyOS ArkTS 复用；Android/iOS 以 Kotlin/Swift 实现同等内核并通过 golden vector 契约测试对齐；规则包（红线正则、档位模板、投影白名单、闸门参数）唯一来源，杜绝 4 端规则漂移 | 不使用 `any`、动态反射、eval；Android/iOS 需承担内核双实现成本，可用 Hermes/JSC 嵌入内核作后续优化 |
| ADR-04 | **模块化单体 API + 独立 Worker**，而非 upfront 微服务 | 业务域小、Docker 单机/小规模即可承载；共享事务与部署简单；按限界上下文分区，未来可平滑拆分 `parse-service`、`baseline-service` | 单体扩容粒度粗，但因解析为无状态短任务，可独立水平扩 `api` 副本 |
| ADR-05 | **解析一次性内存处理**：图片/文本不落盘、不进对象存储、不进日志 | 原型明确「截图只用于一次性解析，不存聊天原文与截图」 | 端侧 OCR 优先（Android ML Kit / iOS Vision / HarmonyOS Vision Kit），仅小程序或端侧低置信度时回退服务端，回退需明确提示；服务端实现见 ADR-09 |
| ADR-06 | **跨设备同步与订阅采用端到端加密（E2EE）**，服务端只存密文 blob | 回应原型「待钉口径」：既满足老客户档案复利与跨设备状态回流，又不破「服务端不可读私有域」红线 | 用户丢失密钥则无法恢复（明确告知）；MVP 不开跨设备同步与订阅，G2 后按需授权开启 |
| ADR-07 | **匿名基准固定批次发布**，不做实时查询与下钻 | 满足 `field-mapping.json` 中 n≥20 / 两维 n≥30 / 滞后 30 天 / 取整 / 互补抑制 / 禁止下钻 | 数据新鲜度低，但换取反推风险可控 |
| ADR-08 | **月度轮换盐由服务端 KMS 托管、30 天后销毁**，指纹只在投影瞬间于内存计算 | 满足 `pseudonym_id=HMAC(月度盐, openid)` 且「不落表、不展示」，盐销毁后历史 agg_event 与身份不可再关联 | 上传瞬间服务端内存可计算关联，需通过投影审计、最小权限与盐自动销毁约束；不向客户端暴露盐 |
| ADR-09 | **服务端 OCR 默认自部署，并通过 `OcrProvider` SPI 预留第三方适配器**（见 4.9） | 自部署零按次调用费、图片不出自有基础设施，契合零录入与隐私红线；配置化切换避免业务代码耦合单一厂商 | 自部署需承担 GPU/运维与中文聊天截图调优；第三方仅在合同禁止留存与训练、且通过准入红线后按需启用 |

---

## 3. 客户端架构（小程序 / Android / iOS / HarmonyOS）

### 3.1 分层模型

```mermaid
flowchart TB
  subgraph P["① 表现层 Presentation（平台原生）"]
    P1["Home / Summary / Decision / Deliver / Status / Community / Account"]
    P2["平台入口：小程序浮窗 · Android 快捷方式 · iOS 小组件 · 鸿蒙元服务卡片"]
  end
  subgraph U["② 用例编排层 UseCase"]
    U1["CaptureUseCase · ConfirmSummaryUseCase · DecideUseCase"]
    U2["DeliverUseCase · TrackStatusUseCase · ContributeUseCase"]
  end
  subgraph D["③ 共享领域内核 @tuoda/core（纯逻辑，无平台 API）"]
    D1["CaseAggregate / DecisionLog / StateMachine"]
    D2["DecisionEngine · ToneRenderer · RedlineChecker"]
    D3["ProjectionGate · BaselineGate · RulesetLoader"]
  end
  subgraph S["④ 平台能力层 Platform SPI"]
    S1["CapturePort · ClipboardPort · IdentityPort"]
    S2["SecureStorePort · PaymentTicketPort · NotifyPort · CryptoPort"]
  end
  subgraph L["⑤ 本地存储层"]
    L1["local_client / local_case / local_decision_log / local_user_adoption"]
    L2["规则包与基线快照只读缓存（带版本号与 ETag）"]
  end
  P --> U --> D --> S --> L
  D -.->|"只读调用"| S
```

### 3.2 共享领域内核与声明式规则包

`@tuoda/core` 为 **零 I/O 纯函数库**，对外暴露：

| 模块 | 输入 → 输出 | 关键不变量 |
| --- | --- | --- |
| `StateMachine` | 事件 → 5 段轨道状态 + 3 处断链 | 沉默视为未闭环；仅 `paid` / `unpaid_escalated` 可关闭一轮 |
| `SummaryValidator` | 6 字段 + confidence → 低把握列表 | 任一 `<0.85` 标记「请确认」；用户编辑后 `conf=0` 视为已核对；客户与金额必填 |
| `DecisionEngine` | `local_case` + `local_client` + `baseline_snapshot` → `timing`, `tone_cap`, `reason`, `now/wait3 区间` | 输出必须可解释；社区内容不得修改 `tone_cap`；冷启动用群体先验 |
| `ToneRenderer` | `blocker_code` + `tone_level` + 本机字段 → 2–4 行口语 + 读感预演 + 接话预案 | 仅渲染到内存字符串，出口唯一为 `ClipboardPort.writeText` |
| `RedlineChecker` | 文本 → R1–R6 命中项 | 与 `field-mapping.json` 的 `redline_checks` 保持同一规则包版本 |
| `ProjectionGate` | `local_*` + `opted_in` → `agg_event` 候选 JSON | 只输出白名单；`emitted_at IS NOT NULL`；`result_code IN ('paid','unpaid_escalated')`；`opted_in=1`；精确字段一律分桶 |
| `BaselineGate` | 快照元数据 → 可展示性 | `n>=20`（两维 `n>=30`）、`lag>=30d`、最多二维、取整、互补抑制 |

**声明式规则包 `ruleset.json`**（服务端版本化下发，端侧 ETag 缓存）：
- `fields`：6 个摘要字段的 label、必填、低把握阈值；
- `tones`：三档文案模板、关系成本、接话预案；
- `redlines`：R1–R6 正则与排除规则；
- `buckets`：金额/账期/逾期分桶枚举；
- `projection_whitelist`：与 `field-mapping.json` 的 `decision_to_agg.fields` 一一对应；
- `baseline_gate`：与 `agg_to_baseline.gate` 一一对应。

规则包版本号写入 `local_decision_log`，使历史决策可复现、可审计、可回滚。

### 3.3 平台能力抽象 SPI

| Port | 统一契约 | 禁止事项 |
| --- | --- | --- |
| `CapturePort` | `fromScreenshot()` / `fromClipboardText()` / `fromQuickInput()` / `fromArchive()` | 无 `readChatHistory()`、无后台自动采集 |
| `ClipboardPort` | `writeText(text): boolean` | 无 `sendMessage()`、无 `openChatAndPaste()` |
| `IdentityPort` | `silentId(): {platform, token}` / `authorize(scope)` | 无注册表单、无强制登录墙 |
| `SecureStorePort` | CRUD `local_*` + 密钥管理 + `purgeAll()` | 明文不得落 SharedPreferences/UserDefaults/plist |
| `PaymentTicketPort` | `createTicket(amount, delivery)` / `saveToAlbum()` | 不自动发送给任何联系人 |
| `NotifyPort` | `scheduleLocalReminder(at)` / `subscribe(scene)` | 不基于聊天内容触发提醒 |
| `CryptoPort` | `aesGcmEncrypt/Decrypt` / `hmacSha256` | 密钥仅存平台安全区 |

### 3.4 四端实现映射表

| 能力 | 微信小程序 | Android | iOS | HarmonyOS NEXT |
| --- | --- | --- | --- | --- |
| UI 技术栈 | 原生 WXML/WXSS（沿用现有原型） | Kotlin + Jetpack Compose | Swift + SwiftUI | ArkTS + ArkUI |
| 内核复用 | `@tuoda/core` TS 直接打包 | Kotlin 内核 + golden vector 对齐（可选 Hermes 嵌入） | Swift 内核 + golden vector 对齐（可选 JSC） | ArkTS 兼容子集直接复用 `@tuoda/core` |
| 截图录入 | `wx.chooseMedia` `sourceType:['album']`（**小程序读不到剪贴板图片**） | Photo Picker；Android 13+ 用户授权后可读取剪贴板图片 | PHPicker / `UIPasteboard`（系统粘贴确认提示） | 图库 picker / `pasteboard` |
| 文字录入 | `wx.getClipboardData` | `ClipboardManager` | `UIPasteboard.general.string` | `pasteboard.getPasteboard()` |
| OCR | 服务端一次性解析（默认自部署，见 4.9；端侧 WASM 为可选优化） | ML Kit Text Recognition（端侧优先） | Vision `VNRecognizeTextRequest`（端侧优先） | Vision Kit OCR（端侧优先） |
| 剪贴板只写 | `wx.setClipboardData` | `ClipboardManager.setText` | `UIPasteboard.general.string` | `pasteboard.setData` |
| 静默身份 | `wx.login` → `code` → 后端换 `openid` | 安装生成随机匿名 UUID（存 Keystore，**不读 IMEI/Android ID**） | 安装生成随机 UUID（存 Keychain） | 华为匿名应用账号 AAID |
| 按需授权 | 微信授权（跨设备同步/订阅消息） | Google 登录 / 厂商推送 | Sign in with Apple / APNs | 华为账号 / Push Kit |
| 本地加密库 | `wx.setStorage` + AES-GCM（密钥由种子派生） | SQLCipher + Android Keystore | SQLCipher + Keychain | 关系型数据库 + HUKS 密钥 |
| 收款单 | 微信支付收款单/收款码组件 | 服务端生成收款链接/二维码 → 保存相册 | 同左 | 同左 |
| 常驻入口 | **无真后台浮窗**：小程序浮窗/「添加到我的小程序」+ 会话内常驻栏 | 桌面快捷方式 / 可选悬浮球（默认关） | 主屏幕小组件 / 快捷指令 | 元服务卡片 / 桌面卡片 |
| 本地提醒 | 微信订阅消息（按需授权） | 本地通知 + 厂商通道 | 本地通知 + APNs | 代理提醒 + Push Kit |

> **原型偏差说明**：原型中的「浮窗常驻」在微信小程序中不能跨应用常驻悬浮，架构上降级为「会话内常驻入口 + 微信浮窗/我的小程序」，并在首页明示入口路径；App/鸿蒙端可用系统级卡片/快捷方式补足，但默认不申请悬浮窗权限，避免隐私观感倒退。

### 3.5 本地数据模型与加密

端侧完整落库 `docs/spec/schema.sql` 的域一四张表：`local_client`、`local_case`、`local_decision_log`、`local_user_adoption`（**这四张表只存在于客户端**）。

- 加密粒度：数据库文件级加密（SQLCipher / HUKS）+ 敏感列（称呼、金额原文、交付原文、承诺原文、文案原文）应用层 AES-GCM 二次加密。
- 密钥：设备安全区生成，不上传、不备份到云端；小程序端使用用户授权种子 + 设备特征派生，换机后需重新授权或走 E2EE 跨设备同步与订阅恢复。
- 删除权：`Account` 页一键 `purgeAll()`，清除本地库与规则缓存；注销时同步抹除后端 `identity_map` 与同意记录，`agg_event` 因盐轮换已断链不可回溯。
- 留存口径（回应原型「待钉口径」）：MVP 仅本机，无到期自动清除；用户可逐案或全量删除；G2 开启跨设备同步与订阅时用户可选 90/180/365 天本地留存策略，E2EE 密文随账号注销一并删除。

### 3.6 身份三层与跨设备同步与订阅口径

| 层级 | 小程序 | Android / iOS / 鸿蒙 | 是否拦主流程 |
| --- | --- | --- | --- |
| 静默身份 | `wx.login` → `openid` → 后端签发匿名 UID + 短期 JWT | 匿名安装 UUID → 后端签发匿名 UID + 短期 JWT | 否（无登录页） |
| 按需授权 | 跨设备同步、订阅消息 | 平台账号、推送、相册/剪贴板权限 | 否（触发时才弹） |
| 注册表单 | **永不做** | **永不做** | — |

**E2EE 跨设备同步与订阅（G2）**：客户端本地生成同步密钥（X25519 + AES-256-GCM），用用户平台身份公钥包装后托管一份恢复密钥；上传内容仅为 `local_*` 表的密文 blob，服务端无法解密、不建索引、不存明文；多端通过设备配对交换密钥。未开启跨设备同步与订阅时，任何 `local_*` 数据不离开设备。

### 3.7 关键流程时序

```mermaid
sequenceDiagram
  actor U as 用户
  participant C as 客户端内核
  participant P as 平台能力
  participant S as 服务端
  U->>P: 相册选图 / 粘贴文字 / 极简补录
  P->>C: 原始输入
  alt 端侧 OCR 可用（Android/iOS/鸿蒙）
    C->>C: 端侧 OCR 提取 6 字段 + 置信度
  else 小程序 / 端侧低置信度
    C->>S: POST /v1/parse/image 或 /parse/text（一次性，TTL<=60s）
    S-->>C: 6 字段 + confidence（不落盘、不记日志）
  end
  C->>U: Summary 页核对（<85% 提示，用户改过即确认）
  U->>C: 确认无误
  C->>C: DecisionEngine 生成时机/区间/三档/上限/预案
  C->>U: Decision 页（可解释、可干预）
  U->>C: 选择档位并点击「复制文案 + 收款单」
  C->>P: ClipboardPort.writeText(文案)
  C->>S: POST /v1/payment-tickets（仅生成收款单）
  U->>P: 切回原聊天窗口亲手粘贴发送
  U->>C: 在 Deliver 页点击「我已发出」
  C->>C: 状态机写 emitted_at，进入 5 段轨道
  C->>U: Status 页展示 3 处断链与补救
  opt 闭环且 opted_in=1
    C->>C: ProjectionGate 白名单投影与自检
    C->>S: POST /v1/projections（仅 agg 白名单字段）
  end
```

### 3.8 客户端代码目录结构与同步约定

当前仓库各端目录结构（基线，与 `docs/开发任务清单.md` 的状态一致）：

```text
# 微信小程序：完整工程，微信开发者工具直接导入 clients/miniprogram/
# G1 真实内核接入（P1-01～P1-10 已实现）
clients/miniprogram/
├── app.js / app.json / app.wxss      # 注册 7 页面、全局样式、bootstrap()
├── project.config.json / sitemap.json
├── utils/
│   ├── config.js                     # API_BASE_URL 与隐私政策/投诉入口配置
│   ├── tuoda-core.js                 # 生成：@tuoda/core + EncryptedStore + AES-GCM CJS 包
│   ├── runtime.js                    # SPI 源码：Capture / Clipboard / Identity /
│   │                                 # SecureStore(AES-256-GCM) / PaymentTicket / Notify / Transport
│   └── service.js                    # 业务服务：四张 local_* 加密表、内核调用、出站闸门
└── pages/
    ├── home/         # home.js / .json / .wxml / .wxss（隐私同意、三入口、档案）
    ├── summary/      # 6 字段核对闸门、conf=0、修改率回流
    ├── decision/     # decide()/renderTone()、区间与先验标注、超档提示
    ├── deliver/      # ClipboardPort 唯一出口、收款单、我已发出
    ├── status/       # 5 段状态机、BL1/BL2/BL3、承诺日与结果
    ├── community/    # G2/G3 匿名规则、措辞经验、匿名基准与履约荣誉、举报
    └── account/      # opt-in、E2EE 同步设置、purgeAll()、注销与隐私文案

prototypes/
└── index.html                        # Web 交互原型（8 步用户流程 + 独立 Web 管理后台示意）

docs/                                 # 仅存项目文档，严禁放置可运行代码
├── architecture.md / 隐私政策.md / 开发任务清单.md / 数据库字典.xlsx
├── performance-baseline.md / performance-baseline.json
└── spec/                             # schema.sql、openapi.yaml、ruleset.json 等契约与规范

scripts/
├── build-miniprogram.mjs             # 打包内核 CJS 包至 clients/miniprogram/utils/tuoda-core.js
├── miniprogram-entry.mjs             # 打包入口（含 E2EE X25519 + AES-GCM）
├── generate-native-golden.mjs        # 从 @tuoda/core 生成四端共享 golden vector
├── check-contract.mjs                # OpenAPI / 红线 / 小程序边界静态闸门
└── check-native.mjs                  # ArkTS 20 组向量实测 + Kotlin/Swift 对齐校验
tests/miniprogram/
├── wx-harness.ts                     # wx 运行时与抓包模拟器
├── contract.test.ts                  # 7 页面契约与 golden vector
├── privacy.test.ts                   # 加密落盘、出站隐私回归与静态扫描
├── integration.test.ts               # 小程序 ↔ 服务端端云联调
├── g2.test.ts                        # opt-in 投影、社区复核与 E2EE 同步闭环
└── g3.test.ts                        # 匿名基准切换/回滚、履约荣誉与举报闭环

# Android / iOS / HarmonyOS NEXT：工程脚手架 + 内核移植 + 7 页面 SPI + 合规材料
clients/native/
├── README.md                         # 四端映射与内核对齐说明
├── golden-vectors.json               # 20 组典型 case + 哈希/HMAC 向量
├── android/
│   ├── settings.gradle.kts / build.gradle.kts / gradle.properties
│   ├── gradle/wrapper/gradle-wrapper.properties
│   └── app/
│       ├── build.gradle.kts / proguard-rules.pro
│       └── src/main/AndroidManifest.xml
│       └── src/main/java/com/tuoda/
│           ├── MainActivity.kt
│           ├── core/TuodaCore.kt
│           ├── spi/TuodaPorts.kt
│           └── ui/TuodaApp.kt
│       └── src/test/java/com/tuoda/core/GoldenVectorTest.kt
├── ios/
│   ├── Info.plist
│   └── Tuoda.xcodeproj/project.yml # XcodeGen 工程定义
│   └── Tuoda/
│       ├── Tuoda.entitlements / PrivacyInfo.xcprivacy
│       ├── Core/TuodaCore.swift
│       ├── SPI/TuodaPorts.swift
│       └── UI/TuodaApp.swift
│   └── TuodaTests/GoldenVectorTests.swift
├── harmonyos/
│   ├── build-profile.json5 / hvigorfile.ts / oh-package.json5 / module.json5 / README.md
│   └── entry/src/main/ets/
│       ├── core/Crypto.ets / TuodaCore.ets
│       ├── spi/TuodaPorts.ets
│       └── pages/Index.ets
└── compliance/
    ├── android-data-safety.md        # Google Play 数据安全表单映射
    ├── ios-app-privacy.md            # App Store 隐私标签映射
    └── harmonyos-privacy.md          # 华为应用市场隐私声明映射

# 四端共享本地能力层（@tuoda/local-core）
clients/local-core/
├── package.json / tsconfig.json
├── src/
│   ├── encrypted-store.ts            # AES-256-GCM 本地加密存储、purgeAll()
│   ├── api-client.ts                 # API 客户端 + 出站隐私闸门
│   ├── e2ee-sync.ts                  # X25519 + AES-256-GCM 跨设备同步、恢复密钥托管
│   └── index.ts
├── test/encrypted-store.test.ts / e2ee-sync.test.ts
└── dist/                             # 构建产物（忽略入库）

# 相关共享资产
packages/core/                        # @tuoda/core 零 I/O 领域内核
docs/spec/ruleset.json                # 声明式规则包单一来源
```

**目录与文档边界约定**：`docs/` 只存储项目相关文档（架构、规范、契约、政策、任务清单、数据库字典与性能报告），**不存任何可运行代码**；可运行代码统一放在 `clients/`、`packages/`、`services/`、`scripts/`、`deploy/`，交互原型放在 `prototypes/`。后续任何端的目录新增、改名、迁移或拆分，必须在同一提交内同步更新本节目录树，并核对 `docs/spec/client-contract.md`、`docs/隐私政策.md` 平台附录与 `docs/开发任务清单.md` 中对应路径；`npm run check:contract` 与 CI 以此节及实际源码一致性作为审查依据。小程序内核或 SPI 改动后须执行 `npm run build:miniprogram` 刷新 `clients/miniprogram/utils/tuoda-core.js`（`utils/runtime.js` 为 SPI 源码，直接修改即可，无需复制），再运行 `npm run test:miniprogram`。规则包版本或决策逻辑变更后须执行 `npm run native:golden` 重新生成 `clients/native/golden-vectors.json`，并执行 `npm run check:native` 校验三端内核对齐。

**数据库字典同步约定**：`docs/数据库字典.xlsx` 由 `scripts/generate-db-dictionary.mjs`（`npm run docs:db-dict`）从 `docs/spec/schema.sql`、`deploy/db/001_server_schema.sql`、`deploy/db/002_roles_rls.sql` 自动生成。后续任何表、字段、索引、约束或角色权限调整，须在同一提交内修改 SQL 源文件、执行 `npm run docs:db-dict` 更新 Excel，并在「变更记录」页登记变更。

---

## 4. 服务端架构

### 4.1 模块划分（模块化单体 + 独立 Worker）

`api` 与 `worker` 使用同一代码库与镜像（`deploy/Dockerfile`，Node.js 22 LTS + TypeScript，HTTP 框架推荐 Fastify 或 NestJS，配合 TypeBox/Zod 做投影白名单与 API schema 校验），通过不同启动入口区分角色；模块按限界上下文隔离，跨模块只能通过显式接口调用。整体技术栈选型与容量规划见第 10 章。

| 模块 | 职责 | 读写表 |
| --- | --- | --- |
| `Identity` | 静默登录换 UID、JWT 签发/刷新、账号注销、同意状态 | `identity_map`、`user_consent` |
| `Parse` | 一次性 OCR/文本解析（内存处理、TTL ≤ 60s）、6 字段与置信度归一化；经 `OcrProvider` 调用默认自部署 OCR 或配置化第三方适配器（见 4.9） | 无持久化；仅 Redis 幂等键 |
| `DecisionRef` | 下发 `ruleset.json`、G3 基线快照、社区预案（只读、带 ETag） | `baseline_snapshot`、`community_pattern` |
| `Community` | 规则/句式投稿、R1–R6 机检调用、人工复核队列、采用计数、举报 | `community_rule`、`community_pattern`、`moderation_audit` |
| `Projection` | **local→agg 唯一入口**：严格 schema、白名单、枚举、分桶合法性、opt-in、去重、月度盐 HMAC 指纹 | `agg_event`、`monthly_salt_meta` |
| `Admin` | 复核工作台、基线批次发布、闸门校验、盐轮换审计、合规报表、内部员工与权限管理、运营看板与系统运维；对独立 Web 管理后台提供 `/admin/v1/*` 接口（见 4.8） | 白名单运维表、`admin_audit`、`community_*`、`baseline_snapshot`；禁读 `identity_map` |
| `Worker` | 月度盐轮换与 30 天后销毁、KM 7/14/30 与分位批计算、互补抑制、社区计数、过期数据清理 | `agg_event`、`baseline_snapshot`、`community_*` |

### 4.2 三域数据在服务端的落地与禁区

```mermaid
flowchart LR
  subgraph DEV["客户端设备（域一）"]
    L["local_*<br/>精确实体 + 文案原文"]
  end
  subgraph SVR["服务端 Docker"]
    G["Projection 网关<br/>白名单 / 枚举 / 分桶 / opt-in / 去重"]
    A["域二 agg_event<br/>仅分桶 + 指纹 + 结果"]
    B["基线批处理<br/>n≥20/30 · 滞后30天 · 取整 · 抑制"]
    C["域三 community_*<br/>匿名范式 + 聚合快照"]
    M["机检 + 人工复核"]
  end
  L -->|"受控投影（仅闭环 + opted_in）"| G --> A --> B --> C
  L -.->|"仅投稿匿名范式"| M --> C
  C -->|"只读下发：规则包 / 基线 / 预案"| L
```

**数据库级禁区**：
- PostgreSQL 中不存在 `local_client` / `local_case` / `local_decision_log` / `local_user_adoption` 表；迁移脚本仅创建域二、域三与运维表。
- `agg_event` 禁止列：称呼、公司、精确金额、精确日期、承诺原文、交付原文、文案原文、截图、openid、pseudonym_id、城市、细分行业。
- `community_*` 禁止列：`case_fingerprint`、`pseudonym_id`、`openid`、任何个案实体。
- `Parse` 模块禁止写对象存储、禁止打印请求体与 OCR 结果；Nginx 与 Loki 日志对 `¥`、`月...日`、`老师|总|公司` 等模式强制脱敏。

### 4.3 受控投影链路（local → agg）

端侧 `ProjectionGate` 自检 + 服务端 `Projection` 二次校验，双闸门均需通过：

1. `emitted_at IS NOT NULL`（只生成未发不计）；
2. `result_code IN ('paid','unpaid_escalated')`（沉默 / `still_open` 视为未闭环，不投影）；
3. `opted_in = 1`；
4. `UNIQUE(case_fingerprint, outcome_code)`：同笔多轮催款只保留最终结果；
5. 所有字段必须在白名单内且属于允许枚举，禁止任何额外 key（服务端拒绝未知字段，返回 `422`）；
6. 服务端从 JWT 取匿名 UID，读当月 KMS 盐，在内存中计算 `pseudonym_id = HMAC(月度盐, uid)` 与 `case_fingerprint = HMAC(月度盐, pseudonym_id|first_due_month|amount_bucket)`，**只落 `case_fingerprint`，不落 `pseudonym_id` 与 `uid`**；
7. `days_to_pay` 封顶 90，未到账记 `right_censored` 且 `days_to_pay=NULL`；`overdue_bucket` `>90` 记 `90+`；
8. 投影接口限流 + 幂等键，防止重放与指纹碰撞探测。

### 4.4 匿名聚合与基准发布闸门（agg → community）

由 `worker` 按固定批次执行，不做实时查询：

| 闸门 | 实现 |
| --- | --- |
| 样本量 | 单指标 `n>=20`；两维交叉 `n>=30`；最多二维；禁止 `custom` 筛选与下钻 |
| 滞后 | `released_at >= contribution_month + 30 天`；滞后满 30 天后由 KMS 销毁对应月度盐 |
| 指标 | `median_days` / `p25_days` / `p75_days`、`km_7d` / `km_14d` / `km_30d`（Kaplan-Meier，未到账右删失）、`followup_rate`、`relation_keep_rate`（损伤 ≤ 2/5 占比） |
| 取整与封顶 | 天数取整到 1 天，百分比取整到 5%，`>90` 记 `90+` |
| 互补抑制 | 同维度互斥桶不得同时发布可相减还原的细分值，触发时 `suppress_flag=1` |
| 呈现 | 每数带 `n`、「匿名聚合」标识、以「笔」为单位、附样本偏差声明 |
| 回滚 | 快照按 `release_batch` 不可变存储，客户端按规则包/快照版本号缓存，异常批次可一键下线 |

### 4.5 社区红线机检与人工复核

- 机检执行 `field-mapping.json` 的 R1–R6（`客户称呼/公司名`、`精确金额`、`精确日期`、`聊天/发票截图或原文`、`可反推具体项目`、`负向公示`），与端侧 `@tuoda/core` 共用同一规则包版本；不通过直接拒收并给出改写建议。
- 机检通过仅进入 `review_status='pending'` 队列，**人工复核通过（`approved`）后才进入社区**；复核责任人与 SLA 需在上线前定死（建议 24h 内，双人复核）。
- 社区永不展示欠款人名单、聊天/发票截图、可反推的风险客户预警；投稿不含图片上传接口。
- 采用计数只加 1，不记录是谁采用、不展示贡献者。

### 4.6 REST API 契约

统一前缀 `/v1`， HTTPS + `Authorization: Bearer <short-lived JWT>`；错误体 `{code, message, details?}`；版本通过路径与 `ruleset_version` 双轨控制。

| 方法 | 路径 | 请求（关键字段） | 响应 | 说明 |
| --- | --- | --- | --- | --- |
| POST | `/v1/auth/silent` | `{platform, credential}`（小程序 code / 匿名 UUID / AAID） | `{uid, access_token, expires_in, capabilities}` | 静默建立身份，无登录墙 |
| POST | `/v1/parse/image` | `multipart/form-data` 单张或多张截图 | `{source:'image_ocr', fields:[{key,label,value,confidence}], ruleset_version}` | 经 `OcrProvider`（默认自部署），一次性内存处理，TTL ≤ 60s，不落盘 |
| POST | `/v1/parse/text` | `{text}` | 同上（`source:'text_paste'`） | 纯文本，长度上限 4000 |
| GET | `/v1/ruleset` | `If-None-Match` | `ruleset.json` + `ETag` + `version` | 端侧缓存，可回滚 |
| GET | `/v1/baseline` | `blocker_code`, `overdue_bucket`（仅白名单二维） | `{release_batch, n, value_rounded, p25, p75, sample_note}` | 仅已发布批准快照；禁止自定义筛选/下钻 |
| GET | `/v1/community/items` | `tab=rules\|patterns\|benchmark\|honor` | 匿名条目 + 采用计数 | G2/G3 门禁由服务端按开关控制 |
| POST | `/v1/community/submissions` | `{type, body, scene_tag?}` | `{status:'pending'\|'rejected', hits:[]}` | 机检 R1–R6 + 人工复核 |
| POST | `/v1/community/adoptions` | `{item_type:'rule'\|'pattern', item_id}` | `{adopt_count}` | 只记计数，不关联身份展示 |
| POST | `/v1/projections` | `agg_event` 白名单 JSON + `Idempotency-Key` | `204` / `422 {code:'PROJECTION_REJECTED'}` | 唯一 local→agg 入口，拒绝未知字段 |
| GET/PATCH | `/v1/consent` | `{opted_in, cloud_sync}` | 当前同意状态 | 随时可撤回，撤回后停止投影 |
| POST | `/v1/payment-tickets` | `{amount, delivery, client_alias?}` | `{ticket_id, qr_payload, expires_at}` | 生成收款单供展示/保存，不发送 |
| POST | `/v1/auth/refresh` / DELETE | `DELETE /v1/account` | `204` | 删除权，抹除身份与同意记录 |
| GET | `/healthz`, `/readyz`, `/metrics` | — | 状态 / Prometheus 指标 | 探针与可观测性 |

**明确不存在的接口**：任何 `send`、`push_message_to_contact`、`sync_chat_history`、`upload_local_case` 端点。

### 4.7 身份、鉴权与密钥管理

- 静默身份：`openid` / 匿名 UUID / AAID 仅在 `Identity` 模块内映射到内部 `uid`，映射表 `identity_map` 与 `agg_event` 物理隔离、无外键；唯一键为 `(platform, app_id, external_subject)`，`app_id` 区分小程序 AppID 作用域，个人主体→企业主体或账号迁移时不会把旧 `openid` 误认成新 UID（`pb_resolve_uid` 三参函数，见 `deploy/db/003_subject_migration_readiness.sql`）。
- 同意版本与法律主体：`user_consent` 记录 `policy_version` 与 `subject_type`（`personal`/`enterprise`），由 `SUBJECT_TYPE`、`CONSENT_POLICY_VERSION` 配置驱动；主体变更时新版本下旧同意视为失效，须引导用户重新确认，尤其 `opted_in=1` 不得沿用个人主体下的授权继续投影。
- JWT：短期 access token（15 min）+ 刷新 token（30 d，存 Redis 可撤销），只含 `uid` 与 `platform`，不含 `openid`；注销即全量撤销。
- 月度盐：由 KMS/Vault 按 `YYYY-MM` 生成 32 字节随机盐，仅 `Projection` 与 `Worker` 在内存中按需拉取；`contribution_month + 30 天` 后自动销毁并写审计日志。
- 传输与存储：全链路 TLS 1.3（HSTS）；PostgreSQL 磁盘加密；Redis 仅缓存非敏感派生数据；所有密钥经 Docker secrets / 环境变量注入，不进镜像。

### 4.8 Web 管理后台（独立内部 SPA）

**定位与形态**：管理后台面向内部运营与合规复核，不进入微信小程序 / Android / iOS / 鸿蒙客户端，也不复用用户静默身份体系。实现为独立静态 SPA（与用户端共用纸感视觉变量和 R1–R6 机检规则包版本），由 `edge` 在独立内网域 `https://admin.tuoda.internal` 提供静态资源，仅将 `/admin/v1/*` 反代到 `api`；管理接口走独立鉴权中间件，与 `/v1/*` 用户接口隔离。新增 `admin_audit` 运维表，记录全部后台写操作（与 `moderation_audit` 并列，不含个案原文）。

**选择独立网页版而非塞进用户端的原因**：复核队列、批次闸门、开关灰度与审计报表均为表格批处理 + 审计留痕型操作，桌面 Web 效率显著高于手机；放进小程序会增加审核与隐私口径风险，且在四端重复建设；同时符合 2.3「客户端只依赖 HTTPS REST JSON、后端无 UI 模板与会话 Cookie」的分离边界。

#### 4.8.1 页面信息架构

| 页面 | 路径 | 核心功能 | 读写表 | 关键约束 |
| --- | --- | --- | --- | --- |
| 复核队列 | `/review` | `pending` 列表、R1–R6 机检明细、双人复核（不同 `reviewer_ref`）、24h SLA、通过/驳回与理由 | `community_rule`、`community_pattern`、`moderation_audit` | 仅 `approved` 进入社区；无图片上传、无投稿人标识、无个案原文 |
| 基线批次 | `/baseline` | 固定批次预览、7 项发布闸门自检、发布 / 下线回滚 | `agg_event`（仅聚合统计）、`baseline_snapshot` | 禁自定义筛选、下钻与个体排名；快照不可变，回滚=下线 |
| 开关与规则包 | `/config` | `community.enabled`、`projection.enabled`、`community.tab` 灰度切换；`ruleset_version` 回滚 | 配置存储、`event_outbox` | 只读下发带 ETag；每次变更写 `admin_audit` |
| 运营看板 | `/operations` | 北极星「打开→发出犹豫时长中位数」、摘要修改率、复核 SLA、opt-in 率、投影拒绝率；举报处置与内容下架 | 聚合指标、`community_*` 举报/状态、`admin_audit` | 仅匿名聚合指标，不做用户明细与个案排名；下架必须填 `reason` |
| 员工与权限 | `/staff` | 内部员工列表、角色与启停、RBAC 矩阵、双人审批提权 | IdP/OIDC 角色绑定、`admin_audit` | 只管内部员工，不做 C 端用户 CRUD；变更双人审批并写审计 |
| 系统运维 | `/system` | 容器健康（`/healthz` `/readyz` `/metrics`）、OCR Provider 状态与切换、Worker 批任务与 Redis 锁、`event_outbox` 积压重试、盐到期销毁告警、备份与日志脱敏检查 | 运行态指标、`event_outbox`、`monthly_salt_meta` | 只读运行指标；禁查看请求体、OCR 原文、用户 `uid` 与个案明细；运维动作写 `admin_audit` |
| 审计与盐轮换 | `/audit` | 月度盐到期销毁核对、`moderation_audit` / `admin_audit` 查询、合规报表 | `monthly_salt_meta`、`moderation_audit`、`admin_audit` | 仅 KMS 引用，禁返回盐值；禁联表 `identity_map × agg_event` |

原型对应关系：`prototypes/index.html` 第 8 屏「管理后台 · 独立 Web」以桌面窗口形态并列于手机框之外，包含上述七个页签与交互式双人复核、闸门拒绝、开关回滚、举报下架、员工启停与运维重试示意。

#### 4.8.2 数据边界与权限加固

- **允许读取白名单**：`agg_event` 仅限聚合统计结果（禁止按 `event_id` / `case_fingerprint` 明细查询与导出）、`community_*`、`baseline_snapshot`、`monthly_salt_meta`、`moderation_audit`、`admin_audit`；`user_consent` 仅允许聚合 opt-in 率。
- **绝对禁止**：`local_*` 四表（服务端本就不存在）、`identity_map.external_subject` 展示、`identity_map` 与 `agg_event` 任何联表或同时导出、`case_fingerprint` 明细、OCR 原文与截图。
- **数据库角色隔离**：为后台接口建独立数据库角色 `pb_admin_ro`，仅授予白名单表 SELECT 与审计表 INSERT/SELECT；对 `identity_map` 无 SELECT 权限，从数据库权限层杜绝联表反推，使 4.7 的月度盐断链不被后台绕过。
- **鉴权与审计**：管理员走企业 IdP/OIDC + MFA 的独立 SSO，与 `/v1/auth/*` 静默身份完全隔离；`edge` 侧叠加 IP 白名单（VPN / 内网可达）与 `/admin/v1/*` 独立限流。会话 15 min；发布、下线、开关切换、规则包回滚需二次确认并写 `admin_audit`（`reviewer_ref`、时间、动作、原因、幂等键）；双人复核强制两个不同 `reviewer_ref`，驳回必填 `reason`。

#### 4.8.3 角色权限矩阵（RBAC）与用户管理边界

后台「账号」仅指内部员工（复核员、运营、审计、超级管理员），由企业 IdP/OIDC 托管，不另建密码体系；仅维护 `reviewer_ref` 与角色绑定，遵循最小权限与职责分离，避免单一角色同时「改社区内容 + 发布基线 + 改权限 + 改动审计」。

| 角色 | 复核队列 | 基线批次 | 开关与规则包 | 运营看板与内容处置 | 员工与权限 | 系统运维与审计 |
| --- | --- | --- | --- | --- | --- | --- |
| 复核员 `reviewer` | 读 + 审（双人、不可自审） | 只读 | 无 | 只读指标 | 无 | 只读运行状态与本人复核记录 |
| 运营 `operator` | 只读 | 发布 / 下线（二次确认） | 切换 / 回滚 | 读指标、处置举报与内容下架 | 无 | 只读运行状态与审计；发件箱重试 |
| 审计员 `auditor` | 只读 | 只读 | 只读 | 只读 | 只读 | 全量只读，无任何写权限 |
| 超级管理员 `admin` | 无默认写权限 | 无默认写权限 | 仅应急授权 | 无默认写权限 | 仅双人审批的应急提权 / 停用 | 全量只读；禁止查用户明细 |

员工权限变更本身受职责分离约束：仅超级管理员可在双人审批下变更角色或启停账号，且所有变更写 `admin_audit`；系统运维动作（批任务触发、发件箱重试、盐销毁核对）同样留痕。任何角色都不得查询 C 端用户明细。

**不做 C 端用户管理**：用户端为静默登录、不设登录墙，服务端仅 `identity_map` 与 `user_consent`。后台不提供用户列表、按 uid 查个案、封禁或代改同意等用户明细能力；同意撤回与删除权由用户端 `PATCH /v1/consent`、`DELETE /v1/account` 自行触发，后台仅查看 opt-in 率、当期注销数等聚合合规指标。否则等于把身份与个案重新拉回运营视野，直接违背零录入与匿名聚合红线。

**隐私风险接触点与缓解**：
- `identity_map.external_subject`（openid / 匿名 UUID）是真实个人标识：`pb_admin_ro` 无 SELECT 权限，接口层禁用 `/admin/v1/identity/*` 与联表导出，保证 4.7 月度盐销毁后的断链不被后台绕过。
- 复核队列正文：虽经 R1–R6 机检，仍可能残留可反推描述（如具体项目名）；只展示匿名范式、无投稿人标识、无图片上传、双人复核并写 `moderation_audit`，按 24h SLA 处置。
- 审计日志：`admin_audit` / `moderation_audit` 只记内部 `reviewer_ref`、动作、原因与幂等键，不记用户 `uid`、个案原文或请求体；沿用 6.5 入口日志脱敏规则。

#### 4.8.4 管理接口契约（`/admin/v1/*`）

沿用 4.6 的 HTTPS + 错误体 `{code, message, details?}` 与 `Idempotency-Key` 约定，但使用独立 `admin_token` 与 scopes。

| 方法 | 路径 | 请求（关键字段） | 响应 | 说明 |
| --- | --- | --- | --- | --- |
| POST | `/admin/v1/auth/login` | `{sso_code, mfa_code}` | `{admin_token, expires_in, scopes}` | 仅内网 + IP 白名单；与用户身份体系隔离 |
| GET | `/admin/v1/moderation/queue` | `item_type=rules\|patterns`, `status=pending` | `{items:[{item_id, item_type, body, redline_check, reviewers, sla}], total}` | 仅机检 pass 的 pending；不含投稿人标识 |
| POST | `/admin/v1/moderation/decisions` | `{item_type, item_id, decision:'approved'\|'rejected', reason?, Idempotency-Key}` | `{review_status, reviewers, audit_id}` | 双人复核须两个不同 `reviewer_ref`；通过后写 `moderation_audit` 并置 `published_at` |
| GET | `/admin/v1/baseline/batches` | — | `{batches:[{release_batch, released_at, status, gate_report}]}` | 仅批次元数据与闸门报告 |
| GET | `/admin/v1/baseline/batches/{batch}` | — | `{dims, metrics:[{metric_code, n, value_rounded, p25, p75, suppress_flag}], gate_report}` | 仅聚合结果；禁止维度下钻与自定义筛选 |
| POST | `/admin/v1/baseline/batches/{batch}/publish` | `{Idempotency-Key}` | `201` / `422 {code:'BASELINE_GATE_FAILED', failed_gates:[]}` | 服务端重跑 4.4 全部闸门，失败拒发并写审计 |
| POST | `/admin/v1/baseline/batches/{batch}/offline` | `{reason, Idempotency-Key}` | `204` | 不可变快照回滚=下线，客户端按版本回退 |
| GET | `/admin/v1/flags` | — | `{community_enabled, projection_enabled, community_tab, ruleset_version}` | 仅开关与版本，无用户数据 |
| PATCH | `/admin/v1/flags` | `{key, value, reason, Idempotency-Key}` | `{key, value, audit_id}` | 灰度切换，写 `admin_audit` |
| POST | `/admin/v1/ruleset/rollback` | `{target_version, reason, Idempotency-Key}` | `{ruleset_version, ETag}` | 回滚声明式规则包，端侧按 ETag 更新 |
| GET | `/admin/v1/operations/metrics` | `range=30d`（仅固定窗口） | `{hesitation_median, summary_edit_rate, moderation_sla_rate, opt_in_rate, projection_reject_rate}` | 聚合运营指标；不做用户明细与个案排名 |
| GET | `/admin/v1/operations/reports` | `status=pending\|resolved` | `{reports:[{report_id, reason_code, status, sla}]}` | 仅举报元数据与脱敏摘要，不含举报人标识 |
| POST | `/admin/v1/operations/reports/{report_id}/resolve` | `{action:'dismiss'\|'unpublish', reason, Idempotency-Key}` | `{status, audit_id}` | 下架须填 `reason`，写 `admin_audit` |
| POST | `/admin/v1/community/items/{item_id}/unpublish` | `{reason, Idempotency-Key}` | `204` | 已发布社区条目紧急下架，客户端按版本更新 |
| GET | `/admin/v1/roles` | — | `{roles:[{role, permissions}]}` | 返回 4.8.3 RBAC 矩阵定义 |
| GET | `/admin/v1/staff` | `status=active\|disabled` | `{staff:[{reviewer_ref, role, mfa_enabled, last_seen_at, status}]}` | **仅内部员工**，不含任何 C 端用户字段 |
| POST | `/admin/v1/staff` | `{external_subject, role, approver_ref, Idempotency-Key}` | `{reviewer_ref, status:'pending_approval'}` | IdP 绑定 + MFA 强制；双人审批后生效 |
| PATCH | `/admin/v1/staff/{reviewer_ref}` | `{role?, status?, approver_ref, reason, Idempotency-Key}` | `{reviewer_ref, status, audit_id}` | 角色/启停变更双人审批，写 `admin_audit`；至少保留 1 名启用员工 |
| GET | `/admin/v1/system/health` | — | `{api:[{instance, readyz, p95_ms}], worker:[{leader, lock_ttl}], ocr:{provider, healthy, p95_ms}}` | 读取 `/healthz` `/readyz` `/metrics` 聚合态 |
| GET/PATCH | `/admin/v1/system/ocr` | `{provider:'self_hosted'\|'tencent_cloud'\|'wechat_ocr'\|'custom', reason?, Idempotency-Key}` | `{provider, healthy, audit_id}` | 仅切换已准入的 provider 白名单，不返回密钥；写 `admin_audit` |
| GET | `/admin/v1/system/outbox` | — | `{pending, failed, oldest_created_at}` | `event_outbox` 积压视图，仅主键引用 |
| POST | `/admin/v1/system/outbox/retry` | `{Idempotency-Key}` | `{requeued, audit_id}` | 幂等重投，写 `admin_audit` |
| GET | `/admin/v1/system/backups` | — | `{last_backup_at, retention_days, restore_drill_at}` | 加密备份与恢复演练状态，不含数据内容 |
| GET | `/admin/v1/audit` | `type=moderation\|admin\|salt`, `from`, `to` | `{records:[...]}` | 只查审计表；不含个案原文与身份标识 |
| GET | `/admin/v1/salts` | `contribution_month?` | `{rows:[{contribution_month, created_at, destroy_after, destroyed_at, kms_key_ref}]}` | 仅元数据，禁返回盐值；支持到期未销毁告警 |

**明确不提供的接口**：`/admin/v1/users`、`/admin/v1/cases`、`/admin/v1/events`（明细）、`/admin/v1/identity/*`、`/admin/v1/export/raw`；`/admin/v1/staff` 仅覆盖内部员工，不得混入 C 端用户字段。与 4.6 一致，全系统不存在 `send` / `auto_send` 端点。

#### 4.8.5 部署与分期

`edge` 增加 `/admin` 静态目录与 `/admin/v1/*` 反代，`admin` 不需要独立容器；生产将 `admin.tuoda.internal` 绑定内网 DNS / VPN，Nginx 对 `/admin/v1/*` 加 IP 白名单与独立限流，日志脱敏规则沿用 6.5。分期：G1 仅保留原型示意、不部署后台；G2 上线复核队列、开关与规则包、运营看板、员工与权限、系统运维基础监控与审计；G3 补基线批次发布与盐轮换告警、举报处置闭环，详见 9.1。

### 4.9 服务端 OCR：`OcrProvider` SPI 与自部署优先

**选型决策**：服务端回退 OCR（小程序、或端侧低置信度时）**默认自部署开源引擎**（如 PaddleOCR 版 `ocr` 容器，置于 `internal` 网络、不映射宿主端口），零按次调用费、图片不出自有基础设施；Android / iOS / 鸿蒙仍优先使用系统端侧 OCR（免费且图片不离设备）。第三方 OCR 不作为默认依赖，仅通过配置化适配器按需启用。

**统一抽象（服务端 `OcrProvider` SPI）**：

```ts
interface OcrProvider {
  readonly id: 'self_hosted' | 'tencent_cloud' | 'wechat_ocr' | 'custom';
  recognize(input: { imageBytes: Uint8Array; mimeType: string }): Promise<{
    fields: Array<{ key: string; label: string; value: string; confidence: number }>;
    provider: string;
    ruleset_version: string;
  }>;
}
```

- 所有适配器统一输出 6 字段 + 置信度 + `ruleset_version`，与 `/v1/parse/image` 契约一致；`Parse` 模块只依赖接口，不感知具体厂商。
- **共享约束（任何适配器都不可豁免）**：图片与 OCR 原文仅内存处理、TTL ≤ 60s；禁止落盘、禁止写对象存储、禁止打印请求体与 OCR 结果；沿用 6.5 日志脱敏；输出需经字段归一化与 `<85%` 低把握标记。
- **配置驱动**：`OCR_PROVIDER=self_hosted`（默认）、`OCR_SELF_HOSTED_URL` 指向内网自部署服务；可选 `tencent_cloud` / `wechat_ocr` / `custom` 适配器，凭据经 Docker secrets / Vault 注入，不进镜像与 `.env` 实值。切换 provider 只改配置不改 `Parse` 业务代码，后台 `系统运维` 页可查看状态与切换白名单内的 provider（写 `admin_audit`）。

**第三方适配器准入红线**（须逐项满足才可加入白名单）：
1. 服务合同或私有化部署明确保证不留存图片、不用于模型训练；
2. 传输 TLS 1.3，区域与合规口径符合业务要求；
3. 计费与免费额度可预警，超限时自动降级回 `self_hosted` 或提示用户改用粘贴文字入口，不得静默产生高额账单；
4. 通过相同的 6 字段 golden image 契约测试与隐私回归测试（断言无落盘、无明文日志）。

**可观测性与演进**：只记录 provider id、耗时、成功率、拒绝率与置信度分布，不记录图片与识别文本；自部署引擎的 GPU/CPU 资源按 `api` 解析量独立扩缩，Stage 3 计算分离时可平滑迁移为独立 `parse-worker`（见 7.4）。

**四端统一调用链路与编排落地**：自部署 OCR 已作为 `ocr` 服务落入 `deploy/docker-compose.yml`（镜像由 `deploy/Dockerfile.ocr` 构建，服务入口 `deploy/ocr/server.py`），置于 `internal` 网络、**不映射任何宿主端口**，仅由 `api` 通过 `OCR_SELF_HOSTED_URL=http://ocr:8080` 内网调用；模型缓存挂 `ocr_models` 卷（离线环境需预置模型）。四端统一走 `POST /v1/parse/image`：

```mermaid
flowchart LR
  MP["微信小程序<br/>wx.chooseMedia → wx.uploadFile<br/>公网合法域名 + HTTPS"]
  APP["Android / iOS / 鸿蒙<br/>端侧 OCR 优先，低把握时回退"]
  NG["edge · Nginx<br/>TLS / 5r/s 限流 / 6MB 上限"]
  API["api · Parse 模块<br/>OcrProvider → 6 字段归一化"]
  OCR["ocr · 自部署 PaddleOCR<br/>internal 网络，内存处理 TTL≤60s"]

  MP --> NG
  APP --> NG
  NG --> API --> OCR
```

- **小程序没有合法域名直连内网的能力**：必须在小程序后台将 `https://<api 公网域名>` 配为 `uploadFile` 合法域名（已备案、443、有效 TLS 证书），请求经 `edge` 反代到 `api` 再转 `ocr`；`OCR_SELF_HOSTED_URL` 仅供服务端内部使用，绝不下发到客户端。
- **隐私口径**：小程序截图确实上传至自有服务器做一次性内存解析（TTL ≤ 60s、不落盘、不写对象存储、不打印识别文本），需在小程序隐私提示中明示；App/鸿蒙端侧路径图片不离设备。
- **架构与资源注意**：CPU 版参考镜像推荐 `linux/amd64`，GPU/ARM 部署需替换 `Dockerfile.ocr` 基础镜像；`ocr` 按 `api` 解析量独立扩缩，Stage 3 可用 `--profile local-ocr` 关闭本机引擎并改 `OCR_SELF_HOSTED_URL` 指向计算机。

---

## 5. 状态机与业务规则

### 5.1 五段轨道与三处断链

```mermaid
stateDiagram-v2
  [*] --> 待判断: 采集/老客户档案
  待判断 --> 已生成: 核对摘要并选档
  已生成 --> 已发出: 用户复制并手动确认
  已生成 --> 已生成: 断链① 生成未发<br/>降一档重看 / 换时机
  已发出 --> 已承诺: 对方给出具体日期
  已发出 --> 已发出: 断链② 发了没承诺日<br/>补一句确认日期
  已承诺 --> 闭环: 已到账 paid
  已承诺 --> 闭环: 承诺又拖 → 升档重发<br/>断链③ unpaid_escalated
  闭环 --> [*]
```

- **沉默视为未闭环**：对方未回复或只回「尽快」而无具体日期，均留在未闭环的断链补救中；只有 `paid` 或 `unpaid_escalated` 能关闭一轮。
- 断链判定由端侧 `StateMachine` 基于 `local_decision_log` 的 `emitted_at`、`promised_date_exact`、`result_code` 推导，不依赖服务端推送。

### 5.2 决策引擎（可解释、非黑箱）

输入：`blocker_code`、`overdue_bucket`、`amount_bucket`、`client_type_coarse`、`local_client.relation_capital_tier`、`baseline_snapshot`。

输出：
- `recommend_timing`：`wait3` / `now`，附自然语言理由（如「对方 5 天前明确说『这周走流程』，尚在自述窗口内」）；
- `timing_compare`：现在发 vs 再等 3 天的 7 日到账区间与关系成本，来源于同档位匿名聚合快照并标注 `n` 与「匿名聚合」；
- `tone_cap`：`0..2`，由本机 `relation_capital_tier` 推导，社区永不越权；超出上限时展示显式风险提示，**但不禁止用户选择**；
- L1 冷启动：无个人样本时区间取群体先验，个人回款结果只做缓慢收缩，不做在线过拟合重拟合。

### 5.3 文案与接话预案

- 模板按 `blocker_code` × `tone_level` 匹配，2–4 行微信口语，占位符 `{client}`、`{amount}` 仅在本机内存渲染；
- 接话预案按「最近忙 / 再等等 / 流程还没好 / 下周吧 / 你这催得急 / 再拖两周 / 不回复」等触发情境预置；
- 社区收藏的句式与预案经用户显式采用后合并进决策卡（标记 `source_tag:'community'`），**永不自动替换用户即将发出的文案**。

---

## 6. Docker 部署架构

### 6.1 容器拓扑与网络

```mermaid
flowchart TB
  INET["Internet / 4 端客户端"]
  subgraph HOST["Docker Host（linux/amd64 或 arm64）"]
    subgraph NET_EDGE["network: edge（bridge）"]
      NG["edge · nginx:1.27-alpine<br/>端口 80/443 · TLS · 限流 · 日志脱敏"]
    end
    subgraph NET_INTERNAL["network: internal（不对外发布端口）"]
      API["api · 模块化单体<br/>1..N 副本 · 健康检查"]
      WK["worker · 批任务<br/>1 副本"]
      OCR["ocr · 自部署 OCR（PaddleOCR 等）<br/>OcrProvider 默认实现"]
      PG[("postgres:16-alpine<br/>agg_* / community_* / 运维表")]
      RD[("redis:7-alpine<br/>限流/幂等/缓存")]
      OTel["otel-collector + prometheus + grafana + loki"]
    end
  end
  INET -->|"443"| NG
  NG --> API
  API -->|"OcrProvider（默认自部署）"| OCR
  API & WK --> PG & RD
  API & WK --> OTel
```

- 仅 `edge` 映射宿主端口；`api`、`worker`、`ocr`、`postgres`、`redis` 全部位于 `internal` 网络，无宿主端口暴露；`ocr` 仅在服务端解析回退时被 `api` 调用，不直接对外。
- 自建镜像以非 root 用户运行且基于多阶段构建，生产镜像只包含运行时产物；第三方镜像使用其官方非特权用户并限制 capabilities。
- 健康检查：`/readyz`（检查 DB/Redis 连通性）作为 `api` 的 `healthcheck`，`worker` 通过进程心跳指标监控。

### 6.2 服务与镜像清单

| 容器 | 镜像 | 副本 | 资源建议 | 说明 |
| --- | --- | --- | --- | --- |
| `edge` | `nginx:1.27-alpine` + `deploy/nginx.conf`（生产叠加 `nginx.prod.conf`） | 1（前置 LB 可扩） | 0.25 CPU / 128 MB | TLS 终止、限流、安全头、日志脱敏；托管独立 Web 管理后台静态 SPA 与 `/admin/v1/*` 内网反代（见 4.8） |
| `api` | `deploy/Dockerfile` target `api` | 2（可水平扩） | 0.5 CPU / 512 MB | 无状态；解析图片仅在内存中；通过 `OcrProvider` 访问 OCR |
| `worker` | `deploy/Dockerfile` target `worker` | 1（Redis 分布式锁选主，可扩多副本） | 0.5 CPU / 512 MB | 批次发布、盐轮换、清理 |
| `ocr` | `deploy/Dockerfile.ocr` + `deploy/ocr/server.py` | 1（可独立扩缩，仅内网） | 2 CPU / 2 GB | 自部署一次性 PaddleOCR；无宿主端口，模型缓存挂 `ocr_models` |
| `ocr` | 自部署开源 OCR 引擎镜像（如 PaddleOCR 服务，具体镜像与版本在实现阶段锁定） | 1（可按解析量扩） | 1–2 CPU / 1–2 GB（CPU 推理；GPU 可选） | `OcrProvider` 默认实现；仅 `internal` 网络可达，不落盘、不记日志；第三方 provider 通过配置切换后可不启用本容器（见 4.9） |
| `postgres` | `postgres:16-alpine` | 1 | 1 CPU / 1 GB | 数据卷持久化；每日加密备份 |
| `redis` | `redis:7-alpine` | 1 | 0.25 CPU / 256 MB | 无持久化要求 |
| `otel-collector` / `prometheus` / `grafana` / `loki` | 官方镜像 | 各 1 | 按需 | 可观测性（生产可接外部 SaaS） |

参考配置位于 `deploy/`：
- `deploy/docker-compose.yml`：基础编排（开发/单机部署）
- `deploy/docker-compose.split.yml`：数据/应用分离覆盖（禁用本机数据库，连接外部主机）
- `deploy/docker-compose.prod.yml`：生产覆盖（资源限制、日志轮转、TLS 挂载、副本）
- `deploy/.env.example`：环境变量模板（密钥全部占位，禁止提交真实值）
- `deploy/Dockerfile`：`api` / `worker` 多阶段构建
- `deploy/Dockerfile.ocr` + `deploy/ocr/server.py` + `deploy/ocr/requirements.txt`：自部署一次性 OCR 服务
- `deploy/nginx.conf` / `deploy/nginx.prod.conf`：限流、安全头、日志脱敏与生产 TLS
- `deploy/db/001_server_schema.sql`：**仅域二、域三与运维表**，与 `docs/spec/schema.sql` 保持字段一致
- `deploy/observability/*.yml`：OTel Collector、Prometheus、Loki 配置

### 6.3 编排与启动

```bash
cd deploy
cp .env.example .env            # 填入 POSTGRES_PASSWORD / JWT_SECRET / KMS 地址等
docker compose config --quiet   # 校验编排
docker compose up -d --build
docker compose ps               # 确认全部 healthy
```

生产叠加（含可观测性）：`docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile observability up -d`，证书由运维挂载到 `deploy/certs/fullchain.pem` 与 `privkey.pem`（不入库）。升级流程：`pull → migrate（一次性 migrate 容器）→ rolling up -d → /readyz 校验 → 失败回滚镜像 tag`。

未来分离部署时叠加 `docker-compose.split.yml` 并设置 `DATABASE_HOST` / `REDIS_HOST`，业务镜像与代码不变，详见第 7 章。

### 6.4 数据迁移、备份与密钥轮换

- 迁移：版本化 SQL 迁移脚本由 `migrate` 一次性容器在 `api` 启动前执行；`deploy/db/001_server_schema.sql` 仅用于本地首次初始化，生产由迁移工具管理且**只创建域二/域三/运维表**。
- 备份：每日 `pg_dump` 加密后上传对象存储，保留 30 天；季度演练恢复；Redis 无需备份。
- 月度盐轮换：每月 1 日 `worker` 向 KMS 申请新盐；`contribution_month + 30 天` 后销毁旧盐并写不可篡改审计；盐泄露应急预案为立即销毁当月盐并作废当月批次。

### 6.5 可观测性与安全加固

| 项 | 做法 |
| --- | --- |
| 指标 | 解析 P95、OCR Provider 分布/成功率/耗时、投影拒绝率、`n` 不足抑制数、社区复核 SLA、API 5xx、容器资源 |
| 日志 | 结构化 JSON + Loki；入口中间件统一脱敏（`¥\d+`、`\d{1,2}月\d{1,2}日`、`老师|总|工作室|公司|科技`）；**禁止记录请求体与 OCR 结果** |
| 链路追踪 | OpenTelemetry `trace_id` 贯穿 edge/api/worker；`trace_id` 不关联 `uid` 与个案 |
| 安全头 | HSTS、CSP、`X-Content-Type-Options: nosniff`、关闭 server_tokens |
| 限流 | edge 按 IP + API 按 `uid` 双维度限流；`/parse/*` 与 `/projections` 更严格 |
| 镜像安全 | 非 root、只读根文件系统（对可写目录显式挂载卷）、镜像漏洞扫描、依赖锁文件 |

### 6.6 CI/CD

```
提交 → 静态检查 / lint / 单元测试
     → @tuoda/core 跨端 golden vector 契约测试（小程序 / ArkTS / Kotlin / Swift）
     → 隐私回归测试（禁止 local_* 字段出现在任意出站请求 / 日志 / 数据库）
     → 红线机检 R1–R6 正反例测试 + 基线闸门测试
     → 构建多架构镜像 linux/amd64,arm64 → 漏洞扫描
     → docker compose config 校验 → 灰度部署 → /readyz + 冒烟测试
```

---

## 7. 单机到分离部署的兼容性设计

### 7.1 设计原则

当前为单机 Docker Compose（1 台服务器运行 `edge` / `api` / `worker` / `postgres` / `redis`）。但**技术选型从现在起按「分布式可拆」设计**，按「数据层分离 → 应用多机 → 计算分离 → 编排化」逐步演进，目标是：**Stage 0 → 1 → 2 只改编排与环境变量，业务代码、镜像与 API 契约零改动**。

### 7.2 分离维度与目标拓扑

可沿三条独立轴拆分，互不绑定：

1. **数据层分离**：PostgreSQL、Redis 迁至独立数据机或云托管（RDS / 云 Redis）；
2. **应用层多机**：多台应用机各跑 `edge + api`，前置负载均衡分发，无状态横扩；
3. **计算层分离**：OCR 解析与基线/盐轮换 Worker 迁至独立计算机，经 Redis Streams 与 Outbox 协作。

```mermaid
flowchart TB
  NET["云负载均衡 / WAF / TLS 终止"]
  subgraph APP1["应用机 A：edge + api（无状态）"]
    E1["nginx"] --> A1["api · N 副本"]
  end
  subgraph APP2["应用机 B：edge + api（无状态）"]
    E2["nginx"] --> A2["api · N 副本"]
  end
  subgraph DATA["数据机 / 云托管（仅内网可达）"]
    PG[("PostgreSQL 16<br/>主从 + 按月分区")]
    RD[("Redis 7<br/>锁 / 限流 / 队列")]
  end
  subgraph COMPUTE["计算机（可选拆分）"]
    WK["worker · 基线聚合 / 盐轮换"]
    PS["parse-worker · OCR（可选）"]
  end
  EXT["Vault / KMS + 可观测性栈"]

  NET --> E1 & E2
  A1 & A2 -->|"TLS + 连接池"| PG & RD
  WK & PS --> PG & RD
  A1 & A2 & WK --> EXT
```

### 7.3 单机阶段必须遵守的技术约束（防拆机埋雷）

| # | 约束 | 若不遵守的拆机代价 | 现在的技术落地 | 验证方式 |
| --- | --- | --- | --- | --- |
| 1 | **应用服务无状态** | 多副本无法互换，请求落到不同机器即出错 | `api` 不写本地磁盘（截图解析仅内存流、TTL ≤ 60s，禁 `/tmp` 落盘）；JWT 无状态，不依赖进程内 Session | 静态扫描禁止 `fs.writeFile`；两副本轮换请求对比 |
| 2 | **连接配置全外部化** | 换机需改代码重新发版 | `DATABASE_HOST/PORT`、`REDIS_HOST/PORT`、`KMS_URL`、`OTEL_EXPORTER_OTLP_ENDPOINT` 全由环境变量注入；禁止硬编码 `localhost`、容器 IP | `docker compose config` 覆盖外部主机后 URL 正确 |
| 3 | **跨进程只走网络契约** | 共享 volume 或本地文件队列跨机失效 | `api ↔ worker` 只通过 PostgreSQL / Redis 协作，禁止共享目录交换数据、本机 Unix socket | 扫描 compose 无跨服务共享卷 |
| 4 | **分布式锁与选主** | 多机定时任务重复执行，破坏基线批次与盐销毁 | Worker 用 Redis `SET NX PX` + 续约 + `WORKER_LOCK_TTL` 选主；单机阶段也走同一套锁，不用进程内锁 | 起 2 个 worker 副本，断言批任务仅执行一次 |
| 5 | **幂等与异步边界** | 拆服务后出现重复投影、跨服务一致性难题 | `POST /v1/projections` 支持 `Idempotency-Key`；`event_outbox` 表承载跨模块/跨服务通知（仅存主键引用，不存个案明文），后续拆服务无需分布式事务 | 重放同一投影请求返回 `204` 且 `agg_event` 不重复 |
| 6 | **UUID/ULID 主键 + 按月分区** | 自增 ID 在多库合并时冲突，历史数据难归档 | 全部业务主键为 TEXT UUID/ULID；`agg_event` 按 `contribution_month` 声明式分区，与月度盐销毁周期对齐 | 迁移脚本检查无 `SERIAL`/`AUTOINCREMENT` |
| 7 | **数据库角色与 RLS** | 拆机后业务代码绕过三域边界 | `app_api` / `app_worker` 最小权限角色 + 行级安全策略，服务端角色无权访问 `local_*`（本就不建表） | 用 `app_api` 角色尝试写社区表被拒 |
| 8 | **Liveness / Readiness 分离** | 数据机抖动时 LB 仍打流量到故障实例 | `/healthz` 仅进程存活；`/readyz` 检查 DB / Redis / KMS 依赖，失败即从 LB 摘除 | 停 Redis 后 `/readyz` 返回 503 |
| 9 | **日志 stdout 化 + 脱敏** | 多机日志散落本地，无法审计与告警 | 应用日志输出 stdout 由日志驱动/采集端统一收集；Nginx 不记录查询参数与请求体，应用中间件脱敏 | 日志扫描无敏感字段 |
| 10 | **只读资产版本化** | 多副本内存热更新不一致 | `ruleset.json` 与 `baseline_snapshot` 按版本 + ETag 下发，端侧与多副本只按版本收敛，无「本机内存热更新」 | 两副本命中不同版本时返回一致内容 |

### 7.4 分阶段迁移路径与改造量

| 阶段 | 部署形态 | 编排 / 配置变更 | 业务代码变更 | 重点验证 |
| --- | --- | --- | --- | --- |
| Stage 0（现在） | 单机 Compose：`edge+api+worker+postgres+redis` | 使用 `docker-compose.yml` | 无 | 三域隔离、健康检查 |
| Stage 1 数据分离 | 应用机只剩 `edge+api+worker`；PG/Redis 在独立机器或云托管 | 叠加 `docker-compose.split.yml`，`.env` 设置 `DATABASE_HOST` / `REDIS_HOST`（及 TLS / 密码） | **0 改动** | 连接池、跨机延迟、`/readyz` |
| Stage 2 应用多机 | 2..N 台应用机复用同一 split 编排，前置云 LB / Keepalived | 各机同一份 compose + 各自 `.env`（`JWT_SECRET` 等共享密钥经 secrets 注入） | **0 改动** | 无状态轮换、投影幂等、Redis 锁选主 |
| Stage 3 计算分离 | OCR 解析与基线/盐轮换独立计算机 | 用 `--profile local-ocr` 关闭应用机 `ocr` 容器，改 `OCR_SELF_HOSTED_URL` 指向计算机；新增 `parse-worker` 经 Redis Streams 与 `event_outbox` 协作 | 增量为队列适配层，API 契约不变 | 队列积压、失败重试、批次幂等 |
| Stage 4 编排化 | Docker Swarm（与 Compose 语法高度兼容）→ K8s HPA | 编排文件迁移，引入 overlay 网络、secrets、自动扩缩 | **0 改动**（前提满足 7.3） | 滚动升级、故障自愈、多可用区 |

`deploy/docker-compose.split.yml` 已提供 Stage 1/2 的覆盖示例：禁用本地 `postgres` / `redis` 与本机依赖，应用机仅通过 `DATABASE_HOST` / `REDIS_HOST` 连接外部数据层，复用同一份 `api` / `worker` 镜像。

### 7.5 分离后的网络、密钥与证书边界

- 数据机置于独立 VPC/内网，**无公网 IP**，安全组仅放行应用机到 5432 / 6379；机间强制 TLS（PG `sslmode=require`、Redis TLS、OTLP TLS）。
- `JWT_SECRET`、`POSTGRES_PASSWORD`、KMS 凭据通过 Docker secrets / Vault 注入，不跨机明文复制 `.env`；月度盐仍只在 `Projection` / `Worker` 内存中短暂出现。
- 入口 LB 统一终止公网 TLS 与 WAF/限流；应用机 Nginx 保留本地限流作为兜底；证书只挂载在入口机，不进入业务镜像。
- 可观测性统一走 `OTEL_EXPORTER_OTLP_ENDPOINT`，日志与指标汇集到独立机器，避免跨机 grep。

### 7.6 切换命令

```bash
# Stage 0：单机
docker compose --env-file .env up -d

# Stage 1/2：数据分离 / 应用多机（.env 中改 DATABASE_HOST、REDIS_HOST 为数据机地址）
docker compose --env-file .env -f docker-compose.yml -f docker-compose.split.yml up -d

# 生产叠加 TLS 与可观测性
docker compose --env-file .env -f docker-compose.yml -f docker-compose.split.yml \
  -f docker-compose.prod.yml --profile observability up -d
```

---

## 8. 非功能性设计

### 8.1 性能与容量

| 指标 | 目标 |
| --- | --- |
| 端侧决策卡生成 | < 100 ms（纯本地计算，离线可用） |
| 端侧 OCR（Android/iOS/鸿蒙） | P95 < 1.5 s |
| 服务端一次性解析 | P95 < 2 s，图片上限 5 MB、TTL ≤ 60 s |
| API 常规请求 | P95 < 200 ms |
| 基线批处理 | 分钟级，随 `agg_event` 量线性扩展；固定批次不阻塞在线请求 |
| 单机起步容量 | 数千日活、日均投影 < 10 万条；超出后优先水平扩 `api` 与只读副本 |

### 8.2 隐私与合规测试（自动化红线）

1. **字段级拦截**：测试断言 `agg_event` 与 `community_*` 表结构不含任何 `forbidden_fields`；出站请求体 schema 校验拒绝未知字段。
2. **端到端抓包**：模拟 7 个页面的完整流程，检查所有出站 HTTP 请求均不含客户称呼、精确金额、精确日期、交付原文、承诺原文、文案原文、截图。
3. **日志扫描**：Loki 告警规则命中敏感模式即阻断发布。
4. **机检一致性**：4 端 + 服务端使用同一 `ruleset.json` 版本，对 R1–R6 正反例输出一致。
5. **不代发验证**：静态扫描确认无 `send_message` / `auto_send` 标识符，剪贴板为唯一文案出口。

### 8.3 跨端一致性保障

- 声明式规则包单一来源 + 版本号；
- Golden vector：固定 20 组典型 case（含三档、低把握、断链、超上限、红线命中等），4 端内核输出与基准文件逐字段比对；
- 页面契约：7 个页面的输入事件、状态、导航与文案占位符在四端一致，UI 与动效按平台规范实现；
- 规则包与基线快照按版本灰度，可秒级回滚。

---

## 9. 演进路线与开放问题

### 9.1 分阶段落地

| 阶段 | 范围 | 架构开关 |
| --- | --- | --- |
| G1（MVP） | 微信小程序 + 端侧 `local_*` 加密库 + 一次性解析（默认自部署 OCR，见 4.9）+ 决策卡 + 剪贴板送达 + 状态回流；社区锁定；L1 群体先验；管理后台仅保留原型示意，不部署 | `community.enabled=false`、`projection.enabled=false`、`OCR_PROVIDER=self_hosted` |
| G2 | Android / iOS / 鸿蒙端陆续上线；opt-in 投影 + 月度盐 + 基线批任务；规则公示与措辞经验（机检 + 人工复核）；E2EE 跨设备同步与订阅可选；Web 管理后台上线复核队列、开关与规则包、运营看板、员工与权限、系统运维基础监控与审计 | `community.tab=rules,patterns`、`projection.enabled=true`、`admin.enabled=true` |
| G3 | 匿名基准与正向履约荣誉开放（满足 n/滞后/取整/抑制）；社区反哺决策卡；后台补基线批次发布、盐轮换告警与举报处置闭环；规模化运维 | `community.tab=benchmark,honor`、`admin.baseline_publish=true` |

### 9.2 主要风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 4 端 UI 与内核逻辑漂移 | 声明式规则包 + golden vector 契约测试 + 页面契约 |
| 小程序无真后台浮窗、剪贴板图片不可读 | 明示降级路径；App/鸿蒙用卡片与快捷方式补足 |
| 投影侧信道反推（`n` 小、细分维度） | 固定批次、`n>=20/30`、滞后 30 天、取整、互补抑制、禁止下钻 |
| 端侧 OCR 识别错误导致社交事故 | 6 字段摘要闸门 + `<85%` 低把握提示 + 用户改过即确认 + 修改率回流修识别 |
| 社区演变为「挂人墙」 | 无图片上传、R1–R6 机检、人工双人复核、只收匿名范式 |
| 密钥丢失导致 E2EE 数据不可恢复 | 用户显式授权与风险告知；恢复密钥机制；默认不开跨设备同步与订阅 |

### 9.3 对 `docs/spec/field-mapping.json` 中 `open_items` 的回应

| 开放问题 | 本架构口径 |
| --- | --- |
| 本机缓存与跨设备同步与订阅的边界、留存期限与删除权 | MVP 仅本机；G2 的跨设备同步与订阅为 E2EE 密文 blob，服务端不可读；留存 90/180/365 天可选；一键 `purgeAll()` 与账号注销抹除，见 3.5 / 3.6 |
| 月度轮换盐生成、托管与 30 天后销毁 | KMS/Vault 按月生成 32B 盐，`Projection`/`Worker` 内存按需读取，`contribution_month + 30 天` 自动销毁并审计，见 4.7 / 6.4 |
| 社区机检通过后的复核责任人与 SLA | `Admin` 复核队列，双人复核、24h SLA；上线前指定运营责任人，见 4.5 |
| 社区句式效果是否满足 `n>=20` 才展示 | `sample_n` 仅在滞后 30 天批次更新；展示效果区间必须满足 `n>=20`（两维 `n>=30`）闸门，否则不展示，见 4.4 |

---

## 10. 技术栈选型与容量规划（1W+ DAU）

本章固化前面各章的技术选型与容量判断，作为实施时的统一技术基线；与第 4 章（模块与 OCR/后台边界）、第 6 章（Docker 部署）、第 7 章（单机→分离兼容）、第 8 章（性能目标）保持一致。

### 10.1 容量基线与瓶颈判断

按「日访问 1W+」估算（每用户每日约 3 次打开、每次约 5 个 API 调用，闭环投影低频、仅 `paid`/`unpaid_escalated` 且 `opted_in=1` 时产生）：

| 指标 | 1W DAU | 10W DAU（中期） | 说明 |
| --- | --- | --- | --- |
| 请求量 | ~15 万/日，均值 ~2 QPS，晚高峰 ~10 QPS | ~150 万/日，峰值 ~70–100 QPS | 解析接口峰值约占总量的 10–20% |
| `agg_event` 增量 | ~3k 条/日，~110 万条/年 | ~3 万条/日，~1100 万条/年 | 按月分区后单分区可控 |
| 存储 | 主机 2C4G~4C8G 足够 | 需独立数据机 + 只读副本 | 社区/快照数据量极小，无大数据存储需求 |

**结论**：真正的瓶颈不是吞吐，而是 ① 隐私边界与三域零越界的可验证性，② OCR/解析延迟与成本，③ 四端规则一致性与迭代效率，④ 基线批计算的正确性与可审计性。因此选型优先「类型安全、可验证、可回滚、低运维」，而非提前堆分布式组件。

### 10.2 分层技术选型表

| 层 | 技术选型 | 对未来支持的帮助 | 升级触发条件 |
| --- | --- | --- | --- |
| 四端 UI | 微信小程序原生（沿用原型）、Android Kotlin + Compose、iOS Swift + SwiftUI、HarmonyOS NEXT ArkTS + ArkUI | 原生能力（剪贴板图片、HUKS、元服务卡片）合规可控；鸿蒙不依赖第三方跨端框架适配 | 需新增支付宝/抖音小程序或 PC Web 时再引入 Taro 4 复用业务层 |
| 共享领域内核 | ArkTS 兼容 TS 严格子集 + 声明式 `ruleset.json`；红线机检、投影白名单、HMAC 与加密模块可渐进迁至 Rust 单核（UniFFI / JNI / NAPI / WASM / N-API） | 一份规则覆盖四端与服务端，golden vector 进 CI，杜绝多端漂移 | 内核规则复杂度上升或需密码学审计时按模块渐进替换 |
| 本地加密库 | SQLCipher + Keystore/Keychain/HUKS；小程序 AES-GCM 加密 Storage | `local_*` 永不上传；跨设备同步引入版本向量/CRDT 增量合并 | 开启 E2EE 跨设备同步时（见 3.6） |
| OCR / 解析 | 端侧优先 ML Kit / Vision / Vision Kit；服务端默认自部署 PaddleOCR，经 `OcrProvider` SPI 接入（见 4.9） | 图片不出自有基础设施、零按次费；切换 provider 只改配置不改业务代码 | 端侧识别率低或高并发解析成为瓶颈时独立 `parse-worker` |
| 应用层（在线） | **Node.js 22 LTS + TypeScript + Fastify（或 NestJS）+ TypeBox/Zod + OpenAPI 3.1 SDK**（模块化单体 `api`，见 4.1） | Fastify schema 校验兼作投影白名单防线；OpenAPI 生成四端 SDK，避免手写接口漂移；无状态可横扩 | 单副本 CPU 持续 > 60% 先扩副本；仍不足再按限界上下文拆 `parse-service` / `community-service` |
| 应用层（离线） | 同一镜像 `worker` + Redis 分布式锁选主 + Redis Streams/BullMQ 任务队列 | 解析与批计算不阻塞在线事件循环；失败可重试且幂等 | 投影量达百万/日或需多消费者时引入 NATS |
| 管理后台 | 独立内部静态 SPA（React 18 + TypeScript + Vite + Ant Design），由 `edge` 在 `admin.tuoda.internal` 提供，不新增容器（见 4.8.5） | 表格批处理与双人复核在桌面端效率高；与 C 端身份与接口完全隔离 | 无（保持内网部署 + OIDC/MFA） |
| 数据库 | PostgreSQL 16：RLS + 最小权限角色（`app_api`/`app_worker`/`pb_admin_ro`）、按月分区、只读副本、**PgBouncer** 连接池 | 三域边界下沉到数据库层；按月分区对齐月度盐销毁与归档 | 千万→亿级或需多维实时分析时评估 ClickHouse，当前无需 |
| 批计算 | Worker 内 TS 计算（KM 7/14/30、分位、n 闸门、互补抑制）；数据量大后用物化视图或嵌入式 DuckDB | 快照不可变、固定批次、按版本回滚；无需 Hadoop/Spark | 单次批算超过分钟级时切 DuckDB/OLAP |
| 缓存 / 协同 | Redis 7：限流、JWT 撤销、幂等键、规则包与基线缓存、分布式锁、任务队列 | 单机与多机共用同一套协同机制，是第 7 章平滑拆机的关键依赖 | 多机高可用用 Sentinel / 云托管 Redis |
| 密钥与静态资源 | HashiCorp Vault / 云 KMS 管月度盐轮换与销毁；MinIO/S3 仅存加密备份与 E2EE 密文 blob | 盐生命周期可审计；对象存储不触碰截图原文 | 多机部署时必须替代 `.env` 明文密钥 |
| 部署与可观测 | Docker Compose → `split` 覆盖 → Swarm → K8s HPA；Nginx/Traefik + Let's Encrypt；OTel + Prometheus + Grafana + Loki；CI 跑 golden vector 与隐私回归、多架构镜像 + Trivy + cosign | Stage 0→2 拆机不改代码；统一 SLO 告警与秒级规则包回滚 | 见 7.4 分阶段迁移路径 |

### 10.3 升级触发条件与演进顺序

1. **1W DAU（当前单机）**：现有 `docker-compose.yml` 2 副本 `api` + 1 `worker` + PG/Redis + 自部署 OCR，满足 8.1 性能目标。
2. **数据分离 / 应用多机**：叠加 `docker-compose.split.yml`，设置 `DATABASE_HOST` / `REDIS_HOST`；前置云 LB，多机无状态横扩，代码不变（第 7 章）。
3. **解析或批算成为瓶颈**：计算层独立，OCR 与基线任务经 Redis Streams + `event_outbox` 协作，`api` 仅提交任务。
4. **多可用区 / 弹性伸缩**：迁 Docker Swarm 或 K8s + HPA，PG 主从与只读副本、CDN 分发只读快照与规则包（解析接口禁缓存）。

### 10.4 不建议现在引入

- **过早微服务、K8s、Kafka/Flink、Spark/Hadoop、Elasticsearch**：1W DAU 量级只增加运维与故障面，PostgreSQL + Redis + 模块化单体已留足拆分边界。
- **大模型自动改写用户文案或自动发送**：直接违反「可解释、不代发」红线；端侧小模型仅可用于字段抽取与卡点分类，且必须保留置信度与人工核对闸门。
- **第三方 OCR 作为默认依赖**：仅作配置化备选，准入红线见 4.9；默认自部署以保证图片不出自有基础设施。
