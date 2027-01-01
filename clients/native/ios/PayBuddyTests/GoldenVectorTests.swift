import XCTest
@testable import PayBuddy

final class GoldenVectorTests: XCTestCase {
    private func loadGolden() throws -> [String: Any] {
        guard let url = Bundle.main.url(forResource: "golden-vectors", withExtension: "json")
                ?? Bundle.allBundles.compactMap({ $0.url(forResource: "golden-vectors", withExtension: "json") }).first,
              let data = try? Data(contentsOf: url),
              let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw NSError(domain: "GoldenVector", code: 1, userInfo: [NSLocalizedDescriptionKey: "golden-vectors.json missing"])
        }
        return json
    }

    func testCryptoVectors() throws {
        let g = try loadGolden()
        let crypto = g["crypto"] as! [String: String]
        XCTAssertEqual(PayBuddyCore.sha256Hex("abc"), crypto["sha256_abc"])
        let salt = "monthly-salt-2026-12"
        let pseudo = PayBuddyCore.derivePseudonymId(monthlySalt: salt, uid: "uid-1")
        XCTAssertEqual(pseudo, crypto["hmac_uid"])
        XCTAssertEqual(PayBuddyCore.deriveCaseFingerprint(salt: salt, pseudonymId: pseudo, month: "2026-09", amountBucket: "2k-1w"), crypto["case_fingerprint"])
        XCTAssertEqual(g["ruleset_version"] as? String, PayBuddyCore.rulesetVersion)
    }

    func testTwentyCasesMatchFieldByField() throws {
        let g = try loadGolden()
        let cases = g["cases"] as! [[String: Any]]
        XCTAssertEqual(cases.count, 20)
        for c in cases {
            let id = c["id"] as! String
            XCTAssertEqual(PayBuddyCore.amountToBucket(c["amount"] as! String), c["amount_bucket"] as? String, id)
            XCTAssertEqual(PayBuddyCore.overdueToBucket(c["overdue_days"] as! Int), c["overdue_bucket"] as? String, id)
            XCTAssertEqual(PayBuddyCore.inferBlocker(c["blocker_code"] as! String), c["inferred_blocker"] as? String, id)
            let d = PayBuddyCore.decide(
                blocker: c["blocker_code"] as! String,
                overdueBucket: c["overdue_bucket"] as! String,
                tier: c["relation_capital_tier"] as! String
            )
            XCTAssertEqual(d["recommend_timing"] as? String, c["recommend_timing"] as? String, id)
            XCTAssertEqual(d["tone_cap"] as? Int, c["tone_cap"] as? Int, id)
            XCTAssertEqual(PayBuddyCore.toneCapFor(c["relation_capital_tier"] as! String), c["tone_cap_for_tier"] as? Int, id)
            XCTAssertEqual((d["evidence"] as? [String])?.count, (c["evidence"] as? [String])?.count, id)
        }
    }

    func testProjectionGateAndRedline() {
        XCTAssertTrue(PayBuddyCore.checkRedline("林老师好，方便确认一下流程进度吗？"))
        XCTAssertFalse(PayBuddyCore.checkRedline("再不付就发律师函"))
        XCTAssertEqual(PayBuddyCore.findForbiddenFields(["client": "林老师", "amount_bucket": "2k-1w"]), ["client"])
        XCTAssertFalse(PayBuddyCore.validateProjectionPayload(["amount_bucket": "2k-1w", "client": "林老师"]))
    }
}
