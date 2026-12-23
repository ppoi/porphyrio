import { BackupFormatError, exportBackup, importBackup } from './backup.js';

// 履歴ページのバックアップ・復元の操作（ボタン、進み具合、中止、結果の表示）

const exportButton = document.getElementById('backup-export');
const importButton = document.getElementById('backup-import');
const fileInput = document.getElementById('backup-file');
const panel = document.getElementById('backup-panel');
const messageEl = document.getElementById('backup-message');
const progressEl = document.getElementById('backup-progress');
const cancelButton = document.getElementById('backup-cancel');
const closeButton = document.getElementById('backup-close');

let controller = null; // 実行中の処理の AbortController
let locked = false; // 保存先の変更・ファイルの移動の実行中
let notifyRunning = () => {};

const num = (n) => n.toLocaleString();

const onBeforeUnload = (ev) => ev.preventDefault();

const showMessage = (message, isError = false) => {
  panel.hidden = false;
  messageEl.textContent = message;
  messageEl.classList.toggle('error', isError);
};

const showProgress = (message, value, max) => {
  showMessage(message);
  progressEl.max = Math.max(1, max);
  progressEl.value = value;
};

const setRunning = (running) => {
  exportButton.disabled = running || locked;
  importButton.disabled = running || locked;
  progressEl.hidden = !running;
  cancelButton.hidden = !running;
  cancelButton.disabled = false;
  closeButton.hidden = running;
  notifyRunning(running);
  // 実行中にタブを閉じようとしたら確認する
  if (running) {
    window.addEventListener('beforeunload', onBeforeUnload);
  } else {
    window.removeEventListener('beforeunload', onBeforeUnload);
  }
};

const run = async (task) => {
  controller = new AbortController();
  setRunning(true);
  try {
    await task(controller.signal);
  } finally {
    controller = null;
    setRunning(false);
  }
};

const pad = (n) => String(n).padStart(2, '0');

// 前のバックアップを上書きしないよう、日時をファイル名に入れる
const backupFileName = (date = new Date()) => {
  const ymd = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  const hms = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `porphyrio-backup-${ymd}-${hms}.jsonl`;
};

// 保存先を選んだ時点で空のファイルが作られるため、中止・失敗したときは消す
const removeEmptyFile = async (handle) => {
  try {
    if ((await handle.getFile()).size === 0) {
      await handle.remove();
    }
  } catch (e) {
    console.log('[porphyrio] backup cleanup error', e);
  }
};

const startExport = async () => {
  let handle;
  try {
    handle = await window.showSaveFilePicker({
      id: 'porphyrio-backup',
      suggestedName: backupFileName(),
      types: [{ description: 'porphyrio のバックアップ', accept: { 'application/jsonl': ['.jsonl'] } }],
    });
  } catch (e) {
    if (e.name !== 'AbortError') { // AbortError は保存先を選ばずに閉じたとき
      console.error('[porphyrio] backup picker error', e);
      showMessage(`保存先を選べませんでした（${e.message}）`, true);
    }
    return;
  }

  await run(async (signal) => {
    showProgress('バックアップを準備しています…', 0, 1);
    try {
      const result = await exportBackup(await handle.createWritable(), {
        signal,
        onProgress: ({ done, total, closing }) => {
          cancelButton.disabled = closing;
          showProgress(closing ? 'ファイルを仕上げています…' : `バックアップ中… ${num(done)} / ${num(total)} 件`, done, total);
        },
      });
      const failed = result.failed > 0 ? `。読み取れなかった縮小版 ${num(result.failed)} 件は含まれていません` : '';
      showMessage(
        `バックアップが完了しました: ${handle.name}（画像 ${num(result.images)} 件・ポスト ${num(result.posts)} 件・縮小版 ${num(result.thumbs)} 件）${failed}`,
        result.failed > 0,
      );
    } catch (e) {
      await removeEmptyFile(handle);
      if (signal.aborted) {
        showMessage('バックアップを中止しました。ファイルは作成されていません');
      } else {
        console.error('[porphyrio] backup error', e);
        showMessage(`バックアップに失敗しました（${e.message}）`, true);
      }
    }
  });
};

const restoreMessage = (result) => {
  const counts = `追加 ${num(result.added)} 件・スキップ ${num(result.skipped)} 件・エラー ${num(result.errors)} 件`;
  if (result.aborted) {
    return `復元を中止しました: ${counts}。同じファイルをもう一度復元すると、残りを追加できます`;
  }
  if (result.failure) {
    return `復元の途中で失敗しました（${result.failure.message}）: ${counts}。同じファイルをもう一度復元すると、残りを追加できます`;
  }
  if (!result.complete) {
    return `ファイルが途中で切れているため、読み取れた分だけ復元しました: ${counts}`;
  }
  return `復元が完了しました: ${counts}`;
};

const startImport = (file, onRestored) => run(async (signal) => {
  showProgress('ファイルを確認しています…', 0, 1);
  try {
    const result = await importBackup(file, {
      signal,
      onProgress: ({ bytes, totalBytes, added, skipped, errors }) => {
        const percent = Math.floor((bytes / totalBytes) * 100);
        showProgress(`復元中… ${percent}%（追加 ${num(added)} 件・スキップ ${num(skipped)} 件・エラー ${num(errors)} 件）`, bytes, totalBytes);
      },
    });
    showMessage(restoreMessage(result), !!result.failure || result.errors > 0 || (!result.complete && !result.aborted));
    if (result.added > 0) {
      onRestored();
    }
  } catch (e) {
    if (!(e instanceof BackupFormatError)) {
      console.error('[porphyrio] restore error', e);
    }
    showMessage(`復元できませんでした: ${e.message}`, true);
  }
});

// 保存先の変更・ファイルの移動の実行中は、バックアップ・復元を始められないようにする
export const setBackupLocked = (value) => {
  locked = value;
  exportButton.disabled = value;
  importButton.disabled = value;
};

// onRestored: 記録が追加されたときに呼ぶ（一覧の読み込み直し）
// onRunningChange: バックアップ・復元の開始時に true、終了時に false を渡して呼ぶ
export const initBackupPanel = ({ onRestored, onRunningChange }) => {
  notifyRunning = onRunningChange;
  exportButton.addEventListener('click', startExport);
  importButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    fileInput.value = ''; // 同じファイルをもう一度選べるようにする
    if (file) {
      startImport(file, onRestored);
    }
  });
  cancelButton.addEventListener('click', () => {
    cancelButton.disabled = true;
    controller?.abort();
  });
  closeButton.addEventListener('click', () => {
    panel.hidden = true;
  });
};
