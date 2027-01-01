# Google Play 数据安全表单映射（Android）

依据 `docs/隐私政策.md` 附录 B 与实际权限清单 `clients/native/android/app/src/main/AndroidManifest.xml` 填写。

| 表单项 | 填写值 | 代码依据 |
| --- | --- | --- |
| 应用收集的数据 | 用户 ID（匿名身份映射）、用户生成内容（仅在本机加密保存的域一内容；仅当用户主动开启 E2EE 同步时以不可读密文上传） | `AndroidCryptoPort`、`OutboundGuard` |
| 数据是否关联到用户 | 否（身份映射仅服务端保存，匿名事件按月度 KMS 盐断链） | `deploy/db/002_roles_rls.sql` |
| 数据是否用于跟踪 | 否 | `AndroidManifest.xml` 无广告/追踪 SDK |
| 数据加密传输 | 是（HTTPS/TLS） | `android:usesCleartextTraffic="false"` |
| 数据加密存储 | 是（SQLCipher + Android Keystore AES-256-GCM） | `AndroidCryptoPort` |
| 用户可删除数据 | 是（账户页「一键清除本地数据」与「注销账号」） | `purgeAll()` |
| 照片/图片 | 仅用户通过 Photo Picker 主动选择；端侧 ML Kit OCR 识别，默认不离设备；一次性解析（内存 TTL ≤ 60s）除外 | `READ_MEDIA_IMAGES` |
| 剪贴板 | 应用只写入剪贴板；不读取剪贴板内容、不读取聊天记录、不代发消息 | `AndroidClipboardPort` |
| 权限 | `INTERNET`、`POST_NOTIFICATIONS`、`READ_MEDIA_IMAGES`（使用时申请）；不申请悬浮窗、短信、通讯录、后台同步 | `AndroidManifest.xml` |

**显著告知**：Deliver 页复制文案前须提示「文案仅复制到剪贴板，请自行粘贴发送；PayBuddy 不会代发消息」，满足 Google Play 剪贴板使用政策。
