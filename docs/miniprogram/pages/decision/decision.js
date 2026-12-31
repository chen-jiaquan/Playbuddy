const app = getApp()
const data = require('../../utils/data.js')

Page({
  data: {
    caseInfo: {},
    decision: {},
    tones: data.tones,
    selectedTone: 1,
    currentTone: null
  },
  onShow() {
    const c = app.globalData.currentCase
    this.setData({
      caseInfo: c,
      decision: c.decision || data.caseData.decision,
      selectedTone: app.globalData.selectedTone
    }, () => this.syncTone())
  },
  syncTone() {
    this.setData({ currentTone: this.data.tones[this.data.selectedTone] })
  },
  selectTone(e) {
    const idx = e.currentTarget.dataset.index
    app.globalData.selectedTone = idx
    this.setData({ selectedTone: idx }, () => this.syncTone())
  },
  goDeliver() {
    wx.setClipboardData({
      data: this.data.currentTone.text,
      success: () => wx.navigateTo({ url: '/pages/deliver/deliver' })
    })
  },
  hold() {
    app.globalData.statusLog.unshift({ state: '先别催', at: '今天' })
    wx.showToast({ title: '已记为「再等 3 天」', icon: 'none' })
    setTimeout(() => wx.navigateBack(), 700)
  }
})
