const app = getApp()

const STEPS = ['待判断', '已生成', '已发出', '已承诺', '闭环']
const STEP_INDEX = { '待判断': 0, '已生成': 1, '已发出': 2, '已承诺': 3, '闭环': 4 }

Page({
  data: {
    caseId: '',
    caseInfo: null,
    cases: [],
    steps: [],
    state: {},
    brokenLinks: [],
    promiseInputOpen: false,
    promiseDate: '',
    closedCount: 0
  },
  async onLoad(options) {
    await app.ready
    if (options && options.caseId) app.paybuddy.setCurrentCase(options.caseId)
    await this.refresh()
  },
  async onShow() {
    if (app.paybuddy) await this.refresh()
  },
  async refresh() {
    const pb = app.paybuddy
    await pb.loadLocalState()
    const rec = pb.currentCase()
    const state = rec ? pb.getState(rec.case_id) : {
      state: '待判断', emitted_at: null, promised_date_exact: null,
      result_code: null, closed_at: null, broken_links: [], projection_eligible: false
    }
    const active = STEP_INDEX[state.state] || 0
    const steps = STEPS.map((label, i) => ({
      label,
      done: i <= active,
      current: i === active,
      sub: label === '已承诺' ? '钉具体日期' : ''
    }))
    const fieldOf = (key) => {
      const f = rec && (rec.fields || []).find((x) => x.key === key)
      return f ? f.value : ''
    }
    this.setData({
      caseId: rec ? rec.case_id : '',
      caseInfo: rec ? { client: fieldOf('client'), amount: fieldOf('amount') } : null,
      cases: pb.listCases().map((c) => {
        const f = (c.fields || []).find((x) => x.key === 'client')
        return { case_id: c.case_id, label: f ? f.value : '未命名客户' }
      }),
      steps,
      state,
      brokenLinks: pb.getBrokenLinks(),
      closedCount: pb.getLogs().filter((l) => l.result_code === 'paid' || l.result_code === 'unpaid_escalated').length
    })
  },
  selectCase(e) {
    app.paybuddy.setCurrentCase(e.detail.value)
    this.refresh()
  },
  openPromiseInput() {
    this.setData({ promiseInputOpen: true, promiseDate: '' })
  },
  onPromiseInput(e) {
    this.setData({ promiseDate: e.detail.value })
  },
  async confirmPromise() {
    try {
      await app.paybuddy.recordPromise(this.data.caseId, this.data.promiseDate.trim())
      this.setData({ promiseInputOpen: false, promiseDate: '' })
      wx.showToast({ title: '已钉具体日期', icon: 'none' })
      await this.refresh()
    } catch (e) {
      wx.showToast({ title: '请填写 YYYY-MM-DD 具体日期', icon: 'none' })
    }
  },
  async markPaid() {
    await app.paybuddy.recordResult(this.data.caseId, 'paid')
    wx.showToast({ title: '已记「已到账」', icon: 'none' })
    await this.refresh()
  },
  async markEscalated() {
    await app.paybuddy.recordResult(this.data.caseId, 'unpaid_escalated')
    wx.showToast({ title: '已记「承诺又拖 · 升档」', icon: 'none' })
    await this.refresh()
  },
  async markStillOpen() {
    await app.paybuddy.recordResult(this.data.caseId, 'still_open')
    wx.showToast({ title: '沉默仍视为未闭环', icon: 'none' })
    await this.refresh()
  },
  handleLink(e) {
    const item = this.data.brokenLinks[e.currentTarget.dataset.index]
    if (!item) return
    if (item.id === 'BL1' || item.id === 'BL3') {
      wx.navigateTo({ url: `/pages/decision/decision?caseId=${item.case_id}` })
    } else if (item.id === 'BL2') {
      app.paybuddy.setCurrentCase(item.case_id)
      this.setData({ caseId: item.case_id })
      this.openPromiseInput()
    }
  }
})
