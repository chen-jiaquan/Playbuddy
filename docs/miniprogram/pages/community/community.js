const BAD = '林老师欠我 8600，9月12日到期，我发了他那张「这周走完流程」的聊天截图，最后催回来了'
const GOOD = '逾期 7 天先发轻提醒，只确认流程进度并附收款单；对「走流程」类卡点，关系成本约 1 分（满分 5 分）'

function check(text) {
  const hits = []
  const s = text.replace(/关系成本\s*\d\s*\/\s*\d/g, '')
  if (/老师|总|工作室|公司|科技|客户名/.test(s)) hits.push('客户称呼/公司名')
  if (/¥\s*\d|\d+\s*[元块万]|\d{3,}/.test(s)) hits.push('精确金额')
  if (/\d{1,2}\s*月\s*\d{1,2}\s*日|\d{1,2}\/\d{1,2}/.test(s)) hits.push('精确日期')
  if (/截图|聊天记录|发票/.test(text)) hits.push('聊天/发票截图或原文')
  if (/品牌视觉方案/.test(text)) hits.push('可反推的具体项目')
  return hits
}

Page({
  data: {
    tab: 'rules',
    tabs: [
      { id: 'rules', label: '规则公示', gate: 'G2 后开放' },
      { id: 'patterns', label: '措辞经验', gate: 'G2 后开放' },
      { id: 'benchmark', label: '匿名基准', gate: 'G3 后开放' },
      { id: 'honor', label: '履约荣誉', gate: 'G3 后开放' }
    ],
    rules: [
      { text: '账期只写具体日期，不写「月底」「下周」', note: '少一次模糊，就少一次不好意思开口', n: 38 },
      { text: '改稿超过 2 轮，先补确认再继续交付', note: '把边界放在交付前，而不是催款时', n: 29 },
      { text: '逾期 7 天发第一次轻提醒，文案里不出现「催」字', note: '确认进度而非索要，关系成本最低', n: 24 },
      { text: '每次约定都钉具体日期，不收「尽快」', note: '没日期的承诺，等于没闭环', n: 17 }
    ],
    patterns: [
      { blocker: '对方说「走流程」', tone: '轻提醒 / 事务重申', text: '「怕您那边流程卡着没看到，跟您确认一下进度；我把收款单一起发您，方便时直接扫就行。」', feel: '把催促包装成进度确认 + 递付款入口', n: 21, replies: 3 },
      { blocker: '对方说「最近忙」', tone: '轻提醒', text: '「理解，不急～ 方便的话帮我看一眼大概哪天能走完，我这边好安排收尾。」', feel: '先接住，再顺势钉一个具体日期', n: 16, replies: 2 },
      { blocker: '承诺又拖', tone: '事务重申', text: '「咱们对齐过两次时间了，我这边项目也要收尾；如果卡在哪个环节，直接告诉我，我配合处理。」', feel: '摆事实、给台阶、不追责', n: 9, replies: 3 }
    ],
    adopted: {},
    publishing: false,
    pubText: BAD,
    hits: [],
    hitsText: ''
  },
  onLoad() {
    this.refresh(BAD)
  },
  switchTab(e) {
    this.setData({ tab: e.currentTarget.dataset.tab })
  },
  adoptRule(e) {
    const idx = e.currentTarget.dataset.index
    const adopted = Object.assign({}, this.data.adopted)
    adopted[idx] = !adopted[idx]
    this.setData({ adopted })
    wx.showToast({ title: adopted[idx] ? '已采用' : '已取消', icon: 'none' })
  },
  openPublish() {
    this.setData({ publishing: true })
    this.refresh(this.data.pubText)
  },
  onPubInput(e) {
    this.refresh(e.detail.value)
  },
  refresh(text) {
    const hits = check(text)
    this.setData({ pubText: text, hits, hitsText: hits.join(' · ') })
  },
  rewrite() {
    this.refresh(GOOD)
    wx.showToast({ title: '已改写为匿名范式', icon: 'none' })
  },
  submitPub() {
    if (this.data.hits.length) {
      wx.showToast({ title: '请先改写为匿名范式', icon: 'none' })
      return
    }
    this.setData({ publishing: false })
    wx.showToast({ title: '通过机检，进入人工复核', icon: 'none' })
  }
})
