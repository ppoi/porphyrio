import { countRecords, listRecords, updateImageFiles } from './db.js';

// 既存のファイルを今の保存先へ移す
// 途中経過は記録せず、「記録のパスが今の保存先でのパスと違うもの」を毎回対象にする
// そのため、中止・失敗しても、もう一度実行すれば残りから続けられる

const PAGE_SIZE = 1000;
const MOVE_BATCH_SIZE = 20;

// 保存先でのパス（{投稿者}/{ファイル名}）。今のパスの末尾 2 つを引き継ぐ。パスがない記録は null
const relativePath = (filename) => {
  const parts = (filename || '').split(/[\\/]/);
  return parts.length > 2 ? parts.slice(-2).join('/') : null;
};

const targetPath = (saveDir, relative) => `${saveDir.replace(/\\$/, '')}\\${relative.replace('/', '\\')}`;

// 移動の対象なら { mediaId, from, to }、そうでなければ null
const toMove = (saveDir, { mediaId, filename }) => {
  const to = relativePath(filename);
  if (!to || targetPath(saveDir, to).toLowerCase() === filename.toLowerCase()) {
    return null;
  }
  return { mediaId, from: filename, to };
};

// 移動の対象を PAGE_SIZE 件の記録ごとにまとめて返す
async function* pendingMoves(saveDir) {
  let afterKey = null;
  let records;
  do {
    records = await listRecords('images', { limit: PAGE_SIZE, afterKey });
    if (records.length > 0) {
      afterKey = records[records.length - 1].mediaId;
      yield { scanned: records.length, moves: records.map(r => toMove(saveDir, r)).filter(Boolean) };
    }
  } while (records.length === PAGE_SIZE);
}

// 今の保存先の外（または別の場所）にある記録の件数
export const countPendingMoves = async (saveDir) => {
  let count = 0;
  for await (const { moves } of pendingMoves(saveDir)) {
    count += moves.length;
  }
  return count;
};

// 補助アプリ（host）でファイルを移動し、記録のパスを書き換える
//   onProgress({ done, total })  done・total は調べた記録の件数
//   戻り値: { moved, missing, failed, sourceLeft, aborted, failure }
//     missing:    ファイルが見つからなかった件数（記録は変えない）
//     sourceLeft: 移動先にコピーできたが、元のファイルを消せなかった件数
//     failure:    途中で続けられなくなったときの例外（それまでに移動した分は記録済み）
export const relocateImages = async (host, saveDir, { signal, onProgress, toError }) => {
  const result = { moved: 0, missing: 0, failed: 0, sourceLeft: 0, aborted: false, failure: null };
  try {
    const total = await countRecords('images');
    let done = 0;
    for await (const { scanned, moves } of pendingMoves(saveDir)) {
      for (let i = 0; i < moves.length; i += MOVE_BATCH_SIZE) {
        signal.throwIfAborted();
        const batch = moves.slice(i, i + MOVE_BATCH_SIZE);
        const { results, fatal } = await host.request('move', {
          root: saveDir,
          items: batch.map(({ from, to }) => ({ from, to })),
        });
        const updates = [];
        results.forEach((r, n) => {
          const { mediaId, from } = batch[n];
          if (r.status === 'moved') {
            updates.push({ mediaId, from, filename: r.path });
            result.sourceLeft += r.sourceLeft ? 1 : 0;
          } else {
            console.log('[porphyrio] file not moved', mediaId, from, r);
            result[r.status]++; // missing / failed
          }
        });
        await updateImageFiles(updates);
        result.moved += updates.length;
        if (fatal) {
          throw toError(fatal);
        }
        onProgress({ done: done + Math.floor((scanned * (i + batch.length)) / moves.length), total });
      }
      done += scanned;
      onProgress({ done, total: Math.max(total, done) });
    }
  } catch (e) {
    if (signal.aborted) {
      result.aborted = true;
    } else {
      console.error('[porphyrio] relocate error', e);
      result.failure = e;
    }
  }
  return result;
};
