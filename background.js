// The extension view: clicking the extension icon opens the bot in Chrome's side panel (right side
// of the window, next to the page you are on). It never opens a full tab: the "⤢" button on the bot does that.
const hasPanel = !!(chrome.sidePanel && chrome.sidePanel.setPanelBehavior);
const setup = () => { if (hasPanel) chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {}); };
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
setup();

// Backup: if Chrome did not take the setting above, the icon click still opens the side panel.
chrome.action.onClicked.addListener((tab) => {
  if (hasPanel) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
});
