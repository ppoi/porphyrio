import { blobToBase64 } from './base64.js';

// 補助アプリ（Native Messaging ホスト）とのやり取り（Service Worker と履歴ページで共用する ES モジュール）
// 1 回の接続につき補助アプリのプロセスが 1 つ動く。要求を 1 つ送り、応答を待ってから次を送る

const HOST_NAME = 'com.github.ppoi.porphyrio'; // tools/install-native-host.ps1 とそろえる
const PROTOCOL = 1; // native-host/PorphyrioHost.cs の Protocol とそろえる
const CHUNK_BYTES = 8 * 1024 * 1024; // 1 メッセージの上限は 64MiB（Base64 で約 1.33 倍になる）

const INSTALL_COMMAND = 'tools\\install-native-host.ps1';
const RESELECT = '保存履歴ページの「保存先」で、フォルダを選び直してください';

// 利用者に見せる理由と対処。ここにないコードは、補助アプリの message をそのまま出す
const MESSAGES = {
  'host-missing': `補助アプリがインストールされていません。${INSTALL_COMMAND} を実行してください`,
  'host-forbidden': `補助アプリがこの拡張機能からの接続を許可していません。${INSTALL_COMMAND} をもう一度実行してください`,
  'host-outdated': `補助アプリが古いため使えません。${INSTALL_COMMAND} をもう一度実行してください`,
  'extension-outdated': '補助アプリが拡張機能より新しいため使えません。拡張機能を更新してください',
  'host-disconnected': `補助アプリとの接続が切れました。もう一度試しても直らないときは、${INSTALL_COMMAND} をもう一度実行してください`,
  'root-mismatch': `保存先の設定が補助アプリと一致しません。${RESELECT}`,
  'root-missing': `保存先のフォルダが見つかりません。ドライブが接続されているか確認するか、${RESELECT}`,
  'access-denied': '保存先に書き込む権限がありません。フォルダのアクセス許可を確認してください',
  'not-writable': 'このフォルダには書き込めません。別のフォルダを選んでください',
  'extension-folder': '拡張機能のフォルダは保存先にできません。別のフォルダを選んでください',
  'disk-full': '保存先の空き容量が足りません',
};

export class NativeError extends Error {
  constructor(code, detail = '') {
    super(MESSAGES[code] || `補助アプリでエラーが発生しました（${detail || code}）`);
    this.code = code;
    this.detail = detail;
  }
}

// 補助アプリ自体を使えないときのエラーか（使えるが、操作に失敗したときと区別する）
const UNAVAILABLE = ['host-missing', 'host-forbidden', 'host-outdated', 'extension-outdated', 'host-disconnected'];
export const isHostUnavailable = (e) => e instanceof NativeError && UNAVAILABLE.includes(e.code);

const disconnectError = (message = '') => {
  if (message.includes('not found')) {
    return new NativeError('host-missing', message);
  }
  if (message.includes('forbidden')) {
    return new NativeError('host-forbidden', message);
  }
  return new NativeError('host-disconnected', message);
};

const connect = () => {
  const port = chrome.runtime.connectNative(HOST_NAME);
  let waiting = null;
  let closed = null;
  port.onMessage.addListener((response) => {
    const { resolve, reject } = waiting;
    waiting = null;
    if (response.ok) {
      resolve(response);
    } else {
      reject(new NativeError(response.code, response.message));
    }
  });
  port.onDisconnect.addListener(() => {
    const { message } = chrome.runtime.lastError || {};
    console.log('[porphyrio] native host disconnected:', message);
    closed = disconnectError(message);
    waiting?.reject(closed);
    waiting = null;
  });
  return {
    request: (command, params = {}) => new Promise((resolve, reject) => {
      if (closed) {
        reject(closed);
        return;
      }
      waiting = { resolve, reject };
      port.postMessage({ command, ...params });
    }),
    close: () => port.disconnect(),
  };
};

// 補助アプリに接続して task(host, { root }) を実行し、終わったら切断する。root は補助アプリに設定されている保存先
export const withHost = async (task) => {
  const host = connect();
  try {
    const { protocol, root } = await host.request('hello');
    if (protocol !== PROTOCOL) {
      throw new NativeError(protocol < PROTOCOL ? 'host-outdated' : 'extension-outdated');
    }
    return await task(host, { root });
  } finally {
    host.close();
  }
};

// 画像の保存先（絶対パス）。設定していなければ null（Downloads に保存する）
export const getSaveDir = async () => (await chrome.storage.local.get('saveDir')).saveDir || null;
export const setSaveDir = (saveDir) => (
  saveDir ? chrome.storage.local.set({ saveDir }) : chrome.storage.local.remove('saveDir')
);

// 保存先が今も使えることを確かめる。使えなければ例外を投げる
export const checkFolder = (host, saveDir) => host.request('checkFolder', { root: saveDir });

// 画像を保存先の下の path（{投稿者}/{ファイル名}）に保存し、保存した絶対パスを返す
// 保存できないときに画像を取得しないよう、保存先を確かめてから loadBlob() を呼ぶ
export const saveWithHost = (saveDir, path, loadBlob) => withHost(async (host) => {
  await checkFolder(host, saveDir);
  const blob = await loadBlob();
  await host.request('beginSave', { root: saveDir, path, size: blob.size });
  for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
    await host.request('writeChunk', { data: await blobToBase64(blob.slice(offset, offset + CHUNK_BYTES)) });
  }
  return (await host.request('endSave')).path;
});

// ファイルを選択した状態でエクスプローラーを開く。ファイルがなければ false
export const showWithHost = (path) => withHost(async (host) => {
  try {
    await host.request('show', { path });
    return true;
  } catch (e) {
    if (e.code === 'not-found') {
      return false;
    }
    throw e;
  }
});
