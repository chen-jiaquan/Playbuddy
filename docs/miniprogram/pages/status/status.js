const data = require('../../utils/data.js')

Page({
  data: {
    brokenLinks: data.brokenLinks
  },
  handleLink(e) {
    const item = this.data.brokenLinks[e.currentTarget.dataset.index]
    wx.showToast({ title: '原型：' + item.action, icon: 'none' })
  }
})
