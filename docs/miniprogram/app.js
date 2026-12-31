App({
  globalData: {
    // 原型态：单一演示案例，字段可在对账摘要页修改
    currentCase: null,
    selectedTone: 1,
    statusLog: []
  },
  onLaunch() {
    const data = require('./utils/data.js')
    this.globalData.currentCase = Object.assign({}, data.caseData)
  }
})
