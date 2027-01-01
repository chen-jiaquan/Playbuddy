const app = getApp()
const core = require('../../utils/paybuddy-core.js')

Page({
  data: {
    enabled: false,
    tab: 'rules',
    tabs: [
      { id: 'rules', label: '规则公示', gate: '匿名复核' },
      { id: 'patterns', label: '措辞经验', gate: '匿名复核' },
      { id: 'benchmark', label: '匿名基准', gate: 'G3 聚合' },
      { id: 'honor', label: '履约荣誉', gate: 'G3 正向' }
    ],
    items: [],
    adopted: {},
    publishing: false,
    pubText: '',
    hits: [],
    hitsText: ''
  },
  async onLoad() {
    await app.ready
    const enabled = Boolean(app.paybuddy.getCapabilities().community_enabled)
    this.setData({ enabled })
    if (enabled) await this.loadItems('rules')
  },
  async loadItems(tab) {
    try {
      const res = await app.paybuddy.fetchCommunity(tab)
      this.setData({ tab, items: res.items || [] })
    } catch (e) {
      wx.showToast({ title: '社区暂不可用', icon: 'none' })
    }
  },
  switchTab(e) {
    this.loadItems(e.currentTarget.dataset.tab)
  },
  async reportItem(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const item = this.data.items[idx]
    if (!item) return
    const itemType = this.data.tab === 'patterns' ? 'pattern' : 'rule'
    try {
      const res = await app.paybuddy.runtime.api.post('/v1/community/reports', {
        item_type: itemType, item_id: item.item_id || item.id || String(idx),
        reason: '匿名范式需人工复核（用户举报）'
      })
      if (res.status === 201) wx.showToast({ title: '已提交举报，进入复核队列', icon: 'none' })
    } catch (err) {
      wx.showToast({ title: '举报提交失败', icon: 'none' })
    }
  },
  async adoptRule(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const item = this.data.items[idx]
    if (!item) return
    const itemType = this.data.tab === 'patterns' ? 'pattern' : 'rule'
    try {
      await app.paybuddy.adoptCommunityItem(itemType, item.item_id || item.id || String(idx), item)
      const adopted = Object.assign({}, this.data.adopted)
      adopted[`${itemType}:${idx}`] = true
      this.setData({ adopted })
      wx.showToast({ title: '已采用（仅用户显式选择）', icon: 'none' })
    } catch (e) {
      wx.showToast({ title: '采用失败', icon: 'none' })
    }
  },
  openPublish() {
    this.setData({ publishing: true, pubText: '' })
    this.refresh('')
  },
  onPubInput(e) {
    this.refresh(e.detail.value)
  },
  refresh(text) {
    const result = core.checkRedline(text, core.DEFAULT_RULESET)
    this.setData({
      pubText: text,
      hits: result.hits,
      hitsText: result.hits.map((h) => h.name).join(' · ')
    })
  },
  async submitPub() {
    if (this.data.hits.length > 0) {
      wx.showToast({ title: '请先改写为匿名范式', icon: 'none' })
      return
    }
    try {
      const res = await app.paybuddy.runtime.api.post('/v1/community/submissions', {
        type: this.data.tab === 'patterns' ? 'pattern' : 'rule',
        body: this.data.pubText.trim()
      })
      if (res.data && res.data.status === 'rejected') {
        wx.showToast({ title: '服务端红线机检未通过', icon: 'none' })
        return
      }
      this.setData({ publishing: false })
      wx.showToast({ title: '通过机检，进入双人复核', icon: 'none' })
      await this.loadItems(this.data.tab)
    } catch (e) {
      wx.showToast({ title: '投稿失败', icon: 'none' })
    }
  }
})
