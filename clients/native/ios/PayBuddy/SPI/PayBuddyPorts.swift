import Foundation
import UIKit
import Vision
import CryptoKit
import Security

/// iOS SPI（P4-03）：PHPicker + Vision 端侧 OCR、UIPasteboard 只写、Keychain + SQLCipher 本地加密。
public protocol ClipboardPort {
    func writeText(_ text: String)
}

public final class IOSClipboardPort: ClipboardPort {
    public init() {}
    public func writeText(_ text: String) {
        UIPasteboard.general.string = text // 唯一文案出口；绝不代发消息
    }
}

public enum VisionOcrPort {
    /// 端侧识别，仅返回文本行；6 字段归一化由本地内核完成，图片默认不离设备。
    public static func recognize(image: UIImage, completion: @escaping (Result<[String], Error>) -> Void) {
        guard let cgImage = image.cgImage else {
            completion(.failure(NSError(domain: "OCR", code: 1))); return
        }
        let request = VNRecognizeTextRequest { req, error in
            if let error { completion(.failure(error)); return }
            let lines = (req.results as? [VNRecognizedTextObservation] ?? []).compactMap {
                $0.topCandidates(1).first?.string
            }
            completion(.success(lines))
        }
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.usesLanguageCorrection = true
        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        DispatchQueue.global(qos: .userInitiated).async {
            do { try handler.perform([request]) }
            catch { completion(.failure(error)) }
        }
    }
}

public enum KeychainPort {
    private static let service = "com.paybuddy.local"

    public static func ensureKey() -> SymmetricKey {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "aes256gcm",
            kSecReturnData as String: true
        ]
        var item: CFTypeRef?
        if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data {
            return SymmetricKey(data: data)
        }
        let random = SymmetricKey(size: .bits256)
        let data = random.withUnsafeBytes { Data($0) }
        let add: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "aes256gcm",
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        SecItemAdd(add as CFDictionary, nil)
        return random
    }

    public static func encrypt(_ plaintext: String) -> (ciphertext: Data, nonce: Data) {
        let nonce = AES.GCM.Nonce()
        let sealed = try! AES.GCM.seal(Data(plaintext.utf8), using: ensureKey(), nonce: nonce)
        return (sealed.ciphertext + sealed.tag, Data(nonce))
    }

    public static func decrypt(nonce: Data, ciphertext: Data) -> String {
        let box = try! AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce), ciphertext: ciphertext.dropLast(16), tag: ciphertext.suffix(16))
        return String(data: try! AES.GCM.open(box, using: ensureKey()), encoding: .utf8) ?? ""
    }

    public static func purgeAll() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        SecItemDelete(query as CFDictionary)
    }
}

public enum OutboundGuard {
    public static func guardProjection(_ payload: [String: Any]) throws {
        guard PayBuddyCore.validateProjectionPayload(payload) else {
            throw NSError(domain: "PayBuddy", code: 422, userInfo: [NSLocalizedDescriptionKey: "PROJECTION_REJECTED"])
        }
    }
}
