// 小程序部署配置：提审前须将 PROD_API_BASE_URL 配为已在微信公众平台登记的 HTTPS 合法域名。
// 开发态（微信开发者工具 envVersion=develop）默认指向本机一键 Docker 调试入口；
// 真机调试或覆盖 DEBUG_HTTP_PORT 时，可在开发者工具 Console 执行：
//   wx.setStorageSync('tuoda.dev.apiBaseUrl', 'http://192.168.1.10:18081')
// 无需修改本文件即可切换调试后端地址。
const DEV_API_BASE_URL = 'http://127.0.0.1:18081';
const PROD_API_BASE_URL = 'https://api.tuoda.example';

function resolveApiBaseUrl() {
  if (typeof wx !== 'undefined' && typeof wx.getAccountInfoSync === 'function') {
    try {
      if (wx.getAccountInfoSync().miniProgram.envVersion === 'develop') {
        return (typeof wx.getStorageSync === 'function' && wx.getStorageSync('tuoda.dev.apiBaseUrl')) || DEV_API_BASE_URL;
      }
    } catch { /* 非小程序运行环境，回退线上配置 */ }
  }
  return PROD_API_BASE_URL;
}

module.exports = {
  API_BASE_URL: resolveApiBaseUrl(),
  DEV_API_BASE_URL,
  PRIVACY_POLICY_URL: '', // P0-1 法务定稿后填入线上隐私政策地址
  COMPLAINT_CHANNEL: '待定稿（P0-1 填入邮箱或投诉入口）',
  SYNC_SERVER_PUBLIC_KEY: '' // G2 可选：KMS 恢复密钥托管公钥（base64 X25519），上线前注入
};
