import { getImage, putSavedImage } from './db.js';
import { generateThumbnail } from './thumbnail.js';

console.log('[porphyrio] worker.js loaded');

// chrome.storage.session のキー
//   ctx:{mediaId} … Preview ボタン（アクションバー）で開いた画像の元ポスト情報 { post, index, ext }
//   dl:{downloadId} … 保存中のダウンロード { mediaId, image, post, tabId, windowTabCount }
//   pending:{mediaId} … 保存中の画像（二重保存の防止）
// Service Worker は止まることがあるため、メモリではなく storage.session に持つ

// pbs.twimg.com の画像 URL から画像 ID と拡張子を取り出す
//   https://pbs.twimg.com/media/{id}?format=jpg&name=orig
//   https://pbs.twimg.com/media/{id}.jpg?name=orig
const parseMediaUrl = (urlString) => {
  try {
    const url = new URL(urlString);
    const m = url.pathname.match(/^\/media\/([^/.]+)(?:\.(\w+))?$/);
    if (!m) {
      return null;
    }
    return { mediaId: m[1], ext: url.searchParams.get('format') || m[2] || 'jpg' };
  } catch (e) {
    return null;
  }
};

// screen name は英数字と _ のみだが、念のためフォルダ名に使えない文字を置き換える
const sanitize = (name) => String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+|[. ]+$/g, '_') || '_';

const getSession = async (key) => (await chrome.storage.session.get(key))[key];

const getImageStatus = async (mediaId) => {
  const [saved, ctx, pending] = await Promise.all([
    getImage(mediaId),
    getSession(`ctx:${mediaId}`),
    getSession(`pending:${mediaId}`),
  ]);
  return { saved: !!saved, saving: !!pending, hasContext: !!ctx };
};

// 元ポスト情報を一時保存し、ポストの全画像を新規タブで開く
// タブは最後の画像から順に作り（左から N, …, 2, 1）、最後に 1 枚目のタブをアクティブにする
// ウィンドウのフォーカスは変えない（前面に出さない）
const openOriginalImages = async ({ images, post }, sender) => {
  // 画像ページは読み込み時に元ポスト情報の有無を問い合わせるため、タブを開く前に全画像分を保存する
  const contexts = {};
  for (const { url, index } of images) {
    const parsed = parseMediaUrl(url);
    if (parsed && post) {
      contexts[`ctx:${parsed.mediaId}`] = { post, index: index || 1, ext: parsed.ext };
    }
  }
  await chrome.storage.session.set(contexts);

  // 並び順を保証するため、1 つずつ作成の完了を待つ
  let lastTab = null;
  for (const { url } of [...images].sort((a, b) => b.index - a.index)) {
    try {
      lastTab = await chrome.tabs.create({ url, active: false, windowId: sender.tab.windowId });
    } catch (e) {
      console.warn('[porphyrio] failed to open tab:', url, e);
    }
  }
  // 最後に開けたタブ = 開けた画像のうち index が最小のもの
  if (lastTab) {
    await chrome.tabs.update(lastTab.id, { active: true });
  }
};

const saveImage = async (message, sender) => {
  const parsed = parseMediaUrl(message.imageUrl);
  if (!parsed) {
    return { ok: false, reason: 'invalid-url' };
  }
  const { mediaId } = parsed;

  // 二重保存の防止（保存済み・保存中）
  const status = await getImageStatus(mediaId);
  if (status.saved || status.saving) {
    console.log('[porphyrio] already saved or saving:', mediaId);
    return { ok: false, reason: status.saved ? 'saved' : 'saving' };
  }
  // 元ポストが分からない画像は保存しない
  const ctx = await getSession(`ctx:${mediaId}`);
  if (!ctx) {
    return { ok: false, reason: 'no-context' };
  }
  await chrome.storage.session.set({ [`pending:${mediaId}`]: Date.now() });

  const { post, index } = ctx;
  const ext = ctx.ext || parsed.ext;
  const filename = `porphyrio/${sanitize(post.screenName)}/${post.postId}_${index}.${ext}`;
  // 送信元タブのウィンドウにあるタブ数（自動クローズの判定に使う）
  const windowTabs = sender.tab ? await chrome.tabs.query({ windowId: sender.tab.windowId }) : [];

  let downloadId;
  try {
    downloadId = await chrome.downloads.download({
      url: message.imageUrl,
      filename,
      saveAs: false,
      conflictAction: 'overwrite', // 同名ファイルは上書きする
    });
  } catch (e) {
    console.log('[porphyrio] download error', e);
    await chrome.storage.session.remove(`pending:${mediaId}`);
    return { ok: false, reason: 'download-error' };
  }
  console.log('[porphyrio] downloadId', downloadId, filename);

  await chrome.storage.session.set({
    [`dl:${downloadId}`]: {
      mediaId,
      image: { mediaId, postId: post.postId, index, ext },
      post,
      tabId: sender.tab ? sender.tab.id : null,
      windowTabCount: windowTabs.length,
    },
  });
  return { ok: true };
};

// ダウンロードの完了（または失敗）で履歴を記録する
chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state || (delta.state.current !== 'complete' && delta.state.current !== 'interrupted')) {
    return;
  }
  const key = `dl:${delta.id}`;
  const entry = await getSession(key);
  if (!entry) {
    return; // porphyrio 以外のダウンロード
  }
  await chrome.storage.session.remove([key, `pending:${entry.mediaId}`]);

  if (delta.state.current === 'interrupted') {
    console.log('[porphyrio] download interrupted', delta.id);
    if (entry.tabId != null) {
      chrome.tabs.sendMessage(entry.tabId, { action: 'imageSaveFailed', mediaId: entry.mediaId }).catch(() => {});
    }
    return;
  }

  const [item] = await chrome.downloads.search({ id: delta.id });
  const now = Date.now();
  await putSavedImage(
    { ...entry.image, filename: item ? item.filename : null, downloadId: delta.id, savedAt: now },
    { ...entry.post, capturedAt: entry.post.capturedAt || now },
  );
  await chrome.storage.session.remove(`ctx:${entry.mediaId}`);
  console.log('[porphyrio] saved', entry.mediaId, item && item.filename);

  if (entry.tabId != null) {
    chrome.tabs.sendMessage(entry.tabId, { action: 'imageSaved', mediaId: entry.mediaId }).catch(() => {});
    // 保存したらタブを自動で閉じる（送信元ウィンドウに他のタブがある場合のみ。保存済み表示が見えるよう少し待つ）
    if (entry.windowTabCount > 1) {
      setTimeout(() => {
        chrome.tabs.remove(entry.tabId).catch(() => {});
      }, 1000);
    }
  }

  // 履歴ページ用の縮小版を作る。失敗しても、履歴ページで表示したときに作り直す
  try {
    await generateThumbnail(entry.image);
  } catch (e) {
    console.log('[porphyrio] thumbnail error', entry.mediaId, e);
  }
});

const handlers = {
  openOriginalImages,
  getImageStatus: (message) => getImageStatus(message.mediaId),
  saveImage,
  closeTab: (message, sender) => (sender.tab ? chrome.tabs.remove(sender.tab.id) : null),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[porphyrio] message received', message);
  // 旧形式（{ imageUrl }）は saveImage として扱う
  const action = message.action || (message.imageUrl ? 'saveImage' : null);
  const handler = handlers[action];
  if (!handler) {
    return false;
  }
  Promise.resolve(handler(message, sender))
    .then(result => sendResponse(result))
    .catch(e => {
      console.error('[porphyrio] handler error', action, e);
      sendResponse({ ok: false, reason: 'error' });
    });
  return true; // 非同期で応答する
});
