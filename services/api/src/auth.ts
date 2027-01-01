import { SignJWT, jwtVerify } from 'jose';
import { createHash, randomUUID } from 'node:crypto';
import { fail } from './errors.js';

export type Platform = 'wechat' | 'android' | 'ios' | 'harmonyos';
export interface AccessClaims { uid: string; platform: Platform; typ: 'access'; jti: string }
export interface UploadClaims { uid: string; typ: 'upload'; jti: string }
export interface AdminClaims { reviewer_ref: string; role: string; scopes: string[]; mfa: true }

export class AuthService {
  private readonly userKey: Uint8Array;
  private readonly adminKey: Uint8Array;

  constructor(jwtSecret: string, adminSecret = `${jwtSecret}:admin`) {
    this.userKey = new TextEncoder().encode(jwtSecret);
    this.adminKey = new TextEncoder().encode(adminSecret);
  }

  async issueTokens(uid: string, platform: Platform): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
    const access_token = await new SignJWT({ uid, platform, typ: 'access' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('tuoda-user').setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime('15m').sign(this.userKey);
    const refresh_token = await new SignJWT({ uid, platform, typ: 'refresh' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('tuoda-user').setIssuedAt()
      .setExpirationTime('30d').sign(this.userKey);
    return { access_token, refresh_token, expires_in: 900 };
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.userKey, { issuer: 'tuoda-user', algorithms: ['HS256'] });
      if (payload.typ !== 'access' || typeof payload.uid !== 'string' || typeof payload.platform !== 'string') {
        throw new Error('bad claims');
      }
      return { uid: payload.uid, platform: payload.platform as Platform, typ: 'access', jti: String(payload.jti ?? '') };
    } catch {
      return fail(401, 'UNAUTHORIZED', 'invalid or expired access token');
    }
  }

  async verifyRefresh(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.userKey, { issuer: 'tuoda-user', algorithms: ['HS256'] });
      if (payload.typ !== 'refresh' || typeof payload.uid !== 'string') throw new Error('bad claims');
      return { uid: payload.uid, platform: payload.platform as Platform, typ: 'access', jti: '' };
    } catch {
      return fail(401, 'UNAUTHORIZED', 'invalid or expired refresh token');
    }
  }

  /** 图片上传专用短时票据：仅用于 wx.uploadFile 无法透传自定义 Authorization 头的场景 */
  async issueUploadTicket(uid: string): Promise<{ upload_token: string; expires_in: number }> {
    const upload_token = await new SignJWT({ uid, typ: 'upload' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('tuoda-user').setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime('5m').sign(this.userKey);
    return { upload_token, expires_in: 300 };
  }

  async verifyUploadTicket(token: string): Promise<UploadClaims> {
    try {
      const { payload } = await jwtVerify(token, this.userKey, { issuer: 'tuoda-user', algorithms: ['HS256'] });
      if (payload.typ !== 'upload' || typeof payload.uid !== 'string') throw new Error('bad claims');
      return { uid: payload.uid, typ: 'upload', jti: String(payload.jti ?? '') };
    } catch {
      return fail(401, 'UNAUTHORIZED', 'invalid or expired upload ticket');
    }
  }

  async issueAdminToken(reviewerRef: string, role: string, scopes: string[]): Promise<string> {
    return new SignJWT({ reviewer_ref: reviewerRef, role, scopes, mfa: true })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('tuoda-admin').setIssuedAt()
      .setExpirationTime('15m').sign(this.adminKey);
  }

  async verifyAdmin(token: string): Promise<AdminClaims> {
    try {
      const { payload } = await jwtVerify(token, this.adminKey, { issuer: 'tuoda-admin', algorithms: ['HS256'] });
      if (payload.mfa !== true || typeof payload.reviewer_ref !== 'string' || !Array.isArray(payload.scopes)) {
        throw new Error('bad admin claims');
      }
      return {
        reviewer_ref: payload.reviewer_ref,
        role: String(payload.role ?? ''),
        scopes: payload.scopes.map(String),
        mfa: true
      };
    } catch {
      return fail(401, 'UNAUTHORIZED', 'invalid admin session');
    }
  }
}

/** 平台静默身份换取外部主体标识；微信生产环境通过 code2session，开发环境可确定性模拟 */
export async function resolveExternalSubject(
  platform: Platform,
  credential: unknown,
  env: NodeJS.ProcessEnv = process.env
): Promise<string> {
  if (typeof credential !== 'string' || credential.length < 8 || credential.length > 512) {
    return fail(400, 'VALIDATION_FAILED', 'invalid credential');
  }
  if (platform === 'wechat') {
    if (env.WECHAT_APPID && env.WECHAT_SECRET
      && !env.WECHAT_APPID.startsWith('dev_') && !env.WECHAT_SECRET.startsWith('dev_')) {
      const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${encodeURIComponent(env.WECHAT_APPID)}`
        + `&secret=${encodeURIComponent(env.WECHAT_SECRET)}&js_code=${encodeURIComponent(credential)}&grant_type=authorization_code`;
      const res = await fetch(url);
      const body = await res.json() as { openid?: string; errcode?: number };
      if (!body.openid) return fail(401, 'UNAUTHORIZED', 'wechat code2session failed');
      return body.openid;
    }
    return `wx-dev:${createHash('sha256').update(credential).digest('hex').slice(0, 32)}`;
  }
  if (platform === 'android' || platform === 'ios') {
    // 安装生成的随机匿名 UUID，不读 IMEI / Android ID / IDFA
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(credential)) {
      return fail(400, 'VALIDATION_FAILED', 'anonymous install UUID required');
    }
    return `${platform}:${credential.toLowerCase()}`;
  }
  // HarmonyOS AAID
  return `harmonyos:${createHash('sha256').update(credential).digest('hex').slice(0, 40)}`;
}
