const app = getApp()

const RELATION_OPTIONS = [
  { tier: 'low', label: '偏紧', cap: 0 },
  { tier: 'mid', label: '中上', cap: 1 },
  { tier: 'high', label: '充足', cap: 2 }
]

Page({
  data: {
    caseId: '',
    caseInfo: {},
    decision: {},
    compare: [],
    tones: [],
    replies: [],
    selectedTone: 1,
    currentTone: null,
    overCap: false,
    relationTier: 'mid',
    relationOptions: RELATION_OPTIONS,
    provisional: true
  },
  async onLoad(options) {
    await app.ready
    const caseId = options.caseId || (app.paybuddy.currentCase() && app.paybuddy.currentCase().case_id)
    if (caseId) app.paybuddy.setCurrentCase(caseId)
    this.setData({ caseId })
    await this.refresh()
  },
  async refresh() {
    const pb = app.paybuddy
    const rec = pb.currentCase()
    if (!rec) {
      wx.showToast({ title: '请先核对一笔情况', icon: 'none' })
      return
    }
    try {
      const d = await pb.getDecision(rec.case_id)
      const clientField = (rec.fields || []).find((f) => f.key === 'client')
      const tones = d.tones.map((t) => ({
        id: t.tone_level,
        name: t.name,
        tag: t.tag,
        cost: `${t.relation_cost}/5`,
        text: t.text,
        feel: t.feel,
        over_cap: t.over_cap
      }))
      let selected = app.globalData.selectedTone
      if (selected < 0 || selected >= tones.length || selected > d.tone_cap) selected = Math.min(d.tone_cap, 1)
      const profile = pb.getClientProfile()
      this.setData({
        caseId: rec.case_id,
        caseInfo: {
          client: clientField ? clientField.value : '',
          toneCap: d.tone_cap,
          relationCapitalHint: d.relation_capital_hint
        },
        decision: {
          recommend: d.recommend_timing,
          recommendTitle: d.recommend_timing === 'wait3' ? '建议：再等 3 天' : '建议：现在催',
          reason: d.reason,
          evidence: d.evidence,
          n: d.n,
          tone_cap: d.tone_cap,
          over_cap_warning: d.over_cap_warning,
          ruleset_version: d.ruleset_version,
          baseline_ref: d.baseline_ref,
          sample_note: d.sample_note
        },
        compare: d.compare.map((c) => ({
          choice: c.choice,
          range: c.range_text,
          cost: c.cost_text,
          n: c.n,
          picked: c.choice === d.recommend_timing,
          provisional: c.provisional
        })),
        tones,
        replies: d.replies,
        selectedTone: selected,
        relationTier: profile.relation_capital_tier,
        provisional: d.provisional
      }, () => this.syncTone())
    } catch (e) {
      wx.showToast({ title: String(e && e.message || e).slice(0, 30), icon: 'none' })
    }
  },
  syncTone() {
    const tone = this.data.tones[this.data.selectedTone] || null
    this.setData({
      currentTone: tone,
      overCap: Boolean(tone && tone.over_cap)
    })
  },
  selectTone(e) {
    const idx = Number(e.currentTarget.dataset.index)
    app.globalData.selectedTone = idx
    this.setData({ selectedTone: idx }, () => this.syncTone())
  },
  async setRelationTier(e) {
    const tier = e.currentTarget.dataset.tier
    await app.paybuddy.setClientProfile({ relation_capital_tier: tier })
    await this.refresh()
  },
  goDeliver() {
    if (!this.data.currentTone) return
    // 唯一文案出口：ClipboardPort.writeText
    app.paybuddy.runtime.clipboard.writeText(this.data.currentTone.text)
    wx.navigateTo({ url: `/pages/deliver/deliver?caseId=${this.data.caseId}&tone=${this.data.selectedTone}` })
  },
  async hold() {
    await app.paybuddy.applyStateEvent(this.data.caseId, { type: 'CONFIRM_SUMMARY' })
    app.globalData.statusLog.unshift({ state: '已生成未发', at: new Date().toISOString() })
    wx.showToast({ title: '已记为「已生成未发」', icon: 'none' })
    setTimeout(() => wx.navigateTo({ url: '/pages/status/status' }), 700)
  }
})
