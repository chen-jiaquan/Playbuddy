const app = getApp()
const data = require('../../utils/data.js')

Page({
  data: {
    caseInfo: {},
    text: ''
  },
  onShow() {
    const c = app.globalData.currentCase
    const tone = data.tones[app.globalData.selectedTone] || data.tones[1]
    this.setData({
      caseInfo: c,
      text: tone.text.replace('林老师', c.client || '林老师')
    })
  },
  copyText() {
    wx.setClipboardData({ data: this.data.text })
  },
  saveTicket() {
    wx.showToast({ title: '原型：收款单已备好', icon: 'none' })
  },
  markSent() {
    app.globalData.statusLog.unshift({ state: '已发出', at: '今天' })
    wx.showToast({ title: '已记「已发出」', icon: 'none' })
    setTimeout(() => wx.navigateTo({ url: '/pages/status/status' }), 700)
  }
})
