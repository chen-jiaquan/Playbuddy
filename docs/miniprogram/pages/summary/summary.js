const app = getApp()
const core = require('../../utils/paybuddy-core.js')

const SOURCE_LABELS = {
  image_ocr: '聊天截图 OCR',
  text_paste: '粘贴文字解析',
  quick: '极简补录',
  archive: '老客户档案',
  payment_link: '收款单补录'
}

Page({
  data: {
    caseId: '',
    sourceLabel: '',
    fields: [],
    lowCount: 0,
    editCount: 0
  },
  async onLoad(options) {
    await app.ready
    const pb = app.paybuddy
    const caseId = options.caseId || (pb.currentCase() && pb.currentCase().case_id)
    const rec = pb.listCases().find((c) => c.case_id === caseId) || pb.currentCase()
    if (!rec) {
      wx.showToast({ title: '请先录入一笔情况', icon: 'none' })
      return
    }
    const pending = app.globalData.pendingParse
    const sourceFields = pending && pending.caseId === rec.case_id
      ? pending.fields
      : rec.fields
    const capture = core.validateCapture(
      sourceFields.map((f) => ({ key: f.key, value: f.value, confidence: f.confidence, user_confirmed: f.user_confirmed })),
      rec.source_channel,
      core.DEFAULT_RULESET
    )
    const threshold = core.DEFAULT_RULESET.fields.low_confidence_threshold
    const fields = capture.fields.map((f) => {
      const conf = f.user_confirmed ? 0 : f.confidence
      const low = conf > 0 && conf < threshold
      return {
        key: f.key,
        label: f.label,
        value: f.value,
        confidence: conf,
        edited: Boolean(f.user_confirmed),
        low,
        confText: conf > 0 ? Math.round(conf * 100) + '% 把握' : (f.user_confirmed ? '已核对' : '手工填写')
      }
    })
    this.setData({
      caseId: rec.case_id,
      sourceLabel: SOURCE_LABELS[rec.source_channel] || '本机录入',
      fields,
      lowCount: fields.filter((f) => f.low).length,
      editCount: 0
    })
    app.globalData.pendingParse = null
  },
  onFieldInput(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const fields = this.data.fields.slice()
    const value = e.detail.value
    if (fields[idx].value === value) return
    // 用户编辑即视为已核对，conf=0；修改率写入 local_decision_log.summary_edit_count
    fields[idx].value = value
    fields[idx].confidence = 0
    fields[idx].edited = true
    fields[idx].low = false
    fields[idx].confText = '已核对'
    this.setData({
      fields,
      lowCount: fields.filter((f) => f.low).length,
      editCount: this.data.editCount + 1
    })
  },
  async confirm() {
    const fields = this.data.fields.map((f) => ({
      key: f.key,
      value: (f.value || '').trim(),
      confidence: f.confidence,
      user_confirmed: f.edited || f.confidence === 0
    }))
    const check = core.validateCapture(fields, app.paybuddy.currentCase().source_channel, core.DEFAULT_RULESET)
    if (!check.valid) {
      wx.showToast({ title: '至少填客户和金额', icon: 'none' })
      return
    }
    try {
      await app.paybuddy.confirmSummary(this.data.caseId, fields, this.data.editCount)
      wx.navigateTo({ url: `/pages/decision/decision?caseId=${this.data.caseId}` })
    } catch (e) {
      wx.showToast({ title: String(e && e.message || e).slice(0, 30), icon: 'none' })
    }
  },
  goBack() {
    wx.navigateBack()
  }
})
