'use strict';

console.log('[porphyrio] worker.js loaded');

chrome.runtime.onMessage.addListener(async (message, sender, senResponse)=>{
  console.log('[porphyrio] message received', message);

  // オリジナル画像を新規タブで開く
  if (message.action === 'openOriginalImage') {
    console.log('[porphyrio] opening original image in new tab:', message.url);
    chrome.tabs.create({
      url: message.url,
      active: false
    });
    return;
  }

  // 画像をダウンロード
  if (message.imageUrl) {
    let tabs = await chrome.tabs.query({currentWindow: true});
    chrome.downloads.download({
      saveAs: true,
      url: message.imageUrl
    }, (downloadId)=>{
      console.log('[porphyrio] downloadId', downloadId);
      if(downloadId == null) {
        const error = chrome.runtime.lastError;
        console.log('[porphyrio] download error', error);
      } else {
        console.log('[porphyrio] download source tab:', sender.tab);
        if(message.closeTab && tabs.length != 1 && sender.tab != null) {
          setTimeout(()=>{
            chrome.tabs.remove(sender.tab.id);
          }, 2000);
        }
      }
    });
  }
});