package com.paybuddy.core

import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Android 零 I/O 领域内核（P4-02），与 @paybuddy/core v1.0.0 共用 clients/native/golden-vectors.json。
 * 域一字段仅在本机内存与 SQLCipher 中出现；出站只允许 validateProjectionPayload 通过的域二白名单。
 */
object PayBuddyCore {
    const val RULESET_VERSION = "1.0.0"
    const val BASELINE_REF = "G1-PROVISIONAL-2026-11"
    const val OVER_CAP_WARNING = "这一档超出该客户关系资本上限，发出后关系损伤风险明显升高。"

    val WAIT3_BLOCKERS = listOf("走流程", "最近忙", "承诺又拖")
    val NOW_BLOCKERS = listOf("验收未过", "无回应")
    val WAIT3_OVERDUE = listOf("0-7", "8-30")
    val NOW_OVERDUE = listOf("31-90", "90+")
    val TONE_CAP = mapOf("low" to 0, "mid" to 1, "high" to 2)
    val PROJECTION_WHITELIST = setOf(
        "event_id", "case_fingerprint", "contribution_month", "first_due_month", "amount_bucket",
        "term_bucket", "overdue_bucket", "blocker_code", "client_type_coarse", "timing_choice",
        "tone_level", "action_params", "used_pattern_ids", "relation_damage_score", "days_to_pay",
        "outcome_code", "emitted_flag", "opted_in", "uploaded_at"
    )
    val FORBIDDEN_KEYS = setOf(
        "client", "client_name", "amount", "amount_exact", "delivery", "delivery_text",
        "due_date", "due_date_exact", "promise", "promise_text", "rendered_text", "message",
        "image", "screenshot", "chat_record", "uid", "openid", "phone"
    )
    val REDLINE_PATTERNS = listOf(
        Regex("(欠款人|老赖|黑名单|避雷)"),
        Regex("(律师函|起诉|法院|法务介入)"),
        Regex("(再不付|最后通牒|后果自负)"),
        Regex("(曝光|朋友圈|群发)"),
        Regex("\\d{4}[-/年]\\d{1,2}[-/月]\\d{1,2}"),
        Regex("[¥￥]\\s*\\d")
    )

    fun sha256Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun hmacSha256Hex(key: String, input: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        return mac.doFinal(input.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }

    fun derivePseudonymId(monthlySalt: String, uid: String): String = hmacSha256Hex(monthlySalt, uid)
    fun deriveCaseFingerprint(salt: String, pseudonymId: String, month: String, amountBucket: String): String =
        hmacSha256Hex(salt, "$pseudonymId|$month|$amountBucket")

    fun amountToBucket(raw: String): String {
        val digits = Regex("(\\d[\\d,]*(?:\\.\\d+)?)").find(raw)?.value?.replace(",", "")?.toDoubleOrNull() ?: return "未知"
        val hasWan = raw.contains("万")
        val yuan = if (hasWan) digits * 10000 else digits
        return when {
            yuan < 2000 -> "<2k"
            yuan < 10000 -> "2k-1w"
            yuan < 50000 -> "1w-5w"
            else -> ">5w"
        }
    }

    fun overdueToBucket(days: Int): String = when {
        days <= 7 -> "0-7"
        days <= 30 -> "8-30"
        days <= 90 -> "31-90"
        else -> "90+"
    }

    fun inferBlocker(text: String): String = when {
        Regex("走流程|流程|审批|财务").containsMatchIn(text) -> "走流程"
        Regex("验收|没过|不合格|修改").containsMatchIn(text) -> "验收未过"
        Regex("承诺|又拖|下周|再等等|尽快|说过").containsMatchIn(text) -> "承诺又拖"
        Regex("忙|出差|开会|没空").containsMatchIn(text) -> "最近忙"
        Regex("无回应|已读不回|没回|不回").containsMatchIn(text) -> "无回应"
        else -> "其他"
    }

    fun toneCapFor(tier: String): Int = TONE_CAP[tier] ?: throw IllegalArgumentException("INVALID_RELATION_TIER:$tier")

    fun pickTiming(blocker: String, overdueBucket: String): Pair<String, String> = when {
        blocker == "无回应" && overdueBucket !in WAIT3_OVERDUE -> "now" to "no_response_escalate"
        blocker in NOW_BLOCKERS -> "now" to "acceptance_dispute"
        blocker in WAIT3_BLOCKERS && overdueBucket in WAIT3_OVERDUE -> "wait3" to "promise_window"
        overdueBucket in NOW_OVERDUE -> "now" to "overdue_threshold"
        else -> "wait3" to "default_wait3"
    }

    /** 与 golden vector 对齐的核心决策输出（完整文案模板由本机 JSON 规则包渲染） */
    fun decide(blocker: String, overdueBucket: String, tier: String): Map<String, Any> {
        val (timing, rule) = pickTiming(blocker, overdueBucket)
        return mapOf(
            "recommend_timing" to timing,
            "tone_cap" to toneCapFor(tier),
            "evidence" to listOf(
                "RULE:$rule", "BLOCKER:$blocker", "OVERDUE:$overdueBucket",
                "CAPITAL_TIER:$tier", "PRIOR:$BASELINE_REF", "RULESET:$RULESET_VERSION"
            ),
            "choices" to listOf("now", "wait3"),
            "ruleset_version" to RULESET_VERSION,
            "baseline_ref" to BASELINE_REF
        )
    }

    fun checkRedline(text: String): Boolean = REDLINE_PATTERNS.none { it.containsMatchIn(text) }

    fun findForbiddenFields(payload: Map<String, Any?>): List<String> =
        payload.keys.filter { it in FORBIDDEN_KEYS || it.startsWith("local_") }.sorted()

    fun validateProjectionPayload(payload: Map<String, Any?>): Boolean =
        payload.keys.all { it in PROJECTION_WHITELIST } &&
            payload["opted_in"] == 1 && payload["emitted_flag"] == 1 &&
            (payload["outcome_code"] == "paid" || payload["outcome_code"] == "unpaid_escalated") &&
            findForbiddenFields(payload).isEmpty()

    enum class CaseState { GENERATED, EMITTED, PROMISED, CLOSED, STILL_OPEN }

    fun deriveState(emitted: Boolean, promiseDate: String?, resultCode: String?): CaseState = when {
        resultCode == "paid" || resultCode == "unpaid_escalated" -> CaseState.CLOSED
        resultCode == "still_open" -> CaseState.STILL_OPEN
        promiseDate != null -> CaseState.PROMISED
        emitted -> CaseState.EMITTED
        else -> CaseState.GENERATED
    }

    fun detectBrokenLinks(emitted: Boolean, promiseDate: String?, resultCode: String?, today: String): List<String> {
        val links = mutableListOf<String>()
        if (!emitted && promiseDate != null && resultCode == null) links.add("BL1")
        if (emitted && promiseDate == null && resultCode == null) links.add("BL2")
        if (promiseDate != null && promiseDate < today && resultCode == null) links.add("BL3")
        return links
    }
}
