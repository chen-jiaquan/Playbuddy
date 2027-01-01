import Foundation
import CryptoKit

/// iOS 零 I/O 领域内核（P4-02），与 @paybuddy/core v1.0.0 共用 clients/native/golden-vectors.json。
/// 域一字段仅存于本机 SQLCipher + Keychain；出站只允许 validateProjectionPayload 通过的域二白名单。
public enum PayBuddyCore {
    public static let rulesetVersion = "1.0.0"
    public static let baselineRef = "G1-PROVISIONAL-2026-11"
    public static let overCapWarning = "这一档超出该客户关系资本上限，发出后关系损伤风险明显升高。"

    public static let wait3Blockers = ["走流程", "最近忙", "承诺又拖"]
    public static let nowBlockers = ["验收未过", "无回应"]
    public static let wait3Overdue = ["0-7", "8-30"]
    public static let nowOverdue = ["31-90", "90+"]
    public static let toneCapMap = ["low": 0, "mid": 1, "high": 2]

    public static let projectionWhitelist: Set<String> = [
        "event_id", "case_fingerprint", "contribution_month", "first_due_month", "amount_bucket",
        "term_bucket", "overdue_bucket", "blocker_code", "client_type_coarse", "timing_choice",
        "tone_level", "action_params", "used_pattern_ids", "relation_damage_score", "days_to_pay",
        "outcome_code", "emitted_flag", "opted_in", "uploaded_at"
    ]
    public static let forbiddenKeys: Set<String> = [
        "client", "client_name", "amount", "amount_exact", "delivery", "delivery_text",
        "due_date", "due_date_exact", "promise", "promise_text", "rendered_text", "message",
        "image", "screenshot", "chat_record", "uid", "openid", "phone"
    ]
    public static let redlinePatterns = [
        "欠款人|老赖|黑名单|避雷", "律师函|起诉|法院|法务介入", "再不付|最后通牒|后果自负",
        "曝光|朋友圈|群发", "[0-9]{4}[-/年][0-9]{1,2}[-/月][0-9]{1,2}", "[¥￥]\\s*[0-9]"
    ]

    public static func sha256Hex(_ input: String) -> String {
        SHA256.hash(data: Data(input.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    public static func hmacSha256Hex(key: String, input: String) -> String {
        let mac = HMAC<SHA256>.authenticationCode(for: Data(input.utf8), using: SymmetricKey(data: Data(key.utf8)))
        return mac.map { String(format: "%02x", $0) }.joined()
    }

    public static func derivePseudonymId(monthlySalt: String, uid: String) -> String {
        hmacSha256Hex(key: monthlySalt, input: uid)
    }

    public static func deriveCaseFingerprint(salt: String, pseudonymId: String, month: String, amountBucket: String) -> String {
        hmacSha256Hex(key: salt, input: "\(pseudonymId)|\(month)|\(amountBucket)")
    }

    public static func amountToBucket(_ raw: String) -> String {
        let pattern = try? NSRegularExpression(pattern: "(\\d[\\d,]*(?:\\.\\d+)?)")
        let ns = raw as NSString
        guard let match = pattern?.firstMatch(in: raw, range: NSRange(location: 0, length: ns.length)),
              let text = ns.substring(with: match.range(at: 1)) as String?,
              let number = Double(text.replacingOccurrences(of: ",", with: "")) else { return "未知" }
        let yuan = raw.contains("万") ? number * 10000 : number
        switch yuan {
        case ..<2000: return "<2k"
        case ..<10000: return "2k-1w"
        case ..<50000: return "1w-5w"
        default: return ">5w"
        }
    }

    public static func overdueToBucket(_ days: Int) -> String {
        if days <= 7 { return "0-7" }
        if days <= 30 { return "8-30" }
        if days <= 90 { return "31-90" }
        return "90+"
    }

    public static func inferBlocker(_ text: String) -> String {
        let has = (_ p: String) -> Bool { text.range(of: p, options: .regularExpression) != nil }
        if has("走流程|流程|审批|财务") { return "走流程" }
        if has("验收|没过|不合格|修改") { return "验收未过" }
        if has("承诺|又拖|下周|再等等|尽快|说过") { return "承诺又拖" }
        if has("忙|出差|开会|没空") { return "最近忙" }
        if has("无回应|已读不回|没回|不回") { return "无回应" }
        return "其他"
    }

    public static func toneCapFor(_ tier: String) -> Int {
        guard let cap = toneCapMap[tier] else { fatalError("INVALID_RELATION_TIER:\(tier)") }
        return cap
    }

    public static func pickTiming(blocker: String, overdueBucket: String) -> (String, String) {
        if blocker == "无回应" && !wait3Overdue.contains(overdueBucket) { return ("now", "no_response_escalate") }
        if nowBlockers.contains(blocker) { return ("now", "acceptance_dispute") }
        if wait3Blockers.contains(blocker) && wait3Overdue.contains(overdueBucket) { return ("wait3", "promise_window") }
        if nowOverdue.contains(overdueBucket) { return ("now", "overdue_threshold") }
        return ("wait3", "default_wait3")
    }

    public static func decide(blocker: String, overdueBucket: String, tier: String) -> [String: Any] {
        let (timing, rule) = pickTiming(blocker: blocker, overdueBucket: overdueBucket)
        return [
            "recommend_timing": timing,
            "tone_cap": toneCapFor(tier),
            "evidence": ["RULE:\(rule)", "BLOCKER:\(blocker)", "OVERDUE:\(overdueBucket)",
                         "CAPITAL_TIER:\(tier)", "PRIOR:\(baselineRef)", "RULESET:\(rulesetVersion)"],
            "choices": ["now", "wait3"],
            "ruleset_version": rulesetVersion,
            "baseline_ref": baselineRef
        ]
    }

    public static func checkRedline(_ text: String) -> Bool {
        for pattern in redlinePatterns {
            if text.range(of: pattern, options: .regularExpression) != nil { return false }
        }
        return true
    }

    public static func findForbiddenFields(_ payload: [String: Any]) -> [String] {
        payload.keys.filter { forbiddenKeys.contains($0) || $0.hasPrefix("local_") }.sorted()
    }

    public static func validateProjectionPayload(_ payload: [String: Any]) -> Bool {
        payload.keys.allSatisfy { projectionWhitelist.contains($0) } &&
        (payload["opted_in"] as? Int) == 1 &&
        (payload["emitted_flag"] as? Int) == 1 &&
        ((payload["outcome_code"] as? String) == "paid" || (payload["outcome_code"] as? String) == "unpaid_escalated") &&
        findForbiddenFields(payload).isEmpty
    }

    public enum CaseState: String {
        case generated, emitted, promised, closed, stillOpen
    }

    public static func deriveState(emitted: Bool, promiseDate: String?, resultCode: String?) -> CaseState {
        if resultCode == "paid" || resultCode == "unpaid_escalated" { return .closed }
        if resultCode == "still_open" { return .stillOpen }
        if promiseDate != nil { return .promised }
        return emitted ? .emitted : .generated
    }

    public static func detectBrokenLinks(emitted: Bool, promiseDate: String?, resultCode: String?, today: String) -> [String] {
        var links: [String] = []
        if !emitted && promiseDate != nil && resultCode == nil { links.append("BL1") }
        if emitted && promiseDate == nil && resultCode == nil { links.append("BL2") }
        if let promiseDate, promiseDate < today && resultCode == nil { links.append("BL3") }
        return links
    }
}
