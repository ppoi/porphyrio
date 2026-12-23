import { initBackupPanel, setBackupLocked } from './backup-panel.js';
import { countImages, deleteImages, listImages, searchImages, setImageDownloadId, setImageFavorite } from './db.js';
import { getSaveDir, isHostUnavailable, showWithHost } from './native.js';
import { initSaveLocationPanel, setLocationLocked } from './save-location-panel.js';
import { generateThumbnail, loadThumbnail, mediaUrl } from './thumbnail.js';

// 保存履歴ページ
// 年間約 10 万件を前提に、全件を一度に読み込まない・全件を DOM にしない作りにしている
//   - 絞り込みなし: 保存日の新しい順に PAGE_SIZE 件ずつ、スクロールに合わせて読み込む
//   - 絞り込みあり: 該当分をまとめて読み込む（投稿者はインデックス、本文は posts、お気に入りは images の全件走査）
//   - 表示: 固定サイズのカードを格子状に並べ、画面に見えている行だけ DOM にする（仮想スクロール）

const PAGE_SIZE = 100;
const BUFFER_ROWS = 2;

const viewport = document.getElementById('viewport');
const statusEl = document.getElementById('status');
const countEl = document.getElementById('count');
const form = document.getElementById('filters');
const favoritesOnlyBox = document.getElementById('favorites-only');
const selectionBar = document.getElementById('selection-bar');
const selectionCountEl = document.getElementById('selection-count');
const selectionClearButton = document.getElementById('selection-clear');
const selectionDeleteButton = document.getElementById('selection-delete');
const deleteDialog = document.getElementById('delete-dialog');
const deleteTitle = document.getElementById('delete-title');
const deleteError = document.getElementById('delete-error');
const deleteCancelButton = document.getElementById('delete-cancel');
const deleteConfirmButton = document.getElementById('delete-confirm');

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
let total = 0; // 絞り込みに該当する件数（まだ読み込んでいない分を含む）
const selected = new Set(); // 選択中の mediaId（仮想スクロールでカードが外れても保つため、DOM ではなくここに持つ）
let deleteLocked = false; // バックアップ・復元・ファイルの移動の実行中は削除できない
let deleteTargets = []; // 確認中・削除中の mediaId
let deleting = false;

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

// ファイルを開けなかった記録と、その理由（mediaId → 文言。仮想スクロールでカードを作り直しても表示を保つため）
const missingFiles = new Map();
const FILE_MISSING = 'ファイルが見つかりません';
const HOST_REQUIRED = '補助アプリを使えないため開けません';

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

// 保存したファイルを選択した状態で、保存先フォルダを開く。開けたら null、開けなければ理由の文言を返す
// 補助アプリがあれば記録したパスで開く。なければ Chrome のダウンロード履歴から開く
const showSavedFile = async (image) => {
  const saveDir = await getSaveDir();
  let hostUnavailable = false;
  if (image.filename) {
    try {
      if (await showWithHost(image.filename)) {
        return null;
      }
      if (saveDir) {
        return FILE_MISSING;
      }
    } catch (e) {
      console.log('[porphyrio] show with native host error', image.mediaId, e);
      hostUnavailable = isHostUnavailable(e);
    }
  }

  const item = await findDownload(image);
  if (!item && hostUnavailable && saveDir) {
    return HOST_REQUIRED; // 補助アプリで保存したファイルは、Chrome のダウンロード履歴にない
  }
  if (!item || item.state !== 'complete' || !item.exists) {
    console.log('[porphyrio] saved file not found', image.mediaId, image.filename, item);
    chrome.downloads.showDefaultFolder();
    return FILE_MISSING;
  }
  if (image.downloadId !== item.id) {
    image.downloadId = item.id;
    await setImageDownloadId(image.mediaId, item.id);
    console.log('[porphyrio] downloadId recorded', image.mediaId, item.id);
  }
  chrome.downloads.show(item.id);
  return null;
};

const setMissing = (card, note) => {
  card.classList.toggle('missing', !!note);
  card.querySelector('.missing-note').textContent = note || '';
};

const createFolderLink = (image) => {
  const link = el('a', { href: '#', textContent: 'フォルダ', title: '保存先フォルダを開く' });
  link.addEventListener('click', async (ev) => {
    ev.preventDefault();
    let note = FILE_MISSING;
    try {
      note = await showSavedFile(image);
    } catch (e) {
      console.log('[porphyrio] show saved file error', image.mediaId, e);
    }
    if (note) {
      missingFiles.set(image.mediaId, note);
    } else {
      missingFiles.delete(image.mediaId);
    }
    const card = link.closest('.card');
    if (card) {
      setMissing(card, note);
    }
  });
  return link;
};

const updateSelectionBar = () => {
  selectionBar.hidden = selected.size === 0;
  selectionCountEl.textContent = `${selected.size.toLocaleString()} 件を選択中`;
};

const setSelected = (card, isSelected) => {
  card.classList.toggle('selected', isSelected);
  card.querySelector('.select input').checked = isSelected;
};

const clearSelection = () => {
  selected.clear();
  for (const card of rendered.values()) {
    setSelected(card, false);
  }
  updateSelectionBar();
};

const createSelectBox = (image) => {
  const checkbox = el('input', { type: 'checkbox', ariaLabel: '選択' });
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) {
      selected.add(image.mediaId);
    } else {
      selected.delete(image.mediaId);
    }
    setSelected(checkbox.closest('.card'), checkbox.checked);
    updateSelectionBar();
  });
  return el('label', { className: 'select', title: '選択' }, [checkbox]);
};

// Material Symbols Outlined の star（wght 400, GRAD 0, opsz 24）、viewBox "0 -960 960 960"
const STAR_OUTLINE = 'm354-287 126-76 126 77-33-144 111-96-146-13-58-136-58 135-146 13 111 97-33 143ZM233-120l65-281L80-590l288-25 112-265 112 265 288 25-218 189 65 281-247-149-247 149Zm247-350Z';
const STAR_FILLED = 'm233-120 65-281L80-590l288-25 112-265 112 265 288 25-218 189 65 281-247-149-247 149Z';
const SVG_NS = 'http://www.w3.org/2000/svg';

// お気に入りを書き込み中の mediaId（続けて押せないようにする。カードを作り直しても保つため、ここに持つ）
const favoriteSaving = new Set();

const updateFavoriteButton = (button, image) => {
  const isFavorite = image.favoritedAt != null;
  button.setAttribute('aria-pressed', String(isFavorite));
  button.title = isFavorite ? 'お気に入りから外す' : 'お気に入りにする';
  button.disabled = favoriteSaving.has(image.mediaId);
  button.querySelector('path').setAttribute('d', isFavorite ? STAR_FILLED : STAR_OUTLINE);
};

// 読み込み済みの記録と、表示中のカードに反映する（書き込みを待つ間に、読み込み直しやカードの作り直しがありうる）
const applyFavorite = (mediaId, favoritedAt) => {
  const index = items.findIndex(image => image.mediaId === mediaId);
  if (index < 0) {
    return null;
  }
  items[index].favoritedAt = favoritedAt;
  const button = rendered.get(index)?.querySelector('.favorite');
  if (button) {
    updateFavoriteButton(button, items[index]);
  }
  return button;
};

// 先に表示を変え、書き込みに失敗したら元に戻す
// 「お気に入りのみ」の表示中に外しても、その場で付け直せるよう一覧からは消さない
const toggleFavorite = async ({ mediaId, favoritedAt: before }) => {
  if (favoriteSaving.has(mediaId)) {
    return;
  }
  const after = before != null ? null : Date.now();
  favoriteSaving.add(mediaId);
  applyFavorite(mediaId, after);
  let error = null;
  try {
    await setImageFavorite(mediaId, after);
  } catch (e) {
    console.error('[porphyrio] favorite error', mediaId, e);
    error = e;
  }
  favoriteSaving.delete(mediaId);
  const button = applyFavorite(mediaId, error ? before : after);
  if (error && button) {
    button.title = `お気に入りを変更できませんでした（${error.message}）`;
  }
};

const createFavoriteButton = (image) => {
  const button = el('button', { type: 'button', className: 'favorite', ariaLabel: 'お気に入り' });
  const svg = button.appendChild(document.createElementNS(SVG_NS, 'svg'));
  svg.setAttribute('viewBox', '0 -960 960 960');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(document.createElementNS(SVG_NS, 'path'));
  updateFavoriteButton(button, image);
  button.addEventListener('click', () => toggleFavorite(image));
  return button;
};

const createDeleteButton = (image) => {
  const button = el('button', {
    type: 'button',
    className: 'delete',
    textContent: '削除',
    title: '保存履歴の記録を削除する（ファイルは削除しない）',
    disabled: deleteLocked,
  });
  button.addEventListener('click', () => confirmDelete([image.mediaId]));
  return button;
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
      el('div', { className: 'missing-note' }),
      el('div', { className: 'text', textContent: post.text || '' }),
    ]),
    el('div', { className: 'links' }, [
      post.url ? el('a', { href: post.url, target: '_blank', rel: 'noopener', textContent: 'ポスト' }) : '',
      el('a', { href: mediaUrl(image, 'orig'), target: '_blank', rel: 'noopener', textContent: '画像' }),
      image.filename || image.downloadId != null ? createFolderLink(image) : '',
      createDeleteButton(image),
    ]),
    createSelectBox(image),
    createFavoriteButton(image),
  ]);
  setSelected(card, selected.has(image.mediaId));
  setMissing(card, missingFiles.get(image.mediaId));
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

const isFiltered = () => !!(filters.screenName || filters.keyword || filters.favoritesOnly);

const updateCount = () => {
  const narrowed = isFiltered() || filters.savedFrom != null || filters.savedTo != null;
  countEl.textContent = narrowed ? `${total.toLocaleString()} 件が該当` : `全 ${total.toLocaleString()} 件`;
};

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
  // 一覧に出ていない記録を誤って削除しないよう、絞り込みを変えたら選択を解除する
  clearSelection();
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
    total = items.length;
    updateCount();
    updateStatus();
    scheduleRender();
  } else {
    const count = await countImages(filters);
    if (gen !== generation) {
      return;
    }
    total = count;
    updateCount();
    hasMore = true;
    await loadMore();
  }
};

// 削除した記録を一覧から取り除く。残るカードは作り直さず、詰めた後の位置に付け替える
const removeItems = (mediaIds) => {
  const removed = new Set(mediaIds);
  const cards = new Map(); // mediaId → card 要素
  for (const [index, card] of rendered) {
    const { mediaId } = items[index];
    if (removed.has(mediaId)) {
      removeCard(card);
    } else {
      cards.set(mediaId, card);
    }
  }
  const before = items.length;
  items = items.filter(image => !removed.has(image.mediaId));
  total -= before - items.length;

  rendered.clear();
  items.forEach((image, index) => {
    const card = cards.get(image.mediaId);
    if (card) {
      rendered.set(index, card);
    }
  });
  for (const mediaId of removed) {
    selected.delete(mediaId);
    missingFiles.delete(mediaId);
  }
  updateSelectionBar();
  updateCount();
  updateStatus();
  render();
};

const setDeleting = (value) => {
  deleting = value;
  deleteCancelButton.disabled = value;
  deleteConfirmButton.disabled = value;
  deleteConfirmButton.textContent = value ? '削除中…' : '削除';
};

// 件数を示して確認する。「削除」を押したら runDelete() で削除する
const confirmDelete = (mediaIds) => {
  deleteTargets = mediaIds;
  deleteTitle.textContent = `${mediaIds.length.toLocaleString()} 件の記録を保存履歴から削除しますか？`;
  deleteError.hidden = true;
  setDeleting(false);
  deleteDialog.showModal();
};

const runDelete = async () => {
  const gen = generation;
  deleteError.hidden = true;
  setDeleting(true);
  try {
    await deleteImages(deleteTargets);
  } catch (e) {
    console.error('[porphyrio] delete error', e);
    deleteError.textContent = `削除できませんでした（${e.message}）`;
    deleteError.hidden = false;
    setDeleting(false);
    return;
  }
  console.log('[porphyrio] deleted', deleteTargets.length);
  setDeleting(false);
  deleteDialog.close();
  if (gen === generation) {
    removeItems(deleteTargets);
  } else {
    reload();
  }
};

const setDeleteLocked = (locked) => {
  deleteLocked = locked;
  selectionDeleteButton.disabled = locked;
  for (const card of rendered.values()) {
    card.querySelector('.delete').disabled = locked;
  }
};

selectionClearButton.addEventListener('click', clearSelection);
selectionDeleteButton.addEventListener('click', () => confirmDelete([...selected]));
deleteCancelButton.addEventListener('click', () => deleteDialog.close());
deleteConfirmButton.addEventListener('click', runDelete);
// 削除中は Esc で閉じない
deleteDialog.addEventListener('cancel', (ev) => {
  if (deleting) {
    ev.preventDefault();
  }
});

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
    favoritesOnly: favoritesOnlyBox.checked,
  };
  reload();
});

// 切り替えたらすぐに、ほかの入力欄の内容と一緒に絞り込む
favoritesOnlyBox.addEventListener('change', () => form.requestSubmit());

form.addEventListener('reset', () => {
  filters = {};
  // reset イベントの後に入力欄がクリアされるため、次のタスクで読み込み直す
  setTimeout(reload);
});

window.addEventListener('scroll', scheduleRender, { passive: true });
window.addEventListener('resize', scheduleRender);

// バックアップ・復元と、保存先の変更・ファイルの移動は、同時に実行できない
initBackupPanel({
  onRestored: reload,
  onRunningChange: (running) => {
    setDeleteLocked(running);
    setLocationLocked(running);
  },
});
initSaveLocationPanel({
  onMoved: () => {
    missingFiles.clear();
    reload();
  },
  onRunningChange: (running) => {
    setDeleteLocked(running);
    setBackupLocked(running);
  },
});
reload();
