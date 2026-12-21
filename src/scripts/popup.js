'use strict';

document.getElementById('open-history').addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('history.html') });
  window.close();
});
