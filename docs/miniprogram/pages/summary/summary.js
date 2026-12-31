const app = getApp()

const LABELS = [
  { key: 'client', label: '客户' },
  { key: 'amount', label: '金额（元）' },
  { key: 'delivery', label: '交付内容' },
  { key: 'dueDate', label: '约定账期' },
  { key: 'promise', label: '对方承诺' },
  { key: 'blocker', label: '当前卡点' }
]

Page({
  data: {
    sourceLabel: '',
    fields: [],
    lowCount: 0
  },
  onLoad(options) {
    const c = app.globalData.currentCase
    const map = {
      image: '聊天截图 OCR',
      text: '粘贴文字解析',
      quick: '极简补录',
      existing: '已有对账摘要'
    }
    const source = options.source || 'existing'
    if (source === 'quick') {
      c.client = ''
      c.amount = ''
      c.delivery = ''
      c.dueDate = ''
      c.promise = ''
      c.blocker = ''
      c.confidence = { client: 0, amount: 0, delivery: 0, dueDate: 0, promise: 0, blocker: 0 }
    }
    const fields = LABELS.map((f) => {
      const conf = c.confidence[f.key] != null ? c.confidence[f.key] : 0
      return {
        key: f.key,
        label: f.label,
        value: c[f.key] || '',
        conf,
        confText: conf > 0 ? Math.round(conf * 100) + '% 把握' : '手工填写',
        low: conf > 0 && conf < 0.85
      }
    })
    this.setData({
      sourceLabel: map[source] || '已有对账摘要',
      fields,
      lowCount: fields.filter((x) => x.low).length
    })
  },
  onFieldInput(e) {
    const idx = e.currentTarget.dataset.index
    const fields = this.data.fields.slice()
    fields[idx].value = e.detail.value
    // 用户核对/修改后视为已确认，清除低把握标记
    fields[idx].low = false
    fields[idx].confText = '已核对'
    this.setData({
      fields,
      lowCount: fields.filter((x) => x.low).length
    })
  },
  confirm() {
    const fields = this.data.fields
    const missing = fields.filter((x) => x.key === 'client' || x.key === 'amount').some((x) => !x.value.trim())
    if (missing) {
      wx.showToast({ title: '至少填客户和金额', icon: 'none' })
      return
    }
    fields.forEach((f) => { app.globalData.currentCase[f.key] = f.value })
    wx.navigateTo({ url: '/pages/decision/decision' })
  },
  goBack() {
    wx.navigateBack()
  }
})
