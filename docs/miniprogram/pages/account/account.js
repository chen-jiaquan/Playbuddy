Page({
  data: {
    contribute: false,
    cloudSync: false
  },
  onLoad() {
    // 原型：静默登录仅示意，真实实现以 wx.login 换 openid
    wx.login({
      success: () => {}
    })
  },
  toggleContribute(e) {
    this.setData({ contribute: e.detail.value })
    wx.showToast({ title: e.detail.value ? '已加入匿名聚合' : '已退出匿名聚合', icon: 'none' })
  },
  toggleSync() {
    const next = !this.data.cloudSync
    this.setData({ cloudSync: next })
    wx.showToast({ title: next ? '原型：模拟一键授权' : '已关闭跨设备同步与订阅', icon: 'none' })
  },
  goBack() {
    wx.navigateBack()
  }
})
