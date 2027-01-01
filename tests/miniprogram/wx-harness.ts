import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const MINI_ROOT = resolve(import.meta.dirname, '../../clients/miniprogram');

export interface OutboundRecord {
  method: string;
  url: string;
  data?: unknown;
  headers?: Record<string, string>;
  filePath?: string;
  formData?: Record<string, string>;
}

export interface FakeWxOptions {
  baseUrl?: string;
  clipboardText?: string;
  mediaPath?: string;
  loginCode?: string;
  responders?: Record<string, (req: OutboundRecord) => { status: number; data?: unknown; header?: Record<string, string> }>;
}

export function createWxHarness(options: FakeWxOptions = {}) {
  const store = new Map<string, unknown>();
  const outbound: OutboundRecord[] = [];
  const clipboardWrites: string[] = [];
  const toasts: string[] = [];
  const modals: Array<{ title: string; content: string }> = [];
  const baseUrl = options.baseUrl || 'https://api.tuoda.example';
  const defaultResponders: Record<string, (req: OutboundRecord) => { status: number; data?: unknown; header?: Record<string, string> }> = {
    '/v1/auth/silent': () => ({ status: 200, data: { uid: 'dev_uid', access_token: 'test-token', refresh_token: 'r', expires_in: 3600 } }),
    '/v1/auth/refresh': () => ({ status: 200, data: { access_token: 'test-token', refresh_token: 'r', expires_in: 3600 } }),
    '/v1/parse/upload-ticket': () => ({ status: 200, data: { upload_token: 'upload-ticket-1', expires_in: 300 } }),
    '/v1/capabilities': () => ({ status: 200, data: { community_enabled: false, projection_enabled: false, ruleset_version: '1.0.0' } }),
    '/v1/consent': (req) => req.method === 'GET'
      ? { status: 200, data: { opted_in: 0, cloud_sync: 0 } }
      : { status: 200, data: req.data },
    '/v1/ruleset': () => ({ status: 304 }),
    '/v1/parse/image': () => ({ status: 200, data: { source: 'image_ocr', fields: [], ruleset_version: '1.0.0', ttl_seconds: 60 } }),
    '/v1/parse/text': () => ({ status: 200, data: { source: 'text_paste', fields: [], ruleset_version: '1.0.0', ttl_seconds: 60 } }),
    '/v1/payment-tickets': () => ({ status: 200, data: { ticket_id: 'ticket-1', qr_payload: 'dev://tuoda/payment-ticket/ticket-1', expires_at: '2026-12-31T12:00:00Z', mode: 'dev_placeholder' } }),
    '/v1/account': () => ({ status: 204 }),
    '/v1/community/items': () => ({ status: 200, data: { tab: 'rules', items: [] } }),
    '/v1/community/adoptions': () => ({ status: 200, data: { adopted: true } }),
    '/v1/community/submissions': () => ({ status: 200, data: { status: 'pending', items: [] } })
  };
  const responders = { ...defaultResponders, ...(options.responders || {}) };

  function respond(req: OutboundRecord) {
    const path = req.url.replace(baseUrl, '').split('?')[0];
    const fn = responders[path];
    return fn ? fn(req) : { status: 404, data: { code: 'NOT_FOUND' } };
  }

  const wx: Record<string, any> = {
    getStorageSync(k: string) { return store.has(k) ? store.get(k) : ''; },
    setStorageSync(k: string, v: unknown) { store.set(k, v); },
    removeStorageSync(k: string) { store.delete(k); },
    clearStorageSync() { store.clear(); },
    getStorageInfoSync() { return { keys: [...store.keys()] }; },
    setClipboardData({ data }: { data: string }) { clipboardWrites.push(data); },
    getClipboardData({ success }: any) { success({ data: options.clipboardText || '' }); },
    chooseMedia({ success }: any) { success({ tempFiles: [{ tempFilePath: options.mediaPath || '/tmp/chat.png', size: 1024 }] }); },
    login({ success }: any) { success({ code: options.loginCode || 'wechat-code-12345678' }); },
    getSystemInfoSync() { return { brand: 'Dev', model: 'Test', system: 'iOS 17', platform: 'devtools' }; },
    showToast({ title }: { title: string }) { toasts.push(title); },
    showModal({ title, content, success }: any) {
      modals.push({ title, content });
      if (success) success({ confirm: true });
    },
    navigateTo() {}, navigateBack() {}, reLaunch() {}, previewImage() {},
    request(args: any) {
      const req: OutboundRecord = {
        method: args.method || 'GET',
        url: args.url,
        data: args.data,
        headers: args.header
      };
      outbound.push(req);
      const res = respond(req);
      if (args.success) args.success({ statusCode: res.status, data: res.data, header: res.header || {} });
    },
    uploadFile(args: any) {
      const req: OutboundRecord = {
        method: 'POST',
        url: args.url,
        filePath: args.filePath,
        formData: args.formData,
        headers: args.header
      };
      outbound.push(req);
      const res = respond(req);
      if (args.success) args.success({ statusCode: res.status, data: JSON.stringify(res.data), header: res.header || {} });
    }
  };

  const pageConfigs: Record<string, Record<string, any>> = {};
  let appInstance: any = null;

  function loadPages() {
    const pages = ['home', 'summary', 'decision', 'deliver', 'status', 'community', 'account'];
    for (const name of pages) {
      const pagePath = resolve(MINI_ROOT, `pages/${name}/${name}.js`);
      delete require.cache[pagePath];
      const prevPage = (globalThis as any).Page;
      (globalThis as any).Page = (cfg: Record<string, any>) => { pageConfigs[name] = cfg; };
      require(pagePath);
      (globalThis as any).Page = prevPage;
    }
  }

  async function bootApp() {
    const appPath = resolve(MINI_ROOT, 'app.js');
    delete require.cache[appPath];
    const prevWx = (globalThis as any).wx;
    const prevApp = (globalThis as any).App;
    (globalThis as any).wx = wx;
    (globalThis as any).App = (cfg: any) => { appInstance = cfg; };
    require(appPath);
    (globalThis as any).App = prevApp;
    (globalThis as any).getApp = () => appInstance;
    (globalThis as any).Page = (cfg: Record<string, any>) => { pageConfigs.__last = cfg; };
    await appInstance.onLaunch();
    await appInstance.ready;
    loadPages();
    void prevWx;
    return appInstance;
  }

  function page(name: string) {
    const cfg = pageConfigs[name];
    const instance: Record<string, any> = {
      data: JSON.parse(JSON.stringify(cfg.data || {})),
      setData(patch: Record<string, any>, cb?: () => void) {
        Object.assign(this.data, patch);
        if (cb) cb();
      }
    };
    Object.assign(instance, cfg);
    return instance;
  }

  return {
    wx, store, outbound, clipboardWrites, toasts, modals, pageConfigs,
    baseUrl, bootApp, page, respond,
    get app() { return appInstance; },
    getPageConfig(name: string) { return pageConfigs[name]; }
  };
}
