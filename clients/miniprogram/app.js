const { createPaybuddyService } = require('./utils/service.js');
const config = require('./utils/config.js');

App({
  globalData: {
    currentCaseId: null,
    selectedTone: 1,
    statusLog: []
  },
  onLaunch() {
    this.tuoda = createPaybuddyService(wx, { baseUrl: config.API_BASE_URL });
    this.ready = this.tuoda.bootstrap().then((state) => {
      this.globalData.currentCaseId = state.privacyAccepted
        ? (this.tuoda.currentCase() ? this.tuoda.currentCase().case_id : null)
        : null;
      return state;
    }).catch((err) => {
      console.error('[tuoda] bootstrap 失败', err)
      return {
        identityReady: false,
        capabilities: this.tuoda.getCapabilities(),
        rulesetVersion: this.tuoda.getRulesetVersion(),
        privacyAccepted: this.tuoda.privacyAccepted()
      };
    });
  }
});
