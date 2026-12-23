'use strict';

console.log('[porphyrio] save-button.js loaded');

// Material Symbols Outlined (FILL 0, wght 400, GRAD 0, opsz 24), viewBox "0 -960 960 960"
const ICONS = {
  libraryAdd: 'M520-400h80v-120h120v-80H600v-120h-80v120H400v80h120v120ZM320-240q-33 0-56.5-23.5T240-320v-480q0-33 23.5-56.5T320-880h480q33 0 56.5 23.5T880-800v480q0 33-23.5 56.5T800-240H320Zm0-80h480v-480H320v480ZM160-80q-33 0-56.5-23.5T80-160v-560h80v560h560v80H160Zm160-720v480-480Z',
  libraryAddCheck: 'm508-398 226-226-56-58-170 170-86-84-56 56 142 142ZM320-240q-33 0-56.5-23.5T240-320v-480q0-33 23.5-56.5T320-880h480q33 0 56.5 23.5T880-800v480q0 33-23.5 56.5T800-240H320Zm0-80h480v-480H320v480ZM160-80q-33 0-56.5-23.5T80-160v-560h80v560h560v80H160Zm160-720v480-480Z',
  close: 'm256-200-56-56 224-224-224-224 56-56 224 224 224-224 56 56-224 224 224 224-56 56-224-224-224 224Z',
};

const style = `.porphyrio-button {
  position: fixed;
  top: 16px;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 50%;
  color: #FFFFFF;
  background-color: rgba(0, 0, 0, 0.8);
  cursor: pointer;
}
.porphyrio-button:hover {
  background-color: rgba(48, 48, 48, 0.8);
}
.porphyrio-button:focus-visible {
  outline: 2px solid #FFFFFF;
  outline-offset: 2px;
}
.porphyrio-button[hidden] {
  display: none;
}
.porphyrio-button[aria-disabled="true"] {
  cursor: default;
  opacity: 0.6;
}
.porphyrio-button svg {
  width: 20px;
  height: 20px;
  fill: currentColor;
}
.porphyrio-save {
  left: 16px;
}
.porphyrio-close {
  right: 16px;
}
.porphyrio-message {
  position: fixed;
  top: 56px;
  left: 16px;
  z-index: 2147483647;
  box-sizing: border-box;
  max-width: min(420px, calc(100vw - 32px));
  padding: 12px 16px;
  border-radius: 8px;
  color: #FFFFFF;
  background-color: rgba(140, 29, 24, 0.95);
  font: 14px/1.6 Roboto, "Noto Sans JP", sans-serif;
  text-align: left;
  overflow-wrap: anywhere;
}
.porphyrio-message[hidden] {
  display: none;
}
`;

const SVG_NS = 'http://www.w3.org/2000/svg';

// 表示中の画像の ID（https://pbs.twimg.com/media/{id}?format=jpg&name=orig）
const mediaId = (location.pathname.match(/^\/media\/([^/.]+)/) || [])[1];

// 画像の状態: loading → unsaved / saving / saved、元ポストが分からない場合は unavailable
let state = 'loading';

// このタブで保存を実行したが、別のタブで保存中だったため、その完了を待っているか（完了したらタブを閉じる）
let waitingForOtherTab = false;

let saveButton = null;
let saveIconPath = null;
let messageElement = null;

const createIconButton = (className, label, iconPath) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `porphyrio-button ${className}`;
  button.setAttribute('aria-label', label);
  button.title = label;
  const svg = button.appendChild(document.createElementNS(SVG_NS, 'svg'));
  svg.setAttribute('viewBox', '0 -960 960 960');
  svg.setAttribute('aria-hidden', 'true');
  const path = svg.appendChild(document.createElementNS(SVG_NS, 'path'));
  path.setAttribute('d', iconPath);
  return { button, path };
};

const setState = (next) => {
  state = next;
  if (!saveButton) {
    return;
  }
  const saved = state === 'saved';
  saveButton.hidden = state === 'unavailable';
  saveButton.setAttribute('aria-disabled', String(state === 'loading' || state === 'saving'));
  saveIconPath.setAttribute('d', saved ? ICONS.libraryAddCheck : ICONS.libraryAdd);
  const label = saved ? '保存済み（タブを閉じる）' : state === 'saving' ? '保存中' : '保存';
  saveButton.setAttribute('aria-label', label);
  saveButton.title = label;
};

// 保存できなかった理由と対処を表示する。message がなければ消す
const showMessage = (message) => {
  if (messageElement) {
    messageElement.textContent = message ? `保存できませんでした。${message}` : '';
    messageElement.hidden = !message;
  }
};

const closeTab = () => {
  chrome.runtime.sendMessage({ action: 'closeTab' });
};

// 保存ボタン・ダブルクリックの動作
//   未保存: 保存する（保存が完了したらワーカーがタブを閉じる）
//   保存済み: 保存せずにタブを閉じる
//   別のタブで保存中: 保存せずに完了を待ち、完了したらタブを閉じる
//   読み込み中・保存中・元ポスト不明: 何もしない
const saveImage = async () => {
  if (state === 'saved') {
    closeTab();
    return;
  }
  if (state !== 'unsaved') {
    console.log('[porphyrio] skip saving, state:', state);
    return;
  }
  setState('saving');
  showMessage(null);

  const img = document.querySelector('img');
  const imageUrl = img.getAttribute('src');
  console.log('[porphyrio] saving image:', imageUrl);
  const result = await chrome.runtime.sendMessage({ action: 'saveImage', imageUrl });
  console.log('[porphyrio] save result:', result);
  if (!result || !result.ok) {
    if (result && result.reason === 'saved') {
      setState('saved');
    } else if (result && result.reason === 'saving') {
      // 完了・失敗の通知がこの応答より先に届いていたら、state はもう saving ではない
      if (state === 'saved') {
        closeTab();
      } else if (state === 'saving') {
        waitingForOtherTab = true;
      }
    } else if (result && result.reason === 'no-context') {
      setState('unavailable');
    } else {
      setState('unsaved');
      showMessage(result && result.message);
    }
  }
};

// 保存の完了・失敗の通知（同じ画像を開いているすべてのタブに届く）
chrome.runtime.onMessage.addListener((message) => {
  if (message.mediaId !== mediaId) {
    return;
  }
  if (message.action === 'imageSaved') {
    setState('saved');
    showMessage(null);
    // 保存を始めたタブはワーカーが閉じる。保存を実行していないタブは閉じない
    if (waitingForOtherTab) {
      waitingForOtherTab = false;
      closeTab();
    }
  } else if (message.action === 'imageSaveFailed' && (state === 'saving' || state === 'loading')) {
    waitingForOtherTab = false;
    setState('unsaved');
    showMessage(message.message);
  }
});

const addButtons = () => {
  const styleElement = document.createElement('style');
  styleElement.textContent = style;
  document.head.append(styleElement);

  const save = createIconButton('porphyrio-save', '保存', ICONS.libraryAdd);
  saveButton = save.button;
  saveIconPath = save.path;
  saveButton.addEventListener('click', (ev) => {
    ev.preventDefault();
    saveImage();
  });
  setState(state);

  const close = createIconButton('porphyrio-close', '閉じる', ICONS.close);
  close.button.addEventListener('click', (ev) => {
    ev.preventDefault();
    closeTab();
  });

  messageElement = document.createElement('div');
  messageElement.className = 'porphyrio-message';
  messageElement.setAttribute('role', 'alert');
  messageElement.hidden = true;

  document.body.append(saveButton, close.button, messageElement);
  console.log('[porphyrio] buttons added');

  // ダブルクリック保存は画像上に限る（ボタンの連打で多重に発火しないように）
  const img = document.querySelector('img');
  if (img) {
    img.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      if (ev.button === 0) {
        saveImage();
      }
    });
  }
};

const loadStatus = async () => {
  if (!mediaId) {
    setState('unavailable');
    return;
  }
  const status = await chrome.runtime.sendMessage({ action: 'getImageStatus', mediaId });
  console.log('[porphyrio] image status:', status);
  if (state !== 'loading') {
    return; // 完了・失敗の通知が先に届いた。応答のほうが古いため使わない
  }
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

addButtons();
loadStatus();
