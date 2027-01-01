const { createPaybuddyService } = require('./utils/service.js');
const config = require('./utils/config.js');

App({
  globalData: {
    currentCaseId: null,
    selectedTone: 1,
    statusLog: []
  },
  onLaunch() {
    this.paybuddy = createPaybuddyService(wx, { baseUrl: config.API_BASE_URL });
    this.ready = this.paybuddy.bootstrap().then((state) => {
      this.globalData.currentCaseId = state.privacyAccepted
        ? (this.paybuddy.currentCase() ? this.paybuddy.currentCase().case_id : null)
        : null;
      return state;
    }).catch(() => ({
      identityReady: false,
      capabilities: this.paybuddy.getCapabilities(),
      rulesetVersion: this.paybuddy.getRulesetVersion(),
      privacyAccepted: this.paybuddy.privacyAccepted()
    }));
  }
});
