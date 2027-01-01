// 小程序部署配置：提审前须将 API_BASE_URL 配为已在微信公众平台登记的 HTTPS 合法域名。
module.exports = {
  API_BASE_URL: 'https://api.paybuddy.example',
  PRIVACY_POLICY_URL: '', // P0-1 法务定稿后填入线上隐私政策地址
  COMPLAINT_CHANNEL: '待定稿（P0-1 填入邮箱或投诉入口）',
  SYNC_SERVER_PUBLIC_KEY: '' // G2 可选：KMS 恢复密钥托管公钥（base64 X25519），上线前注入
};
