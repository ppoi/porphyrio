import { addRecords, countRecords, listRecords } from './db.js';

// 保存履歴のバックアップ（書き出し）と復元
//
// ファイル形式（JSONL。1 行に 1 件の JSON）:
//   先頭行: { type: 'porphyrio-backup', version, createdAt }
//   記録:   { store: 'images' | 'posts' | 'thumbs', value }
//           thumbs の value.blob は { type, base64 } に変換する
//   最終行: { type: 'end' }（ファイルが途中で切れていないかの判定に使う）
// 年間約 10 万件（縮小版を含めて GB 単位）を前提に、全体をメモリに載せず一定件数ずつ処理する

const BACKUP_TYPE = 'porphyrio-backup';
const BACKUP_VERSION = 1;
const HEADER_MAX_BYTES = 64 * 1024;

// 書き出す順。書き出し中に保存された画像の元ポストが漏れないよう、images を posts より先に読む
const STORES = ['images', 'posts', 'thumbs'];
const KEY_PATHS = { images: 'mediaId', posts: 'postId', thumbs: 'mediaId' };
const BATCH_SIZES = { images: 1000, posts: 1000, thumbs: 200 };

// 利用者にそのまま見せられる理由を持つエラー
export class BackupFormatError extends Error {}

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const base64ToBlob = (base64, type) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type });
};

const toLine = (data) => `${JSON.stringify(data)}\n`;

// 記録を 1 行にする。縮小版の画像を読み取れないときは null
const recordToLine = async (store, value) => {
  if (store !== 'thumbs') {
    return toLine({ store, value });
  }
  try {
    const blob = { type: value.blob.type, base64: await blobToBase64(value.blob) };
    return toLine({ store, value: { ...value, blob } });
  } catch (e) {
    console.log('[porphyrio] backup thumbnail error', value.mediaId, e);
    return null;
  }
};

// 全履歴を writable（FileSystemWritableFileStream）に書き出す
// close() するまで選んだファイルには反映されないため、中止・失敗したときは abort() で書きかけを捨てる
//   onProgress({ done, total, closing })
//   戻り値: { images, posts, thumbs, failed }（failed は読み取れずに除いた縮小版の件数）
export const exportBackup = async (writable, { signal, onProgress }) => {
  try {
    const counts = await Promise.all(STORES.map(countRecords));
    const total = counts.reduce((a, b) => a + b, 0);
    const result = { images: 0, posts: 0, thumbs: 0, failed: 0 };
    let done = 0;
    onProgress({ done, total, closing: false });

    await writable.write(toLine({ type: BACKUP_TYPE, version: BACKUP_VERSION, createdAt: Date.now() }));
    for (const store of STORES) {
      const limit = BATCH_SIZES[store];
      let afterKey = null;
      let records;
      do {
        signal.throwIfAborted();
        records = await listRecords(store, { limit, afterKey });
        if (records.length === 0) {
          break;
        }
        afterKey = records[records.length - 1][KEY_PATHS[store]];
        const lines = (await Promise.all(records.map(r => recordToLine(store, r)))).filter(line => line != null);
        await writable.write(lines.join(''));
        result[store] += lines.length;
        result.failed += records.length - lines.length;
        done += records.length;
        // 書き出し中に保存された分だけ、最初に数えた件数を超えることがある
        onProgress({ done, total: Math.max(total, done), closing: false });
      } while (records.length === limit);
    }
    await writable.write(toLine({ type: 'end' }));
    signal.throwIfAborted();
    onProgress({ done, total: done, closing: true });
    await writable.close();
    return result;
  } catch (e) {
    await writable.abort().catch(() => {});
    throw e;
  }
};

// 先頭行を調べ、porphyrio の対応している形式のバックアップでなければ BackupFormatError を投げる
const checkHeader = async (file) => {
  const head = await file.slice(0, HEADER_MAX_BYTES).text();
  const end = head.indexOf('\n');
  let header = null;
  try {
    header = JSON.parse(end >= 0 ? head.slice(0, end) : head);
  } catch (e) {
    // 下の判定で弾く
  }
  if (!header || header.type !== BACKUP_TYPE || !Number.isInteger(header.version) || header.version < 1) {
    throw new BackupFormatError('porphyrio のバックアップファイルではありません');
  }
  if (header.version > BACKUP_VERSION) {
    throw new BackupFormatError(`対応していない新しい形式（バージョン ${header.version}）のバックアップです。拡張機能を更新してください`);
  }
};

// ファイルを少しずつ読み、行を配列で返す。bytes はここまでに読んだバイト数
async function* readLines(file) {
  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  let rest = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      bytes += value.byteLength;
      const lines = decoder.decode(value, { stream: true }).split('\n');
      lines[0] = rest + lines[0];
      rest = lines.pop();
      yield { lines, bytes };
    }
    rest += decoder.decode();
    yield { lines: rest ? [rest] : [], bytes };
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const isKey = (value) => typeof value === 'string' && value !== '';

// 1 行分のデータを、ストアに入れる記録に戻す。壊れているときは例外を投げる
const toRecord = ({ store, value }) => {
  if (!STORES.includes(store) || !value || !isKey(value[KEY_PATHS[store]])) {
    throw new Error('invalid record');
  }
  if (store === 'images') {
    // postId・savedAt がないと、履歴ページの一覧（インデックス）に出てこない
    if (!isKey(value.postId) || !Number.isFinite(value.savedAt)) {
      throw new Error('invalid image');
    }
    // downloadId は書き出した環境のダウンロード履歴の ID なので復元しない（履歴ページで保存パスから引き直す）
    const { downloadId, ...image } = value;
    return image;
  }
  if (store === 'posts') {
    // 履歴ページでリンクにするため、https 以外の URL は受け付けない
    if (value.url && !String(value.url).startsWith('https://')) {
      throw new Error('invalid post url');
    }
    return value;
  }
  if (!value.blob || typeof value.blob.base64 !== 'string') {
    throw new Error('invalid thumbnail');
  }
  return { ...value, blob: base64ToBlob(value.blob.base64, value.blob.type) };
};

// バックアップファイルから復元する。同じキーの記録が既にあればスキップする
// 形式が違うときは、何も書き込まずに BackupFormatError を投げる
//   onProgress({ bytes, totalBytes, added, skipped, errors })
//   戻り値: { added, skipped, errors, aborted, complete, failure }
//     complete: ファイルの最終行まで読めたか
//     failure:  途中で続けられなくなったときの例外（それまでに追加した記録は残る）
export const importBackup = async (file, { signal, onProgress }) => {
  await checkHeader(file);

  const result = { added: 0, skipped: 0, errors: 0, aborted: false, complete: false, failure: null };
  let store = null;
  let batch = [];
  const flush = async () => {
    if (batch.length === 0) {
      return;
    }
    const records = batch;
    batch = [];
    const { added, skipped } = await addRecords(store, records);
    result.added += added;
    result.skipped += skipped;
  };

  try {
    let isHeader = true;
    for await (const { lines, bytes } of readLines(file)) {
      for (const line of lines) {
        if (isHeader) {
          isHeader = false;
          continue;
        }
        if (line.trim() === '') {
          continue;
        }
        let data;
        let record;
        try {
          data = JSON.parse(line);
          if (data.type === 'end') {
            result.complete = true;
            continue;
          }
          record = toRecord(data);
        } catch (e) {
          result.errors++;
          console.log('[porphyrio] restore record error', line.slice(0, 200), e);
          continue;
        }
        if (data.store !== store) {
          await flush();
          store = data.store;
        }
        batch.push(record);
        if (batch.length >= BATCH_SIZES[store]) {
          await flush();
          signal.throwIfAborted();
        }
      }
      signal.throwIfAborted();
      onProgress({ bytes, totalBytes: file.size, ...result });
    }
    await flush();
  } catch (e) {
    if (signal.aborted) {
      result.aborted = true;
    } else {
      console.error('[porphyrio] restore error', e);
      result.failure = e;
    }
  }
  return result;
};
