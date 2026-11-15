'use strict';

chrome.runtime.onMessage.addListener(async (message, sender, senResponse)=>{
  console.log('message', message);

  let tabs = await chrome.tabs.query({currentWindow: true});
  chrome.downloads.download({
    saveAs: true,
    url: message.imageUrl
  }, (downloadId)=>{
    console.log('downloadId', downloadId);
    if(downloadId == null) {
      const error = chrome.runtime.lastError;
      console.log('error', error);
    } else {
      console.log(sender.tab);
      if(message.closeTab && tabs.length != 1 && sender.tab != null) {
        chrome.tabs.remove(sender.tab.id);
      }
    }
  });
});