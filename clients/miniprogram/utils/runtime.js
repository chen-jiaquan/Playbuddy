// 微信小程序平台能力层（SPI 完整实现）：供 clients/miniprogram 接入真实内核与服务端。
// 红线：唯一文案出口为 ClipboardPort.writeText；不读取聊天记录、不后台自动采集、不代发。
// 本文件为 SPI 源码；同目录 tuoda-core.js 由 scripts/build-miniprogram.mjs 生成。
const core = require('./tuoda-core.js');
const {
  EncryptedStore, gcm, hmacSha256Hex, utf8Bytes, findForbiddenFields, validateProjectionPayload
} = core;

const DEFAULT_BASE_URL = 'https://api.tuoda.example';
const ALLOWED_PATHS = new Set([
  '/v1/auth/silent', '/v1/auth/refresh', '/v1/capabilities', '/v1/consent',
  '/v1/parse/text', '/v1/parse/image', '/v1/parse/upload-ticket', '/v1/ruleset', '/v1/baseline',
  '/v1/payment-tickets', '/v1/account', '/v1/community/items',
  '/v1/community/submissions', '/v1/community/adoptions', '/v1/projections',
  '/v1/sync/blobs', '/v1/sync/devices', '/v1/sync/pairing-code',
  '/v1/sync/recovery-key', '/v1/sync/recovery-blobs', '/v1/sync/retention'
]);
const ALLOWED_PATH_PREFIXES = ['/v1/sync/blobs/', '/v1/sync/devices/', '/v1/sync/recovery-blobs/'];
const OUTBOUND_GUARD_EXEMPT = new Set(['/v1/parse/text']);
const AUTH_EXEMPT_PATHS = new Set(['/v1/auth/silent', '/v1/auth/refresh']);

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToBase64(bytes) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
    out += chars[b0 >> 2];
    out += chars[((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4)];
    out += b1 === undefined ? '=' : chars[((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6)];
    out += b2 === undefined ? '=' : chars[b2 & 63];
  }
  return out;
}

function base64ToBytes(text) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = String(text).replace(/=+$/, '');
  const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  let acc = 0, bits = 0, pos = 0;
  for (let i = 0; i < clean.length; i++) {
    const idx = chars.indexOf(clean[i]);
    if (idx < 0) throw new Error('INVALID_BASE64');
    acc = (acc << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[pos++] = (acc >> bits) & 255;
    }
  }
  return out;
}

function decodeUtf8(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b >= 0xc0 && b < 0xe0) {
      out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[++i] & 0x3f));
    } else if (b >= 0xe0 && b < 0xf0) {
      out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f));
    } else if (b >= 0xf0 && b < 0xf8) {
      const cp = ((b & 0x07) << 18) | ((bytes[++i] & 0x3f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f);
      const v = cp - 0x10000;
      out += String.fromCharCode(0xd800 | (v >> 10), 0xdc00 | (v & 0x3ff));
    }
  }
  return out;
}

/** 用户授权种子 + 设备特征派生 32B 密钥；密钥本身不落盘 */
function deriveKey(seed, deviceFeature, uid) {
  return hexToBytes(hmacSha256Hex('tuoda.local.key.v1', `${seed}|${deviceFeature}|${uid || ''}`));
}

function createKeyManager(wx, options = {}) {
  const SEED_KEY = 'tuoda.local.auth_seed';
  const SEQ_KEY = 'tuoda.local.nonce_seq';
  const deviceFeature = options.deviceFeature || (() => {
    try {
      const info = wx.getSystemInfoSync();
      return `${info.brand || ''}|${info.model || ''}|${info.system || ''}|${info.platform || ''}`;
    } catch { return 'wechat-device'; }
  })();
  let uid = options.uid || '';
  let key = null;

  function ensureSeed() {
    let seed = wx.getStorageSync(SEED_KEY);
    if (!seed) {
      let extra = '';
      try {
        if (typeof wx.getRandomValues === 'function') extra = bytesToBase64(wx.getRandomValues(new Uint8Array(24)));
      } catch { /* 基础库签名不兼容时退回时间+随机熵 */ }
      seed = hmacSha256Hex('tuoda.local.seed', `${Date.now()}|${Math.random()}|${extra}|${deviceFeature}`);
      wx.setStorageSync(SEED_KEY, seed);
    }
    return seed;
  }

  function ensureKey() {
    if (!key) key = deriveKey(ensureSeed(), deviceFeature, uid);
    return key;
  }

  function setUid(nextUid) {
    if (nextUid && nextUid !== uid) { uid = nextUid; key = null; }
  }

  function nextNonce() {
    const seq = Number(wx.getStorageSync(SEQ_KEY) || 0) + 1;
    wx.setStorageSync(SEQ_KEY, seq);
    const entropy = `${seq}|${Date.now()}|${Math.random()}`;
    return hexToBytes(hmacSha256Hex(ensureKey(), `tuoda.local.iv|${entropy}`)).slice(0, 12);
  }

  function clear() {
    key = null;
    uid = '';
    wx.removeStorageSync(SEED_KEY);
    wx.removeStorageSync(SEQ_KEY);
  }

  return { ensureKey, ensureSeed, setUid, nextNonce, clear };
}

/** AES-256-GCM 平台 CipherPort：纯 JS 实现，兼容小程序 JSCore（无 Buffer / crypto.subtle） */
function createWechatCipher(wx, options = {}) {
  const manager = options.keyManager || createKeyManager(wx, options);
  return {
    keyManager: manager,
    async encrypt(plaintext, key = manager.ensureKey()) {
      const iv = manager.nextNonce();
      const encrypted = gcm(key, iv).encrypt(utf8Bytes(plaintext));
      return { iv: bytesToBase64(iv), ciphertext: bytesToBase64(encrypted) };
    },
    async decrypt(iv, ciphertext, key = manager.ensureKey()) {
      const plain = gcm(key, base64ToBytes(iv)).decrypt(base64ToBytes(ciphertext));
      return decodeUtf8(plain);
    }
  };
}

function createWxStorageAdapter(wx, namespace = 'tuoda.local.v1') {
  return {
    async getItem(key) { return wx.getStorageSync(key) || null; },
    async setItem(key, value) { wx.setStorageSync(key, value); },
    async removeItem(key) { wx.removeStorageSync(key); },
    async clear() { wx.clearStorageSync(); },
    async keys() {
      const info = wx.getStorageInfoSync ? wx.getStorageInfoSync() : { keys: [] };
      return (info.keys || []).filter((k) => k.startsWith(`${namespace}:`));
    }
  };
}

function createSecureStorePort(wx, cipher, namespace = 'tuoda.local.v1') {
  const store = new EncryptedStore(createWxStorageAdapter(wx, namespace), () => cipher.keyManager.ensureKey(), cipher, namespace);
  return {
    store,
    put: (table, id, record) => store.put(table, id, record),
    get: (table, id) => store.get(table, id),
    list: (table, options) => store.list(table, options),
    remove: (table, id) => store.remove(table, id),
    async purgeAll() {
      await store.purgeAll();
      cipher.keyManager.clear();
    }
  };
}

function createClipboardPort(wx) {
  return {
    writeText(text) {
      if (typeof text !== 'string' || !text.trim()) throw new Error('CLIPBOARD_EMPTY');
      wx.setClipboardData({ data: text });
      return true;
    }
  };
}

function createCapturePort(wx) {
  return {
    fromScreenshot() {
      return new Promise((resolve, reject) => {
        wx.chooseMedia({
          count: 1, mediaType: ['image'], sourceType: ['album'],
          success: (res) => {
            const file = res.tempFiles && res.tempFiles[0];
            if (!file) return reject(new Error('NO_IMAGE_SELECTED'));
            resolve({ tempFilePath: file.tempFilePath, size: file.size || 0 });
          },
          fail: reject
        });
      });
    },
    fromClipboardText() {
      return new Promise((resolve, reject) => {
        wx.getClipboardData({ success: (r) => resolve(String(r.data || '')), fail: reject });
      });
    },
    fromQuickInput(fields) { return fields || {}; },
    fromArchive(caseId) { return caseId; }
  };
}

/** 出站传输闸门：路径白名单 + 域一字段拦截；任何请求体不得携带 local_* 字段 */
function createTransport(wx, baseUrl, getToken, refreshAuth) {
  function guard(path, data, method) {
    const cleanPath = path.split('?')[0];
    if (!ALLOWED_PATHS.has(cleanPath) && !ALLOWED_PATH_PREFIXES.some((prefix) => cleanPath.startsWith(prefix))) {
      throw new Error(`OUTBOUND_PATH_BLOCKED:${path}`);
    }
    if (method === 'GET' || data === undefined || OUTBOUND_GUARD_EXEMPT.has(cleanPath)) return;
    if (path === '/v1/projections') {
      const check = validateProjectionPayload(data, core.DEFAULT_RULESET);
      if (!check.ok) throw new Error(check.reject_code || 'PROJECTION_REJECTED');
    }
    const hits = findForbiddenFields(data, 'agg');
    if (hits.length > 0) throw new Error(`OUTBOUND_FORBIDDEN_FIELDS:${hits.join(',')}`);
  }

  function attempt(options, retried) {
    const path = options.path;
    const token = AUTH_EXEMPT_PATHS.has(path) ? '' : (getToken ? getToken() : '');
    const header = Object.assign({}, options.headers);
    if (token) header.Authorization = `Bearer ${token}`;
    return new Promise((resolve, reject) => {
      const base = Object.assign({
        url: `${baseUrl.replace(/\/$/, '')}${path}`,
        method: (options.method || 'GET').toUpperCase(),
        header,
        success: (res) => resolve({ status: res.statusCode, data: res.data, headers: res.header || {} }),
        fail: reject
      }, options.filePath
        ? { filePath: options.filePath, name: options.name || 'file' }
        : (options.data !== undefined ? { data: options.data } : {}));
      wx.request(base);
    }).then(async (res) => {
      // 访问令牌 15 分钟过期；401 时先刷新令牌再重试一次，避免长时间停留在小程序后操作失败
      if (res.status === 401 && !retried && refreshAuth && !AUTH_EXEMPT_PATHS.has(path)) {
        const ok = await refreshAuth().catch(() => false);
        if (ok) return attempt(options, true);
      }
      return res;
    });
  }

  function request(options) {
    guard(options.path, options.data, (options.method || 'GET').toUpperCase());
    return attempt(options, false);
  }

  function uploadImage(filePath) {
    guard('/v1/parse/image', undefined, 'POST');
    // wx.uploadFile 在开发者工具本地 HTTP 场景下自定义 Authorization 头可能不透传；
    // 先用普通 wx.request 申领短时上传票据，再随 multipart 表单字段提交，避免票据进入 URL 日志。
    return request({ method: 'POST', path: '/v1/parse/upload-ticket' })
      .then((res) => {
        const token = res.data && res.data.upload_token;
        if (res.status !== 200 || !token) {
          throw new Error((res.data && res.data.message) || 'UPLOAD_TICKET_FAILED');
        }
        return token;
      })
      .then((uploadToken) => new Promise((resolve, reject) => {
        wx.uploadFile({
          url: `${baseUrl.replace(/\/$/, '')}/v1/parse/image`,
          filePath,
          name: 'file',
          formData: { upload_token: uploadToken },
          header: {},
          success: (res) => {
            let body = res.data;
            try { body = JSON.parse(res.data); } catch { /* keep raw */ }
            resolve({ status: res.statusCode, data: body, headers: res.header || {} });
          },
          fail: reject
        });
      }));
  }

  return { request, uploadImage, guard, allowedPaths: ALLOWED_PATHS };
}

function createIdentityPort(wx, transport, onAuthenticated) {
  const TOKEN_KEY = 'tuoda.session.token';
  const REFRESH_KEY = 'tuoda.session.refresh_token';
  const DEV_INSTALL_KEY = 'tuoda.dev.install_id';

  function isDevTools() {
    try {
      return typeof wx.getAccountInfoSync === 'function'
        && wx.getAccountInfoSync().miniProgram.envVersion === 'develop';
    } catch { return false; }
  }

  /** 开发态稳定匿名安装标识：与 Android/iOS 安装 UUID 同思路，不读设备硬件 ID */
  function devInstallId() {
    let id = wx.getStorageSync(DEV_INSTALL_KEY);
    if (!id) {
      let extra = '';
      try {
        if (typeof wx.getRandomValues === 'function') extra = bytesToBase64(wx.getRandomValues(new Uint8Array(16)));
      } catch { /* 基础库签名不兼容时退回时间+随机熵 */ }
      id = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${extra}`;
      wx.setStorageSync(DEV_INSTALL_KEY, id);
    }
    return String(id);
  }

  function applyAuth(res) {
    if (res.status === 200 && res.data && res.data.access_token) {
      this.setToken(res.data.access_token);
      if (res.data.refresh_token) this.setRefreshToken(res.data.refresh_token);
      if (onAuthenticated) onAuthenticated(res.data.uid);
      return res.data;
    }
    this.clearToken(); // 清理过期/无效令牌，避免下次启动继续被旧 token 阻断
    throw new Error(`AUTH_FAILED:${res.status}`);
  }

  function requestSilent(credential) {
    return transport.request({
      method: 'POST', path: '/v1/auth/silent',
      data: { platform: 'wechat', credential }
    }).then((res) => applyAuth.call(this, res)).catch((err) => {
      this.clearToken();
      throw err;
    });
  }

  async function refresh() {
    const rt = wx.getStorageSync(REFRESH_KEY);
    if (rt) {
      try {
        const res = await transport.request({
          method: 'POST', path: '/v1/auth/refresh',
          data: { refresh_token: rt }
        });
        if (res.status === 200 && res.data && res.data.access_token) {
          this.setToken(res.data.access_token);
          if (res.data.refresh_token) this.setRefreshToken(res.data.refresh_token);
          return true;
        }
      } catch { /* 网络异常时退回静默登录 */ }
    }
    this.clearToken();
    try { await silentId.call(this); return true; } catch { return false; }
  }

  function silentId() {
    // wx.login 的 code 一次性且每次不同；开发态服务端以 credential 哈希模拟主体，
    // 若直接传 code 会导致每次启动都换 uid、本机密钥派生变化从而旧密文解不开。
    if (isDevTools()) return requestSilent.call(this, devInstallId());
    return new Promise((resolve, reject) => {
      wx.login({
        success: ({ code }) => requestSilent.call(this, code).then(resolve, reject),
        fail: reject
      });
    });
  }

  return {
    token() { return wx.getStorageSync(TOKEN_KEY) || ''; },
    setToken(token) { wx.setStorageSync(TOKEN_KEY, token); },
    setRefreshToken(token) { wx.setStorageSync(REFRESH_KEY, token); },
    clearToken() {
      wx.removeStorageSync(TOKEN_KEY);
      wx.removeStorageSync(REFRESH_KEY);
    },
    refresh,
    silentId
  };
}

function createPaymentTicketPort(transport, getToken) {
  return {
    createTicket(amount, delivery) {
      return transport.request({
        method: 'POST', path: '/v1/payment-tickets',
        data: { amount, delivery },
        headers: getToken && getToken() ? { Authorization: `Bearer ${getToken()}` } : {}
      }).then((res) => {
        if (res.status !== 200) throw new Error(`TICKET_FAILED:${res.status}`);
        return res.data;
      });
    },
    saveToAlbum(ticket) {
      // 仅引导用户长按保存收款码，不代发、不自动跳转聊天
      if (ticket && ticket.qr_payload && /^https?:\/\//.test(ticket.qr_payload)) {
        wx.previewImage({ urls: [ticket.qr_payload] });
      } else {
        wx.showToast({ title: '请长按收款码保存到相册', icon: 'none' });
      }
    }
  };
}

function createNotifyPort(wx) {
  return {
    requestSubscription() {
      // G1 不申请订阅消息；G2 按需由用户显式授权
      return Promise.resolve({ granted: false, reason: 'G1_NOT_REQUIRED' });
    },
    setLocalReminder(caseId, at) {
      wx.setStorageSync(`tuoda.local.reminder:${caseId}`, at);
      return true;
    },
    getLocalReminder(caseId) {
      return wx.getStorageSync(`tuoda.local.reminder:${caseId}`) || null;
    }
  };
}

function createRuntime(wx, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const cipher = options.cipher || createWechatCipher(wx, options);
  let refreshAuth = null;
  const transport = createTransport(wx, baseUrl, () => identity.token(), () => refreshAuth && refreshAuth.call(identity));
  const identity = createIdentityPort(wx, transport, (uid) => cipher.keyManager.setUid(uid));
  refreshAuth = identity.refresh;
  let storePort = options.secureStore || null;
  const api = {
    async get(path, headers) { return transport.request({ method: 'GET', path, headers }); },
    async post(path, data, headers) { return transport.request({ method: 'POST', path, data, headers }); },
    async patch(path, data, headers) { return transport.request({ method: 'PATCH', path, data, headers }); },
    async put(path, data, headers) { return transport.request({ method: 'PUT', path, data, headers }); },
    async delete(path, headers) { return transport.request({ method: 'DELETE', path, headers }); },
    uploadImage: transport.uploadImage
  };
  const runtime = {
    baseUrl,
    core,
    cipher,
    keyManager: cipher.keyManager,
    transport,
    clipboard: createClipboardPort(wx),
    capture: createCapturePort(wx),
    identity,
    paymentTicket: createPaymentTicketPort(transport, () => identity.token()),
    notify: createNotifyPort(wx),
    api
  };
  // 用户同意基础隐私提示后才初始化本地加密密钥与存储
  Object.defineProperty(runtime, 'secureStore', {
    get() {
      if (!storePort) storePort = createSecureStorePort(wx, cipher);
      return storePort;
    }
  });
  return runtime;
}

module.exports = {
  createRuntime, createClipboardPort, createCapturePort, createIdentityPort,
  createSecureStorePort, createPaymentTicketPort, createNotifyPort, createTransport,
  createWechatCipher, createKeyManager, createWxStorageAdapter,
  deriveKey, hexToBytes, bytesToBase64, base64ToBytes, decodeUtf8,
  ALLOWED_PATHS, DEFAULT_BASE_URL
};
