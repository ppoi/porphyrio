import { initBackupPanel } from './backup-panel.js';
import { countImages, listImages, searchImages, setImageDownloadId } from './db.js';
import { generateThumbnail, loadThumbnail, mediaUrl } from './thumbnail.js';

// 保存履歴ページ
// 年間約 10 万件を前提に、全件を一度に読み込まない・全件を DOM にしない作りにしている
//   - 絞り込みなし: 保存日の新しい順に PAGE_SIZE 件ずつ、スクロールに合わせて読み込む
//   - 絞り込みあり: 該当分をまとめて読み込む（投稿者はインデックス、本文は posts の全件走査）
//   - 表示: 固定サイズのカードを格子状に並べ、画面に見えている行だけ DOM にする（仮想スクロール）

const PAGE_SIZE = 100;
const BUFFER_ROWS = 2;

const viewport = document.getElementById('viewport');
const statusEl = document.getElementById('status');
const countEl = document.getElementById('count');
const form = document.getElementById('filters');

const css = getComputedStyle(document.documentElement);
const CARD_WIDTH = parseInt(css.getPropertyValue('--card-width'), 10);
const CARD_HEIGHT = parseInt(css.getPropertyValue('--card-height'), 10);
const GAP = parseInt(css.getPropertyValue('--gap'), 10);

let items = [];
let hasMore = false;
let loading = false;
let filters = {};
let generation = 0; // 絞り込みを変えたときに、古い読み込み結果を捨てるため
const rendered = new Map(); // index → card 要素

const dateFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = (ms) => (ms == null ? '-' : dateFormat.format(new Date(ms)));

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
};

// 縮小版がない記録の縮小版作りは、同時に THUMB_CONCURRENCY 件まで。画面外に出たカードの分は始める前に取りやめる
const THUMB_CONCURRENCY = 3;
const thumbQueue = [];
const thumbInFlight = new Set();
let thumbRunning = 0;

const runThumbQueue = () => {
  while (thumbRunning < THUMB_CONCURRENCY && thumbQueue.length > 0) {
    const { image, signal } = thumbQueue.shift();
    if (signal.aborted || thumbInFlight.has(image.mediaId)) {
      continue;
    }
    thumbRunning++;
    thumbInFlight.add(image.mediaId);
    generateThumbnail(image)
      .catch(e => console.log('[porphyrio] thumbnail error', image.mediaId, e))
      .finally(() => {
        thumbRunning--;
        thumbInFlight.delete(image.mediaId);
        runThumbQueue();
      });
  }
};

// 縮小版があれば表示する。なければ X の name=thumb を表示し、裏で縮小版を作って記録する
const showThumbnail = async (img, image, signal) => {
  let blob = null;
  try {
    blob = await loadThumbnail(image);
  } catch (e) {
    console.log('[porphyrio] thumbnail load error', image.mediaId, e);
  }
  if (signal.aborted) {
    return;
  }
  if (blob) {
    const url = URL.createObjectURL(blob);
    const revoke = () => URL.revokeObjectURL(url);
    img.addEventListener('load', revoke, { once: true });
    img.addEventListener('error', revoke, { once: true });
    img.src = url;
    return;
  }
  img.src = mediaUrl(image, 'thumb');
  thumbQueue.push({ image, signal });
  runThumbQueue();
};

// 保存パスからディレクトリ部分を除いたファイル名（Windows の \ と / の両方を区切りとみなす）
const baseName = (path) => (path ? path.split(/[\\/]/).pop() : '');

// 保存したファイルが見つからなかった記録（仮想スクロールでカードを作り直しても表示を保つため）
const missingFiles = new Set();

// 記録に対応する Chrome のダウンロード履歴を探す
//   downloadId があればそれで引く（ID が再利用されていることを考えて、パスが一致するかも確かめる）
//   なければ（0.2.4 より前の記録）保存パスで引く
const findDownload = async (image) => {
  if (image.downloadId != null) {
    const [item] = await chrome.downloads.search({ id: image.downloadId });
    if (item && (!image.filename || item.filename === image.filename)) {
      return item;
    }
  }
  if (!image.filename) {
    return null;
  }
  const found = await chrome.downloads.search({ filename: image.filename, orderBy: ['-startTime'] });
  return found.find(i => i.state === 'complete' && i.exists) || found[0] || null;
};

// 保存したファイルを選択した状態で、保存先フォルダを開く。開けたら true
// ファイルが見つからないときは Downloads フォルダを開き、false を返す
// #17（File System Access API）で Downloads 以外に保存するようになったら、この関数の中身を差し替える
const showSavedFile = async (image) => {
  const item = await findDownload(image);
  if (!item || item.state !== 'complete' || !item.exists) {
    console.log('[porphyrio] saved file not found', image.mediaId, image.filename, item);
    chrome.downloads.showDefaultFolder();
    return false;
  }
  if (image.downloadId !== item.id) {
    image.downloadId = item.id;
    await setImageDownloadId(image.mediaId, item.id);
    console.log('[porphyrio] downloadId recorded', image.mediaId, item.id);
  }
  chrome.downloads.show(item.id);
  return true;
};

const setMissing = (card, missing) => {
  card.classList.toggle('missing', missing);
};

const createFolderLink = (image) => {
  const link = el('a', { href: '#', textContent: 'フォルダ', title: '保存先フォルダを開く' });
  link.addEventListener('click', async (ev) => {
    ev.preventDefault();
    let found = false;
    try {
      found = await showSavedFile(image);
    } catch (e) {
      console.log('[porphyrio] show saved file error', image.mediaId, e);
    }
    if (found) {
      missingFiles.delete(image.mediaId);
    } else {
      missingFiles.add(image.mediaId);
    }
    const card = link.closest('.card');
    if (card) {
      setMissing(card, !found);
    }
  });
  return link;
};

const createCard = (image) => {
  const post = image.post || {};
  const thumb = el('img', { alt: '' });
  // 縮小版がなく、元ポストも削除されているとサムネイルを表示できないため、枠だけ残す
  thumb.addEventListener('error', () => thumb.classList.add('broken'));
  const controller = new AbortController();
  showThumbnail(thumb, image, controller.signal);

  const card = el('div', { className: 'card', title: image.filename || '' }, [
    el('a', { className: 'thumb', href: mediaUrl(image, 'orig'), target: '_blank', rel: 'noopener' }, [thumb]),
    el('div', { className: 'body' }, [
      el('div', { className: 'author' }, [
        post.displayName || post.screenName || '(不明)',
        ' ',
        el('span', { textContent: post.screenName ? `@${post.screenName}` : '' }),
      ]),
      el('div', { className: 'dates', textContent: `投稿 ${formatDate(post.postedAt)}` }),
      el('div', { className: 'dates', textContent: `保存 ${formatDate(image.savedAt)}` }),
      image.filename ? el('div', { className: 'filename', textContent: baseName(image.filename) }) : '',
      el('div', { className: 'missing-note', textContent: 'ファイルが見つかりません' }),
      el('div', { className: 'text', textContent: post.text || '' }),
    ]),
    el('div', { className: 'links' }, [
      post.url ? el('a', { href: post.url, target: '_blank', rel: 'noopener', textContent: 'ポスト' }) : '',
      el('a', { href: mediaUrl(image, 'orig'), target: '_blank', rel: 'noopener', textContent: '画像' }),
      image.filename || image.downloadId != null ? createFolderLink(image) : '',
    ]),
  ]);
  setMissing(card, missingFiles.has(image.mediaId));
  card.thumbController = controller;
  return card;
};

// カードを外す。縮小版の読み込み・作成待ちも取りやめる
const removeCard = (card) => {
  card.thumbController.abort();
  card.remove();
};

const layout = () => {
  const width = viewport.clientWidth;
  const columns = Math.max(1, Math.floor((width + GAP) / (CARD_WIDTH + GAP)));
  const rowHeight = CARD_HEIGHT + GAP;
  return { columns, rowHeight, rows: Math.ceil(items.length / columns) };
};

const render = () => {
  const { columns, rowHeight, rows } = layout();
  viewport.style.height = `${Math.max(0, rows * rowHeight - GAP)}px`;

  const top = window.scrollY - viewport.offsetTop;
  const firstRow = Math.max(0, Math.floor(top / rowHeight) - BUFFER_ROWS);
  const lastRow = Math.min(rows - 1, Math.ceil((top + window.innerHeight) / rowHeight) + BUFFER_ROWS);
  const first = firstRow * columns;
  const last = Math.min(items.length - 1, (lastRow + 1) * columns - 1);

  // 範囲外のカードを外す
  for (const [index, card] of rendered) {
    if (index < first || index > last) {
      removeCard(card);
      rendered.delete(index);
    }
  }
  // 範囲内のカードを置く（位置は列数が変わることがあるため毎回設定する）
  for (let index = first; index <= last; index++) {
    let card = rendered.get(index);
    if (!card) {
      card = createCard(items[index]);
      rendered.set(index, card);
      viewport.append(card);
    }
    card.style.left = `${(index % columns) * (CARD_WIDTH + GAP)}px`;
    card.style.top = `${Math.floor(index / columns) * rowHeight}px`;
  }

  // 末尾付近まで表示したら続きを読み込む
  if (hasMore && !loading && lastRow >= rows - 1 - BUFFER_ROWS) {
    loadMore();
  }
};

let renderScheduled = false;
const scheduleRender = () => {
  if (!renderScheduled) {
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      render();
    });
  }
};

const updateStatus = () => {
  if (loading) {
    statusEl.textContent = '読み込み中…';
  } else if (items.length === 0) {
    statusEl.textContent = isFiltered() || filters.savedFrom != null || filters.savedTo != null ? '該当する画像はありません' : '保存した画像はありません';
  } else {
    statusEl.textContent = '';
  }
};

const isFiltered = () => !!(filters.screenName || filters.keyword);

const loadMore = async () => {
  const gen = generation;
  loading = true;
  updateStatus();
  try {
    const last = items[items.length - 1];
    const page = await listImages({
      limit: PAGE_SIZE,
      after: last ? { savedAt: last.savedAt, mediaId: last.mediaId } : null,
      savedFrom: filters.savedFrom,
      savedTo: filters.savedTo,
    });
    if (gen !== generation) {
      return;
    }
    items = items.concat(page);
    hasMore = page.length === PAGE_SIZE;
  } finally {
    if (gen === generation) {
      loading = false;
      updateStatus();
      scheduleRender();
    }
  }
};

const reload = async () => {
  generation++;
  const gen = generation;
  items = [];
  hasMore = false;
  for (const card of rendered.values()) {
    removeCard(card);
  }
  rendered.clear();
  window.scrollTo(0, 0);

  if (isFiltered()) {
    loading = true;
    updateStatus();
    const result = await searchImages(filters);
    if (gen !== generation) {
      return;
    }
    items = result;
    loading = false;
    countEl.textContent = `${items.length.toLocaleString()} 件が該当`;
    updateStatus();
    scheduleRender();
  } else {
    const dateFiltered = filters.savedFrom != null || filters.savedTo != null;
    const total = await countImages(filters);
    if (gen !== generation) {
      return;
    }
    countEl.textContent = dateFiltered ? `${total.toLocaleString()} 件が該当` : `全 ${total.toLocaleString()} 件`;
    hasMore = true;
    await loadMore();
  }
};

// 日付入力（ローカル時刻）をミリ秒にする。to はその日の終わりまで含める
const parseDate = (value, endOfDay) => {
  if (!value) {
    return null;
  }
  const [y, m, d] = value.split('-').map(Number);
  return endOfDay ? new Date(y, m - 1, d + 1).getTime() - 1 : new Date(y, m - 1, d).getTime();
};

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  filters = {
    screenName: document.getElementById('screen-name').value.trim().replace(/^@/, ''),
    keyword: document.getElementById('keyword').value.trim(),
    savedFrom: parseDate(document.getElementById('saved-from').value, false),
    savedTo: parseDate(document.getElementById('saved-to').value, true),
  };
  reload();
});

form.addEventListener('reset', () => {
  filters = {};
  // reset イベントの後に入力欄がクリアされるため、次のタスクで読み込み直す
  setTimeout(reload);
});

window.addEventListener('scroll', scheduleRender, { passive: true });
window.addEventListener('resize', scheduleRender);

initBackupPanel({ onRestored: reload });
reload();
