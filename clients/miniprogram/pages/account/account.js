const app = getApp()
const config = require('../../utils/config.js')

const OPT_IN_TEXT = '是否匿名参与群体基准？开启后，仅在您已亲手发出且已闭环的笔数上，上传严格分桶、去标识化的匿名事件（不含称呼、精确金额、精确日期、原文与截图），用于滞后 30 天生成匿名统计；随时可在「账户」页关闭。当前为开发阶段，未开启匿名上传。'
const DELETE_TEXT = '注销将抹除服务器上的匿名身份与同意状态，且不可恢复；已生成的匿名事件无法按身份回溯。您设备本地的客户档案与文案不会被远程删除，请在注销前于「账户」页点击「一键清除本地数据」。确认注销？'

Page({
  data: {
    identityReady: false,
    contribute: false,
    cloudSync: false,
    privacyAccepted: false,
    rulesetVersion: '',
    syncDetailOpen: false,
    pairingCode: '',
    retentionDays: 90,
    deviceCount: 0,
    hasRecoveryBackup: false,
    recoveryKeyVisible: false,
    recoveryKey: '',
    restoreKeyInput: '',
    policyUrl: config.PRIVACY_POLICY_URL,
    complaintChannel: config.COMPLAINT_CHANNEL
  },
  async onShow() {
    await app.ready
    const pb = app.tuoda
    const consent = pb.getConsent()
    this.setData({
      identityReady: pb.isIdentityReady(),
      contribute: consent.opted_in === 1,
      cloudSync: consent.cloud_sync === 1,
      privacyAccepted: pb.privacyAccepted(),
      rulesetVersion: pb.getRulesetVersion(),
      hasRecoveryBackup: pb.hasLocalRecoveryKey()
    })
  },
  toggleContribute(e) {
    const next = Boolean(e.detail.value)
    if (!next) {
      this.applyConsent({ opted_in: 0 })
      return
    }
    wx.showModal({
      title: '匿名参与群体基准 · 单独同意',
      content: OPT_IN_TEXT,
      confirmText: '开启',
      cancelText: '暂不开启',
      success: (res) => {
        if (res.confirm) this.applyConsent({ opted_in: 1 })
        else this.setData({ contribute: false })
      }
    })
  },
  async applyConsent(patch) {
    try {
      const consent = await app.tuoda.setConsent(patch)
      this.setData({ contribute: consent.opted_in === 1, cloudSync: consent.cloud_sync === 1 })
      wx.showToast({ title: consent.opted_in ? '已加入匿名聚合' : '已退出匿名聚合', icon: 'none' })
    } catch {
      this.setData({ contribute: false })
      wx.showToast({ title: '同意状态保存失败', icon: 'none' })
    }
  },
  toggleSync() {
    const next = !this.data.cloudSync
    this.setData({ syncDetailOpen: next })
    this.applyConsent({ cloud_sync: next ? 1 : 0 })
  },
  async toggleSyncDetail() {
    if (!this.data.cloudSync) return
    const open = !this.data.syncDetailOpen
    this.setData({ syncDetailOpen: open })
    if (open) await this.loadSyncDetail()
  },
  async loadSyncDetail() {
    try {
      const pb = app.tuoda
      const [retentionDays, devices] = await Promise.all([pb.syncGetRetention(), pb.syncListDevices()])
      this.setData({ retentionDays, deviceCount: devices.length })
    } catch {
      wx.showToast({ title: '同步配置读取失败', icon: 'none' })
    }
  },
  async createPairingCode() {
    try {
      const res = await app.tuoda.syncPairingCode()
      this.setData({ pairingCode: res.pairing_code })
      wx.showModal({
        title: '设备配对码',
        content: `配对码 ${res.pairing_code}，10 分钟内有效且仅可使用一次；新设备配对后仅交换 X25519 公钥，密文密钥仍由你的恢复密钥派生。`,
        showCancel: false
      })
    } catch {
      wx.showToast({ title: '配对码生成失败', icon: 'none' })
    }
  },
  generateRecoveryKey() {
    wx.showModal({
      title: '生成恢复密钥',
      content: '将生成 32 字节恢复密钥，并以服务端公钥加密托管。请自行抄录并离线保管；服务端无法解密，遗失后无法恢复跨设备密文。是否继续？',
      confirmText: '生成',
      success: async (res) => {
        if (!res.confirm) return
        const serverPublicKey = config.SYNC_SERVER_PUBLIC_KEY
        if (!serverPublicKey) {
          wx.showToast({ title: '托管公钥未配置', icon: 'none' })
          return
        }
        try {
          const recoveryKey = await app.tuoda.syncGenerateRecoveryKey(serverPublicKey)
          wx.showModal({
            title: '请离线保存恢复密钥',
            content: recoveryKey,
            showCancel: false
          })
        } catch {
          wx.showToast({ title: '恢复密钥生成失败', icon: 'none' })
        }
      }
    })
  },
  async changeRetention(e) {
    const days = Number(e.detail.value)
    try {
      const retentionDays = await app.tuoda.syncSetRetention(days)
      this.setData({ retentionDays })
    } catch {
      wx.showToast({ title: '留存策略更新失败', icon: 'none' })
    }
  },
  async createRecoveryBackup() {
    wx.showModal({
      title: '生成恢复密钥并开启 E2EE 备份',
      content: '将生成 32 字节恢复密钥，本机四张加密表以该密钥加密后上传为不可读密文（与 uid 无关）。密钥只在本机展示，服务端无法解密；请抄录并离线保管，换机或重装时凭它恢复档案。是否继续？',
      confirmText: '生成并备份',
      success: async (res) => {
        if (!res.confirm) return
        try {
          const key = await app.tuoda.syncCreateRecoveryBackup()
          this.setData({ recoveryKey: key, recoveryKeyVisible: true, hasRecoveryBackup: true })
          wx.showToast({ title: '已生成并上传加密备份', icon: 'none' })
        } catch (e) {
          wx.showToast({ title: String(e && e.message || '备份失败').slice(0, 20), icon: 'none' })
        }
      }
    })
  },
  revealRecoveryKey() {
    // 仅显示本机已保存的恢复密钥，不重新生成
    const stored = app.tuoda.getLocalRecoveryKey()
    if (stored) this.setData({ recoveryKey: stored, recoveryKeyVisible: true })
    else wx.showToast({ title: '未找到本机恢复密钥', icon: 'none' })
  },
  copyRecoveryKey() {
    if (!this.data.recoveryKey) return
    app.tuoda.runtime.clipboard.writeText(this.data.recoveryKey)
    wx.showToast({ title: '恢复密钥已复制，请离线保管', icon: 'none' })
  },
  hideRecoveryKey() {
    this.setData({ recoveryKeyVisible: false, recoveryKey: '' })
  },
  onRestoreKeyInput(e) {
    this.setData({ restoreKeyInput: e.detail.value })
  },
  async restoreFromRecovery() {
    const key = String(this.data.restoreKeyInput || '').trim()
    if (!key) {
      wx.showToast({ title: '请先粘贴恢复密钥', icon: 'none' })
      return
    }
    try {
      const res = await app.tuoda.syncRestoreFromRecovery(key)
      this.setData({ hasRecoveryBackup: true, recoveryKeyVisible: false, recoveryKey: '', restoreKeyInput: '' })
      wx.showToast({ title: `已恢复 ${res.restored} 条本机档案`, icon: 'none' })
      wx.reLaunch({ url: '/pages/home/home' })
    } catch (e) {
      wx.showToast({ title: String(e && e.message || '恢复失败').slice(0, 20), icon: 'none' })
    }
  },
  deleteRecoveryBackup() {
    wx.showModal({
      title: '删除云端 E2EE 备份',
      content: '将删除该恢复密钥对应的全部云端密文，并清除本机恢复密钥；删除后无法再从云端恢复档案，是否继续？',
      confirmText: '确认删除',
      confirmColor: '#9B5B4E',
      success: async (res) => {
        if (!res.confirm) return
        try {
          const key = app.tuoda.getLocalRecoveryKey()
          if (key) await app.tuoda.syncDeleteRecoveryBackup(key)
          this.setData({ hasRecoveryBackup: false, recoveryKeyVisible: false, recoveryKey: '' })
          wx.showToast({ title: '云端备份已删除', icon: 'none' })
        } catch {
          wx.showToast({ title: '删除失败，请重试', icon: 'none' })
        }
      }
    })
  },
  openPrivacy() {
    const url = this.data.policyUrl
    if (url) {
      app.tuoda.runtime.clipboard.writeText(url)
      wx.showModal({
        title: '隐私政策',
        content: '隐私政策全文链接已复制到剪贴板，可在浏览器打开。上线前须由法务定稿主体信息与联系方式。',
        showCancel: false
      })
    } else {
      wx.showModal({
        title: '隐私政策',
        content: '本产品不读取聊天记录、不代发消息；客户称呼、精确金额、交付原文、精确日期、承诺原文与生成文案原文全部加密保存在本机。正式政策全文待 P0-1 法务定稿并发布。',
        showCancel: false
      })
    }
  },
  openComplaint() {
    wx.showModal({
      title: '投诉与权利行使',
      content: `投诉与权利行使渠道：${this.data.complaintChannel}。也可通过微信平台投诉；我们将在 15 日内反馈。`,
      showCancel: false
    })
  },
  purgeLocal() {
    wx.showModal({
      title: '一键清除本地数据',
      content: '将不可恢复地清除全部本机加密档案、决策日志、同意状态与规则缓存，且密钥同步销毁。是否继续？',
      confirmText: '确认清除',
      confirmColor: '#9B5B4E',
      success: async (res) => {
        if (!res.confirm) return
        await app.tuoda.purgeAll()
        app.globalData.currentCaseId = null
        wx.showToast({ title: '本机数据已清除', icon: 'none' })
        wx.reLaunch({ url: '/pages/home/home' })
      }
    })
  },
  deleteAccount() {
    wx.showModal({
      title: '注销账号须知',
      content: DELETE_TEXT,
      confirmText: '确认注销',
      confirmColor: '#9B5B4E',
      success: async (res) => {
        if (!res.confirm) return
        try {
          await app.tuoda.deleteAccount()
          await app.tuoda.purgeAll()
          app.globalData.currentCaseId = null
          wx.showModal({
            title: '注销申请已提交',
            content: '我们将在 15 个工作日内完成服务器身份与同意记录抹除；本机数据已同步清除。',
            showCancel: false
          })
        } catch {
          wx.showToast({ title: '注销失败，请稍后重试', icon: 'none' })
        }
      }
    })
  },
  goBack() {
    wx.navigateBack()
  }
})
