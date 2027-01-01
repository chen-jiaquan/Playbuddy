package com.paybuddy.spi

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.paybuddy.core.PayBuddyCore
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Android SPI（P4-03）：剪贴板唯一出口、SQLCipher + Keystore 本地加密、端侧 ML Kit OCR。 */
interface CapturePort {
    suspend fun fromPhotoPicker(): String
    suspend fun fromClipboardText(): String
}

interface ClipboardPort {
    fun writeText(text: String)
}

interface IdentityPort {
    suspend fun silentLogin(credential: String): String
    fun token(): String?
    fun clearToken()
}

interface SecureStorePort {
    suspend fun put(key: String, ciphertext: String, iv: String)
    suspend fun get(key: String): Pair<String, String>?
    suspend fun purgeAll()
}

interface PaymentTicketPort {
    suspend fun createTicket(amount: String, delivery: String): String
}

interface NotifyPort {
    fun requestPermission()
    fun scheduleReminder(delayMillis: Long, title: String)
}

interface CryptoPort {
    fun encrypt(plaintext: String): Pair<String, String>
    fun decrypt(iv: String, ciphertext: String): String
}

class AndroidClipboardPort(private val context: Context) : ClipboardPort {
    override fun writeText(text: String) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("PayBuddy", text))
    }
}

class AndroidCryptoPort(private val context: Context) : CryptoPort {
    private val alias = "paybuddy.local.aes"
    private val prefs by lazy {
        val master = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
        EncryptedSharedPreferences.create(
            context, "paybuddy.local.keystore", master,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    private fun key(): javax.crypto.SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? javax.crypto.SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build())
        return gen.generateKey()
    }

    override fun encrypt(plaintext: String): Pair<String, String> {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val ct = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        return Pair(android.util.Base64.encodeToString(ct, android.util.Base64.NO_WRAP),
            android.util.Base64.encodeToString(cipher.iv, android.util.Base64.NO_WRAP))
    }

    override fun decrypt(iv: String, ciphertext: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, android.util.Base64.decode(iv, android.util.Base64.NO_WRAP)))
        return String(cipher.doFinal(android.util.Base64.decode(ciphertext, android.util.Base64.NO_WRAP)), Charsets.UTF_8)
    }
}

/** 出站投影闸门：域一字段永远不得构造到此 payload。 */
class OutboundGuard {
    fun guardProjection(payload: Map<String, Any?>) {
        require(PayBuddyCore.validateProjectionPayload(payload)) { "PROJECTION_REJECTED" }
    }
}
