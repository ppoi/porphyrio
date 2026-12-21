import { getThumb, putThumb } from './db.js';

// 保存履歴のサムネイル（縮小版）（Service Worker と履歴ページで共用する ES モジュール）
//
// 縮小版は履歴ページのカードの画像枠（220×160px）に合わせて中央を切り抜いた WebP にし、IndexedDB の thumbs に入れる
//   - 保存時: Service Worker が X の画像から作る
//   - 縮小版がない記録（この機能より前の記録・保存時に作れなかった記録）: 履歴ページで表示したときに作る
// 将来、保存先フォルダを読めるようになったら（#17）、loadThumbnail() だけを保存ファイルから読む方式に差し替える

export const THUMB_WIDTH = 220;
export const THUMB_HEIGHT = 160;
const THUMB_TYPE = 'image/webp';
const THUMB_QUALITY = 0.8;

export const mediaUrl = (image, name) => `https://pbs.twimg.com/media/${image.mediaId}?format=${image.ext}&name=${name}`;

// 画像を縮小版にする（中央を切り抜いて THUMB_WIDTH × THUMB_HEIGHT にする）
export const createThumbnail = async (blob) => {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.max(THUMB_WIDTH / bitmap.width, THUMB_HEIGHT / bitmap.height);
    const sw = THUMB_WIDTH / scale;
    const sh = THUMB_HEIGHT / scale;
    const canvas = new OffscreenCanvas(THUMB_WIDTH, THUMB_HEIGHT);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, (bitmap.width - sw) / 2, (bitmap.height - sh) / 2, sw, sh, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
    return await canvas.convertToBlob({ type: THUMB_TYPE, quality: THUMB_QUALITY });
  } finally {
    bitmap.close();
  }
};

// X の画像（name=small、長辺 680px 程度）から縮小版を作って記録する。元ポストが削除されていると失敗する
export const generateThumbnail = async (image) => {
  const res = await fetch(mediaUrl(image, 'small'));
  if (!res.ok) {
    throw new Error(`thumbnail fetch failed: ${res.status}`);
  }
  const thumb = await createThumbnail(await res.blob());
  await putThumb(image.mediaId, thumb);
  return thumb;
};

// 記録済みの縮小版を返す。なければ null
export const loadThumbnail = async (image) => {
  const record = await getThumb(image.mediaId);
  return record ? record.blob : null;
};
