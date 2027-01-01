# 域一 local_* 仅存于 SQLCipher，禁止反射导出与明文日志
-keep class com.paybuddy.core.** { *; }
-dontwarn net.sqlcipher.**
