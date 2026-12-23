import { NativeError, checkFolder, getSaveDir, setSaveDir, withHost } from './native.js';
import { countPendingMoves, relocateImages } from './relocate.js';

// 履歴ページの「保存先」の操作（今の保存先の表示、変更、既存のファイルの移動）

const $ = (id) => document.getElementById(id);
const openButton = $('location-open');
const panel = $('location-panel');
const pathEl = $('location-path');
const messageEl = $('location-message');
const progressEl = $('location-progress');
const pickButton = $('location-pick');
const moveButton = $('location-move');
const resetButton = $('location-reset');
const cancelButton = $('location-cancel');
const closeButton = $('location-close');
const dialog = $('location-dialog');
const dialogPath = $('location-dialog-path');
const dialogMoveLabel = $('location-dialog-move-label');
const dialogMove = $('location-dialog-move');

let controller = null; // 移動中の AbortController
let running = false;
let locked = false; // バックアップ・復元の実行中
let saveDir = null;
let pending = 0; // 今の保存先に移していない記録の件数
let callbacks = {};

const num = (n) => n.toLocaleString();

const onBeforeUnload = (ev) => ev.preventDefault();

const showMessage = (message, isError = false) => {
  messageEl.textContent = message;
  messageEl.classList.toggle('error', isError);
};

const updateButtons = () => {
  const busy = running || locked;
  pickButton.disabled = busy;
  moveButton.disabled = busy;
  resetButton.disabled = busy;
  moveButton.hidden = !saveDir || pending === 0;
  moveButton.textContent = `既存のファイルを移動（${num(pending)} 件）`;
  resetButton.hidden = !saveDir;
  closeButton.hidden = running;
};

const refresh = async () => {
  saveDir = await getSaveDir();
  pathEl.textContent = saveDir || 'Downloads\\porphyrio（既定）';
  pending = saveDir ? await countPendingMoves(saveDir) : 0;
  updateButtons();
};

const run = async (task) => {
  running = true;
  updateButtons();
  callbacks.onRunningChange(true);
  window.addEventListener('beforeunload', onBeforeUnload);
  try {
    await task();
  } catch (e) {
    console.error('[porphyrio] save location error', e);
    showMessage(e.message, true);
  } finally {
    running = false;
    window.removeEventListener('beforeunload', onBeforeUnload);
    callbacks.onRunningChange(false);
    await refresh();
  }
};

const resultMessage = (r) => {
  const counts = [`移動 ${num(r.moved)} 件`];
  if (r.missing > 0) {
    counts.push(`見つからないファイル ${num(r.missing)} 件（記録は残しています）`);
  }
  if (r.failed > 0) {
    counts.push(`移動できなかったファイル ${num(r.failed)} 件（元の場所に残しています）`);
  }
  if (r.sourceLeft > 0) {
    counts.push(`移動先にコピーできたが、元のファイルを消せなかったもの ${num(r.sourceLeft)} 件`);
  }
  const text = counts.join('・');
  if (r.aborted) {
    return `移動を中止しました: ${text}。「既存のファイルを移動」で続きから再開できます`;
  }
  if (r.failure) {
    return `移動の途中で失敗しました（${r.failure.message}）: ${text}。「既存のファイルを移動」で続きから再開できます`;
  }
  return `移動が終わりました: ${text}`;
};

const relocate = async (host) => {
  controller = new AbortController();
  cancelButton.disabled = false;
  cancelButton.hidden = false;
  progressEl.hidden = false;
  progressEl.value = 0;
  try {
    const result = await relocateImages(host, saveDir, {
      signal: controller.signal,
      toError: ({ code, message }) => new NativeError(code, message),
      onProgress: ({ done, total }) => {
        progressEl.max = Math.max(1, total);
        progressEl.value = done;
        showMessage(`ファイルを移動しています… ${num(done)} / ${num(total)} 件`);
      },
    });
    showMessage(resultMessage(result), !!result.failure || result.missing > 0 || result.failed > 0 || result.sourceLeft > 0);
    if (result.moved > 0) {
      callbacks.onMoved();
    }
  } finally {
    controller = null;
    cancelButton.hidden = true;
    progressEl.hidden = true;
  }
};

// 変更を確認する。'move'（既存のファイルも移す）/ 'keep' / ''（キャンセル）を返す
const confirmChange = (path, count) => new Promise((resolve) => {
  dialogPath.textContent = path;
  dialogMoveLabel.hidden = count === 0;
  dialogMoveLabel.lastElementChild.textContent = `既存のファイル ${num(count)} 件も新しい保存先へ移動する`;
  dialogMove.checked = true;
  dialog.returnValue = '';
  dialog.addEventListener('close', () => {
    resolve(dialog.returnValue !== 'ok' ? '' : count > 0 && dialogMove.checked ? 'move' : 'keep');
  }, { once: true });
  dialog.showModal();
});

const pick = () => run(async () => {
  showMessage('フォルダを選んでください…');
  await withHost(async (host) => {
    const { path } = await host.request('pickFolder', { title: '画像の保存先を選択' });
    const choice = path ? await confirmChange(path, await countPendingMoves(path)) : '';
    if (!choice) {
      showMessage('保存先は変更していません');
      return;
    }
    const { root } = await host.request('commitFolder');
    await setSaveDir(root);
    await refresh();
    showMessage('保存先を変更しました');
    if (choice === 'move') {
      await relocate(host);
    }
  });
});

const move = () => run(async () => {
  showMessage('移動を準備しています…');
  await withHost(relocate);
});

const reset = () => run(async () => {
  await setSaveDir(null);
  showMessage('これから保存する画像は Downloads に保存します。保存済みのファイルは今の場所に残ります');
});

// 開いたときに、設定した保存先が今も使えるかを確かめる
const checkHost = async () => {
  const checked = saveDir;
  if (!checked) {
    return;
  }
  try {
    await withHost((host) => checkFolder(host, checked));
  } catch (e) {
    // 確かめている間に別の操作を始めていたら、その表示を上書きしない
    if (!running && saveDir === checked) {
      showMessage(e.message, true);
    }
  }
};

const open = async () => {
  panel.hidden = false;
  if (running) {
    return;
  }
  showMessage('');
  await refresh();
  await checkHost();
};

// バックアップ・復元の実行中は、保存先の変更とファイルの移動をできないようにする
export const setLocationLocked = (value) => {
  locked = value;
  updateButtons();
};

// onMoved: ファイルを移動して記録が変わったときに呼ぶ（一覧の読み込み直し）
// onRunningChange: 変更・移動の開始時に true、終了時に false を渡して呼ぶ
export const initSaveLocationPanel = (options) => {
  callbacks = options;
  openButton.addEventListener('click', open);
  closeButton.addEventListener('click', () => {
    panel.hidden = true;
  });
  pickButton.addEventListener('click', pick);
  moveButton.addEventListener('click', move);
  resetButton.addEventListener('click', reset);
  cancelButton.addEventListener('click', () => {
    cancelButton.disabled = true;
    controller?.abort();
  });
};
