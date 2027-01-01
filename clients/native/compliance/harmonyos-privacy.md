# 华为应用市场隐私声明映射（HarmonyOS NEXT）

依据 `docs/隐私政策.md` 附录 B 与 `clients/native/harmonyos/module.json5` 填写。

| 审核项 | 填写值 | 代码依据 |
| --- | --- | --- |
| 权限 | 仅相册选择（Photo View Picker）、可选通知；无悬浮窗、无聊天/短信/通讯录读取 | `module.json5` |
| 端侧 OCR | Vision Kit 端侧识别，图片默认不离设备 | `clients/native/harmonyos/README.md` |
| 本地加密 | HUKS 派生密钥 + 关系型数据库加密列 | `HuksCryptoPort` |
| 剪贴板 | 仅写入系统剪贴板；不读取、不代发 | `HarmonyClipboardPort` |
| 元服务卡片 | 仅展示本机状态摘要，不含客户称呼与精确金额 | `FormAbility` |
| 匿名事件 | 默认关闭；opt-in 后仅严格白名单分桶，月度 KMS 盐断链 | `OutboundGuard` |
| AAID | 不申请、不用于广告或跨应用追踪 | `module.json5` |

**提审前待定稿**：P0-1 法务定稿隐私政策链接、运营主体与投诉邮箱后填入应用市场隐私声明页与元服务卡片说明。
