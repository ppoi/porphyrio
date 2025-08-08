'use strict';

chrome.runtime.onMessage.addListener((message, sender, senResponse)=>{
  console.log('message', message);
  chrome.downloads.download({
    saveAs: true,
    url: message.imageUrl
  }, (downloadId)=>{
    console.log('downloadId', downloadId);
    if(downloadId == null) {
      const error = chrome.runtime.lastError;
      console.log('error', error);
    }
    senResponse(downloadId);
  });
});