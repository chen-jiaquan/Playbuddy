const app = getApp()

const SOURCE_LABELS = {
  image_ocr: '聊天截图 OCR',
  text_paste: '粘贴文字解析',
  quick: '极简补录',
  archive: '老客户档案'
}

function fieldOf(fields, key) {
  const f = (fields || []).find((x) => x.key === key)
  return f ? f.value : ''
}

Page({
  data: {
    privacyAccepted: false,
    caseInfo: null,
    pendingCapture: null,
    archives: [],
    communityEnabled: false,
    rulesetVersion: ''
  },
  async onShow() {
    await app.ready
    const pb = app.tuoda
    if (!pb.privacyAccepted()) {
      this.showPrivacyPrompt()
      return
    }
    await pb.loadLocalState()
    const current = pb.currentCase()
    const archives = pb.listCases()
      .filter((c) => !current || c.case_id !== current.case_id)
      .map((c) => ({
        case_id: c.case_id,
        client: fieldOf(c.fields, 'client') || '未命名客户',
        amount: fieldOf(c.fields, 'amount'),
        state: c.derived && c.derived.overdue_days != null ? `逾期 ${c.derived.overdue_days} 天` : '待核对',
        overdue: c.derived ? c.derived.overdue_days : 0
      }))
    this.setData({
      privacyAccepted: true,
      caseInfo: current ? {
        case_id: current.case_id,
        client: fieldOf(current.fields, 'client'),
        amount: fieldOf(current.fields, 'amount'),
        delivery: fieldOf(current.fields, 'delivery'),
        dueDate: fieldOf(current.fields, 'dueDate'),
        promise: fieldOf(current.fields, 'promise'),
        sourceLabel: SOURCE_LABELS[current.source_channel] || '本机录入',
        overdueDays: current.derived ? current.derived.overdue_days : 0
      } : null,
      pendingCapture: app.globalData.pendingParse || null,
      archives,
      communityEnabled: Boolean(pb.getCapabilities().community_enabled),
      rulesetVersion: pb.getRulesetVersion()
    })
  },
  showPrivacyPrompt() {
    wx.showModal({
      title: '开始前，先说清隐私边界',
      content: '我们只用您主动选择的一张截图或粘贴文字来判断「该不该催、用什么分寸催」。客户称呼、金额、交付原文、日期、承诺原文与文案原文全部加密保存在您的设备本地，不上传、不读取聊天记录、不代发消息。继续使用前请阅读《隐私政策》。',
      confirmText: '同意并继续',
      cancelText: '阅读完整政策',
      success: (res) => {
        if (res.confirm) {
          try {
            app.tuoda.acceptPrivacy()
            this.onShow()
          } catch (e) {
            console.error('[tuoda] 初始化本机加密存储失败', e)
            wx.showModal({ title: '本机加密初始化失败', content: String(e && e.message || e).slice(0, 160), showCancel: false })
          }
        } else {
          const url = require('../../utils/config.js').PRIVACY_POLICY_URL
          if (url) {
            app.tuoda.runtime.clipboard.writeText(url)
            wx.showToast({ title: '政策链接已复制，阅读后可同意继续', icon: 'none' })
          } else {
            wx.showToast({ title: '隐私政策待 P0-1 定稿发布', icon: 'none' })
          }
        }
      }
    })
  },
  async startFrom(sourceChannel, filePath, text) {
    if (!app.tuoda.privacyAccepted()) {
      console.warn('[tuoda] 未同意隐私边界，重新弹出确认', sourceChannel)
      this.showPrivacyPrompt()
      return
    }
    let stage = 'bootstrap'
    try {
      const pb = app.tuoda
      stage = 'newCase'
      await pb.newCase(sourceChannel, [])
      let parsed
      if (sourceChannel === 'image_ocr') { stage = 'parseImage'; parsed = await pb.parseImage(filePath) }
      else if (sourceChannel === 'text_paste') { stage = 'parseText'; parsed = await pb.parseText(text) }
      else { stage = 'parseQuick'; parsed = pb.parseQuick({}) }
      stage = 'pendingParse'
      const rec = pb.currentCase()
      app.globalData.pendingParse = {
        caseId: rec.case_id,
        source: sourceChannel,
        fields: parsed.capture.fields,
        lowConf: parsed.capture.low_conf_fields,
        rulesetVersion: parsed.ruleset_version
      }
      stage = 'navigate'
      wx.navigateTo({ url: `/pages/summary/summary?caseId=${rec.case_id}&source=${sourceChannel}` })
    } catch (e) {
      console.error('[tuoda] 录入失败', sourceChannel, stage, e)
      const msg = String(e && e.message || e)
      if (/PARSE_FAILED|NETWORK|timeout/i.test(msg)) {
        wx.showModal({
          title: '解析暂不可用',
          content: '为保证隐私，截图不会留在服务器。您可以改用「粘贴聊天文字」或「极简补录」，继续完成判断。',
          confirmText: '粘贴文字',
          cancelText: '极简补录',
          success: (r) => r.confirm ? this.pasteText() : this.quickEntry()
        })
      } else if (wx.getAccountInfoSync && wx.getAccountInfoSync().miniProgram.envVersion === 'develop') {
        wx.showModal({ title: `录入失败 · ${stage}`, content: msg.slice(0, 160), showCancel: false })
      } else {
        wx.showToast({ title: '录入失败，请重试', icon: 'none' })
      }
    }
  },
  chooseScreenshot() {
    return app.tuoda.runtime.capture.fromScreenshot()
      .then((file) => this.startFrom('image_ocr', file.tempFilePath, ''))
      .catch(() => {})
  },
  pasteText() {
    return app.tuoda.runtime.capture.fromClipboardText()
      .then((text) => {
        if (!text || !text.trim()) {
          wx.showToast({ title: '剪贴板里没有文字', icon: 'none' })
          return
        }
        return this.startFrom('text_paste', '', text)
      })
      .catch(() => wx.showToast({ title: '读取剪贴板失败', icon: 'none' }))
  },
  quickEntry() {
    this.startFrom('quick', '', '')
  },
  goSummary() {
    const c = app.tuoda.currentCase()
    if (c) wx.navigateTo({ url: `/pages/summary/summary?caseId=${c.case_id}&source=existing` })
    else this.quickEntry()
  },
  openArchive(e) {
    const caseId = e.currentTarget.dataset.caseId
    app.tuoda.setCurrentCase(caseId)
    wx.navigateTo({ url: `/pages/decision/decision?caseId=${caseId}` })
  },
  goStatus() {
    wx.navigateTo({ url: '/pages/status/status' })
  },
  goCommunity() {
    if (!this.data.communityEnabled) {
      wx.showToast({ title: '同行圈子将在 G2 后开放', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/community/community' })
  },
  goAccount() {
    wx.navigateTo({ url: '/pages/account/account' })
  }
})
