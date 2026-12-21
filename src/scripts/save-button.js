'use strict';

console.log('[porphyrio] save-button.js loaded');

const style = `.porphyrio {
  position: fixed;
  top: 0px;
  width: 100%;
  height: 40px;
  background-color: #00000000;
}
.porphyrio:hover {
  background-color: #0000006F;
}
.porphyrio .controls {
  display: none;
  text-align: center;
}
.porphyrio:hover .controls {
  display: block;
}
.porphyrio .controls {
  button {
    padding: 2px 16px;
    font-size: 16px;
    font-family: Roboto;
    border-radius: 8px;
    border-style: none;
    margin: 8px;
    color: #292A60;
    background-color: #C0C1FF;
  }
  button:hover {
    background-color: #E1E0FF;
  }
  button:active {
    /* background-color: #A0A3FE; */
    box-shadow: 2px 2px 5px #A0A3FE;
  }
  button.clicked {
    background-color: #CC9EB8;
  }
  button[hidden] {
    display: none;
  }
}
`;

// 表示中の画像の ID（https://pbs.twimg.com/media/{id}?format=jpg&name=orig）
const mediaId = (location.pathname.match(/^\/media\/([^/.]+)/) || [])[1];

// 画像の状態: loading → unsaved / saving / saved、元ポストが分からない場合は unavailable
let state = 'loading';

let saveButton = null;
let checkbox = null;

const setState = (next) => {
  state = next;
  if (!saveButton) {
    return;
  }
  saveButton.hidden = state === 'unavailable';
  saveButton.disabled = state !== 'unsaved';
  saveButton.textContent = state === 'saved' ? 'SAVED' : state === 'saving' ? 'SAVING' : 'SAVE';
  saveButton.classList.toggle('clicked', state === 'saving' || state === 'saved');
};

const saveImage = async () => {
  // 保存済み・保存中・元ポスト不明の画像は保存しない
  if (state !== 'unsaved') {
    console.log('[porphyrio] skip saving, state:', state);
    return;
  }
  setState('saving');

  const img = document.querySelector('img');
  const imageUrl = img.getAttribute('src');
  console.log('[porphyrio] saving image:', imageUrl);
  const result = await chrome.runtime.sendMessage({
    action: 'saveImage',
    imageUrl: imageUrl,
    closeTab: checkbox.checked
  });
  console.log('[porphyrio] save result:', result);
  if (!result || !result.ok) {
    setState(result && result.reason === 'saved' ? 'saved' : result && result.reason === 'no-context' ? 'unavailable' : 'unsaved');
  }
};

// 保存の完了・失敗の通知
chrome.runtime.onMessage.addListener((message) => {
  if (message.mediaId !== mediaId) {
    return;
  }
  if (message.action === 'imageSaved') {
    setState('saved');
  } else if (message.action === 'imageSaveFailed') {
    setState('unsaved');
  }
});

const addSaveButton = ()=>{
  const styleElement = document.createElement('style');
  styleElement.textContent = style;
  document.head.append(styleElement);

  const container = document.createElement('div');
  container.classList.add('porphyrio');

  const controls = container.appendChild(document.createElement('div'));
  controls.classList.add('controls');

  checkbox = controls.appendChild(document.createElement('input'));
  checkbox.setAttribute('type', 'checkbox');
  checkbox.checked = true;

  saveButton = controls.appendChild(document.createElement('button'));
  saveButton.setAttribute('type', 'button');
  saveButton.addEventListener('click', (ev)=>{
    ev.preventDefault();
    saveImage();
  });
  setState(state);

  const closeButton = controls.appendChild(document.createElement('button'));
  closeButton.setAttribute('type', 'button');
  closeButton.textContent = 'CLOSE';
  closeButton.addEventListener('click', (ev)=>{
    window.close();
  });

  document.body.append(container);
  console.log('[porphyrio] save button added');

  document.body.addEventListener('dblclick', (ev)=>{
    ev.preventDefault();
    if(ev.button == 0) {
      saveImage();
    }
  })
}

const loadStatus = async () => {
  if (!mediaId) {
    setState('unavailable');
    return;
  }
  const status = await chrome.runtime.sendMessage({ action: 'getImageStatus', mediaId });
  console.log('[porphyrio] image status:', status);
  if (status.saved) {
    setState('saved');
  } else if (status.saving) {
    setState('saving');
  } else if (!status.hasContext) {
    setState('unavailable');
  } else {
    setState('unsaved');
  }
};

addSaveButton();
loadStatus();
