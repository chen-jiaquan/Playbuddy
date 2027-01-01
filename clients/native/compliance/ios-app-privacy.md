# App Store 隐私标签映射（iOS）

依据 `docs/隐私政策.md` 附录 B、`clients/native/ios/Info.plist` 与 `clients/native/ios/PayBuddy/PrivacyInfo.xcprivacy` 填写。

| App Privacy 项 | 填写值 | 说明 |
| --- | --- | --- |
| 数据类别 | User ID（匿名身份映射）；User Content（本机加密的域一记录；可选 E2EE 密文同步） | 不收集姓名、电话、精确金额到服务端 |
| 关联到用户 | 否 | 域二事件按月度 KMS 盐断链 |
| 用于跟踪 | 否 | `NSPrivacyTracking=false` |
| 用途 | App Functionality | 不做广告、不卖给第三方 |
| 第三方 SDK | 无广告/分析 SDK | Vision、CryptoKit 为系统框架 |

**权限用途说明**：
- `NSPhotoLibraryUsageDescription`：仅从 PHPicker 选择截图进行端侧 OCR，不上传、不留存原图。
- `UIPasteboard`：仅写入生成的催款文案，不读取剪贴板历史、不代发消息。
- Keychain：`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`，不进 iCloud 备份。
- `ITSAppUsesNonExemptEncryption=false`：仅使用 HTTPS 与本机 AES-256-GCM，无出口合规额外材料。

**提审前待定稿**：`docs/隐私政策.md` 的运营主体、联系邮箱、生效日期由 P0-1 法务定稿后填入 App Store Connect 隐私政策 URL 与数据删除入口。
