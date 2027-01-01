const app = getApp()

Page({
  data: {
    caseId: '',
    tone: 1,
    caseInfo: {},
    text: '',
    ticket: null,
    ticketMode: '',
    saving: false
  },
  async onLoad(options) {
    await app.ready
    const caseId = options.caseId || (app.paybuddy.currentCase() && app.paybuddy.currentCase().case_id)
    const tone = Number(options.tone !== undefined ? options.tone : app.globalData.selectedTone)
    if (caseId) app.paybuddy.setCurrentCase(caseId)
    const pb = app.paybuddy
    const rec = pb.currentCase()
    if (!rec) return
    const d = await pb.getDecision(rec.case_id)
    const variant = d.tones[tone] || d.tones[1]
    const map = {}
    ;(rec.fields || []).forEach((f) => { map[f.key] = f.value })
    this.setData({
      caseId: rec.case_id,
      tone: variant ? variant.tone_level : 1,
      caseInfo: {
        client: map.client || '',
        amount: map.amount || '',
        delivery: map.delivery || ''
      },
      text: variant ? variant.text : ''
    })
    // 唯一文案出口：ClipboardPort.writeText
    if (variant) pb.runtime.clipboard.writeText(variant.text)
  },
  copyText() {
    if (this.data.text) app.paybuddy.runtime.clipboard.writeText(this.data.text)
  },
  async saveTicket() {
    if (this.data.saving) return
    this.setData({ saving: true })
    try {
      const ticket = await app.paybuddy.createTicket(this.data.caseId)
      this.setData({ ticket, ticketMode: ticket.mode || 'dev_placeholder' })
      if (ticket.mode === 'dev_placeholder') {
        wx.showToast({ title: '开发占位收款单，待商户号配置', icon: 'none' })
      } else {
        app.paybuddy.runtime.paymentTicket.saveToAlbum(ticket)
      }
    } catch (e) {
      wx.showToast({ title: '收款单生成失败，请重试', icon: 'none' })
    } finally {
      this.setData({ saving: false })
    }
  },
  async markSent() {
    await app.paybuddy.emit(this.data.caseId, this.data.tone)
    app.globalData.statusLog.unshift({ state: '已发出', at: new Date().toISOString() })
    wx.showToast({ title: '已记「已发出」', icon: 'none' })
    setTimeout(() => wx.navigateTo({ url: `/pages/status/status?caseId=${this.data.caseId}` }), 700)
  }
})
