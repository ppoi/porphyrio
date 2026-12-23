// 保存履歴の IndexedDB アクセス（Service Worker と履歴ページで共用する ES モジュール）
//
// ストア:
//   images: 保存した画像 1 件ごと（キー: mediaId）
//     { mediaId, postId, index, ext, filename, downloadId, savedAt, favoritedAt }
//     downloadId は chrome.downloads の ID（保存先フォルダを開くのに使う）。0.2.4 より前の記録と、補助アプリで保存・移動した記録にはない
//     favoritedAt はお気に入りにした日時（ミリ秒）。お気に入りでない記録にはない
//     インデックス: postId, savedAtMediaId（[savedAt, mediaId]、新しい順のページングに使う）
//   posts:  元ポスト 1 件ごと（キー: postId）。1 ポストに複数画像があるため画像と分けて持つ
//     { postId, url, screenName, displayName, postedAt, text, capturedAt }
//     インデックス: screenName, postedAt
//   thumbs: 履歴ページ用の縮小版 1 件ごと（キー: mediaId）。一覧の読み込みを軽く保つため images と分けて持つ
//     { mediaId, blob, createdAt }

const DB_NAME = 'porphyrio';
const DB_VERSION = 2;
const FAVORITES_SCAN_SIZE = 1000;

let dbPromise = null;

export const openDb = () => {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('images')) {
          const images = db.createObjectStore('images', { keyPath: 'mediaId' });
          images.createIndex('postId', 'postId');
          images.createIndex('savedAtMediaId', ['savedAt', 'mediaId']);
        }
        if (!db.objectStoreNames.contains('posts')) {
          const posts = db.createObjectStore('posts', { keyPath: 'postId' });
          posts.createIndex('screenName', 'screenName');
          posts.createIndex('postedAt', 'postedAt');
        }
        if (!db.objectStoreNames.contains('thumbs')) {
          db.createObjectStore('thumbs', { keyPath: 'mediaId' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        // 別の画面（Service Worker・履歴ページ）が DB を更新するときは接続を閉じ、次の呼び出しで開き直す
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
};

const promisify = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const txDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error);
});

export const getImage = async (mediaId) => {
  const db = await openDb();
  return promisify(db.transaction('images').objectStore('images').get(mediaId));
};

export const getPost = async (postId) => {
  const db = await openDb();
  return promisify(db.transaction('posts').objectStore('posts').get(postId));
};

// 画像と元ポストを 1 トランザクションで記録する
export const putSavedImage = async (image, post) => {
  const db = await openDb();
  const tx = db.transaction(['images', 'posts'], 'readwrite');
  tx.objectStore('images').put(image);
  tx.objectStore('posts').put(post);
  await txDone(tx);
};

// 記録に downloadId を書き足す（downloadId のない既存の記録を、履歴ページで引き直したとき）
export const setImageDownloadId = async (mediaId, downloadId) => {
  const db = await openDb();
  const tx = db.transaction('images', 'readwrite');
  const store = tx.objectStore('images');
  const image = await promisify(store.get(mediaId));
  if (image) {
    image.downloadId = downloadId;
    store.put(image);
  }
  await txDone(tx);
};

// お気に入りにする（favoritedAt は日時のミリ秒）・外す（null）
// 別のタブで削除された記録は作り直さず、例外を投げる
export const setImageFavorite = async (mediaId, favoritedAt) => {
  const db = await openDb();
  const tx = db.transaction('images', 'readwrite');
  const store = tx.objectStore('images');
  const image = await promisify(store.get(mediaId));
  if (!image) {
    throw new Error('記録が削除されています');
  }
  if (favoritedAt != null) {
    image.favoritedAt = favoritedAt;
  } else {
    delete image.favoritedAt;
  }
  store.put(image);
  await txDone(tx);
};

// ファイルを移動した記録のパスを、1 トランザクションで書き換える。updates は { mediaId, from, filename } の配列
// 移動中に削除された記録・パスが変わった記録には触れない
// downloadId は移動前のファイルを指すため取り除く
export const updateImageFiles = async (updates) => {
  if (updates.length === 0) {
    return;
  }
  const db = await openDb();
  const tx = db.transaction('images', 'readwrite');
  const store = tx.objectStore('images');
  for (const { mediaId, from, filename } of updates) {
    const image = await promisify(store.get(mediaId));
    if (image && image.filename === from) {
      const { downloadId, ...rest } = image;
      store.put({ ...rest, filename });
    }
  }
  await txDone(tx);
};

export const getThumb = async (mediaId) => {
  const db = await openDb();
  return promisify(db.transaction('thumbs').objectStore('thumbs').get(mediaId));
};

// 縮小版を記録する。作っている間に画像の記録が削除されていたら、縮小版だけが残らないよう何もしない
export const putThumb = async (mediaId, blob) => {
  const db = await openDb();
  const tx = db.transaction(['images', 'thumbs'], 'readwrite');
  if (await promisify(tx.objectStore('images').getKey(mediaId)) !== undefined) {
    tx.objectStore('thumbs').put({ mediaId, blob, createdAt: Date.now() });
  }
  await txDone(tx);
};

// 画像の記録と縮小版を削除する。画像の記録がすべてなくなったポストの記録も削除する
// 1 トランザクションで行い、途中で失敗したら何も削除しない。保存済みのファイルには触れない
export const deleteImages = async (mediaIds) => {
  const db = await openDb();
  const tx = db.transaction(['images', 'posts', 'thumbs'], 'readwrite');
  const images = tx.objectStore('images');
  const posts = tx.objectStore('posts');
  const thumbs = tx.objectStore('thumbs');

  const done = txDone(tx);
  try {
    const postIds = new Set();
    for (const mediaId of mediaIds) {
      const image = await promisify(images.get(mediaId));
      if (image) {
        postIds.add(image.postId);
        images.delete(mediaId);
      }
      thumbs.delete(mediaId);
    }
    for (const postId of postIds) {
      if (await promisify(images.index('postId').count(postId)) === 0) {
        posts.delete(postId);
      }
    }
  } catch (e) {
    // 例外だけではトランザクションは中断されず、それまでの削除が確定してしまうため、明示的に中断する
    done.catch(() => {});
    try {
      tx.abort();
    } catch (abortError) {
      // 要求の失敗により、既に中断されている
    }
    throw e;
  }
  await done;
};

// 保存日の範囲（ミリ秒）で絞り込んだ件数。範囲を省略すると全件数
export const countImages = async ({ savedFrom = null, savedTo = null } = {}) => {
  const db = await openDb();
  const store = db.transaction('images').objectStore('images');
  if (savedFrom == null && savedTo == null) {
    return promisify(store.count());
  }
  const lower = [savedFrom != null ? savedFrom : -Infinity];
  const upper = [savedTo != null ? savedTo : Infinity, []];
  if (indexedDB.cmp(lower, upper) > 0) {
    return 0;
  }
  return promisify(store.index('savedAtMediaId').count(IDBKeyRange.bound(lower, upper)));
};

// 投稿の情報を画像に付ける（同じポストは 1 回だけ読む）
const attachPosts = async (db, images) => {
  const store = db.transaction('posts').objectStore('posts');
  const cache = new Map();
  for (const image of images) {
    if (!cache.has(image.postId)) {
      cache.set(image.postId, await promisify(store.get(image.postId)));
    }
    image.post = cache.get(image.postId) || null;
  }
  return images;
};

// 保存日の新しい順に最大 limit 件を返す。after に前ページ最後の { savedAt, mediaId } を渡すと続きを返す
// savedFrom / savedTo（ミリ秒）で保存日を絞り込む
export const listImages = async ({ limit = 100, after = null, savedFrom = null, savedTo = null } = {}) => {
  const db = await openDb();
  const index = db.transaction('images').objectStore('images').index('savedAtMediaId');

  const lower = savedFrom != null ? [savedFrom] : null;
  let upper = savedTo != null ? [savedTo, []] : null; // [] は文字列より大きい（同じ savedAt の全件を含める）
  let upperOpen = false;
  if (after) {
    const afterKey = [after.savedAt, after.mediaId];
    if (!upper || indexedDB.cmp(afterKey, upper) < 0) {
      upper = afterKey;
      upperOpen = true;
    }
  }

  let range = null;
  if (lower && upper) {
    if (indexedDB.cmp(lower, upper) > 0) {
      return [];
    }
    range = IDBKeyRange.bound(lower, upper, false, upperOpen);
  } else if (lower) {
    range = IDBKeyRange.lowerBound(lower);
  } else if (upper) {
    range = IDBKeyRange.upperBound(upper, upperOpen);
  }

  const images = await new Promise((resolve, reject) => {
    const result = [];
    const req = index.openCursor(range, 'prev');
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || result.length >= limit) {
        resolve(result);
        return;
      }
      result.push(cursor.value);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  return attachPosts(db, images);
};

// お気に入りの画像をすべて返す（保存日の新しい順）
// インデックスがないため、保存日の範囲の記録を一定件数ずつ読んで探す
const listFavorites = async ({ savedFrom = null, savedTo = null }) => {
  const db = await openDb();
  const upper = [savedTo != null ? savedTo : Infinity, []];
  const favorites = [];
  let lower = [savedFrom != null ? savedFrom : -Infinity];
  let records = [];
  do {
    if (indexedDB.cmp(lower, upper) > 0) {
      break;
    }
    const index = db.transaction('images').objectStore('images').index('savedAtMediaId');
    records = await promisify(index.getAll(IDBKeyRange.bound(lower, upper, true), FAVORITES_SCAN_SIZE));
    favorites.push(...records.filter(image => image.favoritedAt != null));
    if (records.length > 0) {
      const last = records[records.length - 1];
      lower = [last.savedAt, last.mediaId];
    }
  } while (records.length === FAVORITES_SCAN_SIZE);
  return attachPosts(db, favorites.reverse());
};

// 投稿者・本文キーワードで絞り込んで、該当する画像をすべて返す（保存日の新しい順）
// favoritesOnly を指定すると、お気に入りだけに絞り込む（投稿者・キーワードがなければ images を全件走査する）
// 投稿者は posts.screenName インデックスで引く。キーワードはインデックスがないため posts を全件走査する
export const searchImages = async ({ screenName = '', keyword = '', savedFrom = null, savedTo = null, favoritesOnly = false } = {}) => {
  if (favoritesOnly && !screenName && !keyword) {
    return listFavorites({ savedFrom, savedTo });
  }
  const db = await openDb();
  const tx = db.transaction(['posts', 'images']);
  const posts = tx.objectStore('posts');

  let candidates;
  if (screenName) {
    candidates = await promisify(posts.index('screenName').getAll(screenName));
    if (candidates.length === 0) {
      // screen name は大文字小文字を区別しないため、一致しなければ全件から探す
      const lower = screenName.toLowerCase();
      candidates = (await promisify(posts.getAll())).filter(p => (p.screenName || '').toLowerCase() === lower);
    }
  } else {
    candidates = await promisify(posts.getAll());
  }
  if (keyword) {
    const needle = keyword.toLowerCase();
    candidates = candidates.filter(p =>
      (p.text || '').toLowerCase().includes(needle) ||
      (p.displayName || '').toLowerCase().includes(needle)
    );
  }

  const postsById = new Map(candidates.map(p => [p.postId, p]));
  const byPost = tx.objectStore('images').index('postId');
  const images = [];
  for (const postId of postsById.keys()) {
    const list = await promisify(byPost.getAll(postId));
    for (const image of list) {
      if (favoritesOnly && image.favoritedAt == null) continue;
      if (savedFrom != null && image.savedAt < savedFrom) continue;
      if (savedTo != null && image.savedAt > savedTo) continue;
      image.post = postsById.get(postId);
      images.push(image);
    }
  }
  images.sort((a, b) => b.savedAt - a.savedAt || (a.mediaId < b.mediaId ? 1 : -1));
  return images;
};

// ストアの全件数（バックアップの進み具合に使う）
export const countRecords = async (storeName) => {
  const db = await openDb();
  return promisify(db.transaction(storeName).objectStore(storeName).count());
};

// キーの順に最大 limit 件を返す。afterKey に前回最後のキーを渡すと続きを返す（バックアップ用）
export const listRecords = async (storeName, { limit, afterKey = null }) => {
  const db = await openDb();
  const range = afterKey != null ? IDBKeyRange.lowerBound(afterKey, true) : null;
  return promisify(db.transaction(storeName).objectStore(storeName).getAll(range, limit));
};

// まだない記録だけを 1 トランザクションで追加する。同じキーの記録があれば今ある方を残す（復元用）
export const addRecords = async (storeName, records) => {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  let added = 0;
  let skipped = 0;
  for (const record of records) {
    const req = store.add(record);
    req.onsuccess = () => {
      added++;
    };
    req.onerror = (ev) => {
      if (req.error.name === 'ConstraintError') {
        // 同じキーの記録がある。トランザクションは中断させずに続ける
        ev.preventDefault();
        ev.stopPropagation();
        skipped++;
      }
    };
  }
  await txDone(tx);
  return { added, skipped };
};
