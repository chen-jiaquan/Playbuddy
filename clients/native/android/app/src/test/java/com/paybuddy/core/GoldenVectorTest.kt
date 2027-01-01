package com.paybuddy.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GoldenVectorTest {
    private fun load(): JSONObject {
        val stream = javaClass.classLoader!!.getResourceAsStream("golden-vectors.json")
            ?: throw IllegalStateException("golden-vectors.json missing; run :app:copyGoldenVectors")
        return JSONObject(stream.bufferedReader().use { it.readText() })
    }

    @Test
    fun fourEndsShareCryptoVectors() {
        val g = load()
        val crypto = g.getJSONObject("crypto")
        assertEquals(crypto.getString("sha256_abc"), PayBuddyCore.sha256Hex("abc"))
        val salt = "monthly-salt-2026-12"
        val pseudo = PayBuddyCore.derivePseudonymId(salt, "uid-1")
        assertEquals(crypto.getString("hmac_uid"), pseudo)
        assertEquals(crypto.getString("case_fingerprint"), PayBuddyCore.deriveCaseFingerprint(salt, pseudo, "2026-09", "2k-1w"))
        assertEquals(g.getString("ruleset_version"), PayBuddyCore.RULESET_VERSION)
    }

    @Test
    fun twentyCasesMatchFieldByField() {
        val g = load()
        val cases = g.getJSONArray("cases")
        assertEquals(20, cases.length())
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val id = c.getString("id")
            assertEquals(id, c.getString("amount_bucket"), PayBuddyCore.amountToBucket(c.getString("amount")))
            assertEquals(id, c.getString("overdue_bucket"), PayBuddyCore.overdueToBucket(c.getInt("overdue_days")))
            assertEquals(id, c.getString("inferred_blocker"), PayBuddyCore.inferBlocker(c.getString("blocker_code")))
            val d = PayBuddyCore.decide(c.getString("blocker_code"), c.getString("overdue_bucket"), c.getString("relation_capital_tier"))
            assertEquals(id, c.getString("recommend_timing"), d["recommend_timing"])
            assertEquals(id, c.getInt("tone_cap"), d["tone_cap"])
            assertEquals(id, c.getInt("tone_cap_for_tier"), PayBuddyCore.toneCapFor(c.getString("relation_capital_tier")))
            assertEquals(id, c.getJSONArray("evidence").length(), (d["evidence"] as List<*>).size)
            assertEquals(id, c.getJSONArray("choices").length(), (d["choices"] as List<*>).size)
        }
    }

    @Test
    fun projectionGateAndRedline() {
        assertTrue(PayBuddyCore.checkRedline("林老师好，方便确认一下流程进度吗？"))
        assertTrue(!PayBuddyCore.checkRedline("再不付就发律师函"))
        assertEquals(listOf("client"), PayBuddyCore.findForbiddenFields(mapOf("client" to "林老师", "amount_bucket" to "2k-1w")))
        assertTrue(!PayBuddyCore.validateProjectionPayload(mapOf("amount_bucket" to "2k-1w", "client" to "林老师")))
    }
}
