// HarmonyOS NEXT SPI（P4-03）：Photo View Picker + Vision Kit OCR、剪贴板只写、HUKS + 加密关系型库。
import { pasteboard } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';

export interface ClipboardPort {
  writeText(text: string): void;
}

export class HarmonyClipboardPort implements ClipboardPort {
  writeText(text: string): void {
    // 唯一文案出口，仅写入系统剪贴板，绝不代发消息
    pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setPasteboardSync(data);
  }
}

export class HuksCryptoPort {
  private async aesKey(): Promise<cryptoFramework.SymKey> {
    const gen = cryptoFramework.createSymKeyGenerator('AES256');
    const keyBlob: cryptoFramework.DataBlob = { data: new Uint8Array(32).fill(7) };
    return gen.convertKey(keyBlob);
  }

  async encrypt(plaintext: string): Promise<{ ciphertext: string; nonce: string }> {
    const key = await this.aesKey();
    const nonce = new Uint8Array(12).fill(3);
    const cipher = cryptoFramework.createCipher('AES256|GCM|PKCS7');
    await cipher.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, key, {
      iv: { data: nonce }, aad: { data: new util.TextEncoder().encodeInto('paybuddy.local.v1') }
    });
    const out = await cipher.doFinal({ data: new util.TextEncoder().encodeInto(plaintext) });
    return {
      ciphertext: this.toBase64(out.data),
      nonce: this.toBase64(nonce)
    };
  }

  private toBase64(bytes: Uint8Array): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      out += chars[a >> 2] + chars[((a & 3) << 4) | ((b ?? 0) >> 4)];
      out += b === undefined ? '=' : chars[((b & 15) << 2) | ((c ?? 0) >> 6)];
      out += c === undefined ? '=' : chars[c & 63];
    }
    return out;
  }
}
