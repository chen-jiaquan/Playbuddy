const app = getApp()
const data = require('../../utils/data.js')

Page({
  data: {
    caseInfo: {},
    archives: data.archives
  },
  onShow() {
    this.setData({ caseInfo: app.globalData.currentCase })
  },
  chooseScreenshot() {
    // 小程序无法读取剪贴板图片，只能从相册选图
    wx.chooseMedia({
      count: 3,
      mediaType: ['image'],
      sourceType: ['album'],
      success: (res) => {
        app.globalData.currentCase.source = '聊天截图 OCR'
        wx.navigateTo({
          url: '/pages/summary/summary?source=image&count=' + res.tempFiles.length
        })
      },
      fail: () => {}
    })
  },
  pasteText() {
    wx.getClipboardData({
      success: (res) => {
        if (res.data && res.data.trim()) {
          app.globalData.currentCase.source = '粘贴文字解析'
          wx.navigateTo({ url: '/pages/summary/summary?source=text' })
        } else {
          wx.showToast({ title: '剪贴板里没有文字', icon: 'none' })
        }
      }
    })
  },
  quickEntry() {
    app.globalData.currentCase.source = '极简补录'
    wx.navigateTo({ url: '/pages/summary/summary?source=quick' })
  },
  goSummary() {
    wx.navigateTo({ url: '/pages/summary/summary?source=existing' })
  },
  openArchive() {
    wx.navigateTo({ url: '/pages/decision/decision?from=archive' })
  },
  goStatus() {
    wx.navigateTo({ url: '/pages/status/status' })
  },
  goCommunity() {
    wx.navigateTo({ url: '/pages/community/community' })
  },
  goAccount() {
    wx.navigateTo({ url: '/pages/account/account' })
  }
})
