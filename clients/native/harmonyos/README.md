# HarmonyOS NEXT 工程说明

- 工程配置：`build-profile.json5`、`hvigorfile.ts`、`oh-package.json5`、`module.json5`。
- 领域内核：`entry/src/main/ets/core/Crypto.ets`（纯 TS SHA-256/HMAC-SHA256）与 `PayBuddyCore.ets`（决策、红线、投影闸门、状态机）。
- SPI：`entry/src/main/ets/spi/PayBuddyPorts.ets`（剪贴板只写、HUKS AES-256-GCM）。
- 7 页面：`entry/src/main/ets/pages/Index.ets`，社区页 G1 按开关隐藏。
- OCR：Vision Kit 端侧识别，图片默认不离设备；仅用户主动触发的一次性图片解析例外（内存 TTL ≤ 60s，不落盘）。
- 元服务卡片：仅展示本机状态摘要，不含域一实体字段。
