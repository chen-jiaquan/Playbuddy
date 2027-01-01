# 原生端工程脚手架与权限声明

四端共用 `docs/spec/ruleset.json` 与 `clients/native/golden-vectors.json`（20 组典型 case + 哈希/HMAC 向量，由 `scripts/generate-native-golden.mjs` 从 `@paybuddy/core` 生成）；`npm run check:native` 执行 ArkTS 内核实测与 Kotlin/Swift 符号一致性校验，并纳入 CI（见 `docs/architecture.md` 8.3）。

| 平台 | 工程入口 | 本地库 | 密钥托管 | 端侧 OCR |
| --- | --- | --- | --- | --- |
| Android | `clients/native/android/`（Gradle 8.11 + Kotlin 2.1 + Compose） | SQLCipher | Android Keystore | ML Kit Text Recognition |
| iOS | `clients/native/ios/PayBuddy.xcodeproj/project.yml`（XcodeGen + Swift 6 + SwiftUI） | SQLCipher | Keychain | Vision `VNRecognizeTextRequest` |
| HarmonyOS NEXT | `clients/native/harmonyos/`（DevEco / hvigor + ArkTS + ArkUI） | 关系型数据库 + 加密列 | HUKS | Vision Kit OCR |
| 微信小程序 | `docs/miniprogram/` + `clients/miniprogram/runtime.js` | `wx.setStorage` + AES-GCM | 用户授权种子 + 设备特征派生 | 服务端一次性解析 |

目录与合规材料：
- `clients/native/golden-vectors.json`：四端共享固定向量。
- `clients/native/android/app/src/main/java/com/paybuddy/core/PayBuddyCore.kt` 与 `src/test/.../GoldenVectorTest.kt`。
- `clients/native/ios/PayBuddy/Core/PayBuddyCore.swift` 与 `PayBuddyTests/GoldenVectorTests.swift`。
- `clients/native/harmonyos/entry/src/main/ets/core/PayBuddyCore.ets`。
- `clients/native/compliance/`：Android 数据安全表单 / iOS App Privacy 标签 / 华为应用市场隐私声明映射。

权限清单：
- `android/app/src/main/AndroidManifest.xml`：不申请悬浮窗、不读聊天记录、不自动备份；`READ_MEDIA_IMAGES` 仅在使用时申请。
- `ios/Info.plist`：仅声明相册用途说明（不上传、不留存）；未使用相机，故不含 `NSCameraUsageDescription`。
- `harmonyos/module.json5`：元服务卡片与最小权限声明。

**本机限制**：当前 Windows 环境无 Android SDK / Xcode / DevEco Studio，三端原生编译与设备端 golden vector 运行需分别在对应 CI Runner（macOS + Android SDK + DevEco）执行；本机已通过 `npm run check:native` 完成 ArkTS 内核 20 组向量实测与 Kotlin/Swift 静态对齐校验。
