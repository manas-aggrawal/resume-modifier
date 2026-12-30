chrome.runtime.onInstalled.addListener(() => chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }));
// A job opened in a new tab from another job's page is most likely the same job; the panel still asks.
chrome.tabs.onCreated.addListener(async (t) => { if (!t.openerTabId || !/^https?:/.test(t.pendingUrl || t.url || '')) return; /* an empty new tab starts fresh */ const k = `job${t.openerTabId}`, v = (await chrome.storage.session.get(k))[k]; if (v) chrome.storage.session.set({ [`job${t.id}`]: v }); });
chrome.tabs.onRemoved.addListener((id) => chrome.storage.session.remove(`job${id}`));
