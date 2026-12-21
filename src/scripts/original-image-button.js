'use strict';

console.log('[porphyrio] original-image-button.js loaded');

const STYLE_ELEMENT_ID = 'porphyrio-original-style';

const style = `.porphyrio-original {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 10000;
}
.porphyrio-original button {
  padding: 8px 16px;
  font-size: 14px;
  font-family: Roboto;
  border-radius: 8px;
  border-style: none;
  color: #292A60;
  background-color: #C0C1FF;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
}
.porphyrio-original button:hover {
  background-color: #E1E0FF;
}
.porphyrio-original button:active {
  box-shadow: 2px 2px 5px #A0A3FE;
}`;

const isPhotoPage = () => {
  // URL パターン: https://x.com/{username}/status/{tweetid}/photo/{imageno}
  // tweetid: Base64互換文字を含む可能性あり
  // imageno: 数字またはBase64互換文字
  const photoPagePattern = /https:\/\/x\.com\/[^/]+\/status\/[^/]+\/photo\/[^/]+/;
  const isPhoto = photoPagePattern.test(window.location.href);
  console.log('[porphyrio] isPhotoPage:', isPhoto, 'url:', window.location.href);
  return isPhoto;
};

const setOriginalParam = (urlString) => {
  try {
    const urlObj = new URL(urlString);
    urlObj.searchParams.set('name', 'orig');
    return urlObj.toString();
  } catch (e) {
    console.warn('[porphyrio] invalid url:', urlString, e);
    return null;
  }
};

// 現在表示中のスライド番号（URL末尾の /photo/{n}）
const currentPhotoIndex = () => {
  const m = window.location.pathname.match(/\/photo\/([^/]+)/);
  return m ? m[1] : null;
};

const collectAllImages = async () => {
  console.log('[porphyrio] starting to collect all images');

  const images = [];
  const seen = new Set();

  // ダイアログ要素を取得（2026-12時点: aria-label="Media Viewer"）
  const dialog = document.querySelector('div[role="dialog"]');
  if (!dialog) {
    console.warn('[porphyrio] dialog element not found');
    return [];
  }

  console.log('[porphyrio] dialog element found');

  // スライド（carousel 内の listitem）の総数。画像は遅延読み込みされるため、
  // 全スライド分の img が揃うまで「Next slide」で進める必要がある
  // 画像が1枚だけのポストでは carousel（list/listitem）自体が存在しないため、最低1とする
  const slideCount = () => Math.max(1, dialog.querySelectorAll('[role="list"] > [role="listitem"]').length);

  // 画像を抽出する関数
  // 旧構造: div[aria-label="Image"] img
  // 現構造: div[role="group"][aria-roledescription="carousel"] > [role="list"] > [role="listitem"] … img[alt="Image"]
  // 1枚画像: carousel なしで dialog 内に直接 img[alt="Image"] が置かれる
  const extractImages = () => {
    const hasCarousel = dialog.querySelector('[role="listitem"]') !== null;
    const imageElements = dialog.querySelectorAll(
      hasCarousel ? '[role="listitem"] img[src*="pbs.twimg.com/media/"]' : 'img[src*="pbs.twimg.com/media/"]'
    );
    console.log('[porphyrio] found image elements:', imageElements.length);

    // 同じ画像でも読み込み中は name=medium → name=large のように src が変わるため、
    // クエリを除いたパス（/media/{id}）で重複を判定する
    Array.from(imageElements).forEach(img => {
      const src = img.getAttribute('src');
      if (!src) {
        return;
      }
      let key;
      try {
        key = new URL(src, location.href).pathname;
      } catch (e) {
        key = src;
      }
      if (!seen.has(key)) {
        images.push(src);
        seen.add(key);
        console.log('[porphyrio] added image:', src);
      }
    });
  };

  // 初回：現在の画像を取得
  extractImages();

  // 次ボタンをクリックして画像を順次取得
  // 現構造では最後のスライドでも「Next slide」ボタンが消えないため、
  // 「全スライド分の画像が揃った」か「クリックしてもスライドが進まない」で終了する
  let clickCount = 0;
  while (images.length < slideCount()) {
    const nextBtn = dialog.querySelector('button[aria-label="Next slide"]');
    if (!nextBtn) {
      console.log('[porphyrio] no more next buttons, finished collecting images');
      break;
    }

    const before = currentPhotoIndex();
    console.log('[porphyrio] clicking next button, count:', clickCount + 1);
    nextBtn.click();

    // DOMが更新されるまで待機
    await new Promise(resolve => setTimeout(resolve, 500));

    extractImages();
    clickCount++;

    if (currentPhotoIndex() === before) {
      console.log('[porphyrio] slide did not advance, finished collecting images');
      break;
    }

    // 無限ループ防止（1ポストの画像は最大4枚だが余裕を持たせる）
    if (clickCount > 20) {
      console.warn('[porphyrio] safety limit reached');
      break;
    }
  }

  console.log('[porphyrio] collected total images:', images.length);
  return images;
};

// ダイアログ内の全画像をオリジナルサイズで新規タブに開き、ダイアログを閉じる
const openOriginalImages = async () => {
  // 画像を収集
  const imageUrls = await collectAllImages();

  if (imageUrls.length === 0) {
    console.warn('[porphyrio] no images collected');
    return;
  }

  console.log('[porphyrio] opening original images, total:', imageUrls.length);

  // 各画像URLに name=orig を追加して新規タブで開く
  imageUrls.forEach(url => {
    const originalUrl = setOriginalParam(url);

    if (originalUrl) {
      console.log('[porphyrio] sending message to open:', originalUrl);

      chrome.runtime.sendMessage({
        action: 'openOriginalImage',
        url: originalUrl
      });
    }
  });

  // 新規タブが作成されるまで待機してからダイアログを閉じる
  console.log('[porphyrio] waiting for tabs to be created');
  await new Promise(resolve => setTimeout(resolve, 500));

  // 閉じるボタンをクリック
  const closeBtn = document.querySelector('div[role="dialog"] button[aria-label="Close"]');
  if (closeBtn) {
    console.log('[porphyrio] clicking close button');
    closeBtn.click();
  } else {
    console.warn('[porphyrio] close button not found');
  }
};

const addOriginalImageButton = () => {
  console.log('[porphyrio] adding original image button');

  // 既存のボタンがあれば削除（重複防止）
  const existingContainer = document.querySelector('.porphyrio-original');
  if (existingContainer) {
    console.log('[porphyrio] removing existing button');
    existingContainer.remove();
  }

  // スタイルを追加（未追加の場合のみ。ボタンは再作成されるが style は使い回す）
  if (!document.getElementById(STYLE_ELEMENT_ID)) {
    const styleElement = document.createElement('style');
    styleElement.id = STYLE_ELEMENT_ID;
    styleElement.textContent = style;
    document.head.append(styleElement);
  }

  // コンテナを作成
  const container = document.createElement('div');
  container.classList.add('porphyrio-original');

  // ボタンを作成
  const button = container.appendChild(document.createElement('button'));
  button.setAttribute('type', 'button');
  button.textContent = 'Original';

  // ボタンクリックイベント
  button.addEventListener('click', async (ev) => {
    ev.preventDefault();
    console.log('[porphyrio] Original button clicked');
    await openOriginalImages();
  });

  document.body.append(container);
  console.log('[porphyrio] original image button added');
};

const removeOriginalImageButton = () => {
  const existingContainer = document.querySelector('.porphyrio-original');
  if (existingContainer) {
    console.log('[porphyrio] removing original image button');
    existingContainer.remove();
  }
};

// ---- TL / ポスト画面のアクションバーに置くオリジナル画像ボタン ----

const POST_BUTTON_CLASS = 'porphyrio-post-original';

// Material Symbols Outlined "preview" (FILL 0, wght 400, GRAD 0, opsz 24)
const PREVIEW_ICON_PATH = 'M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-480H200v480Zm280-80q-82 0-146.5-44.5T240-440q29-71 93.5-115.5T480-600q82 0 146.5 44.5T720-440q-29 71-93.5 115.5T480-280Zm0-60q56 0 102-26.5t72-73.5q-26-47-72-73.5T480-540q-56 0-102 26.5T306-440q26 47 72 73.5T480-340Zm0-100Zm0 60q25 0 42.5-17.5T540-440q0-25-17.5-42.5T480-500q-25 0-42.5 17.5T420-440q0 25 17.5 42.5T480-380Z';

const SVG_NS = 'http://www.w3.org/2000/svg';

// ブックマークボタン（未ブックマーク／ブックマーク済み、英語／日本語UI）
// aria-label は TL の未ブックマークが "Bookmark"、ブックマーク済みが "Remove bookmark"（小文字）、
// ポスト画面は "62 Bookmarks. Bookmark" のように変わるため、大文字小文字を区別せずに判定する
const findBookmarkButton = (article) =>
  Array.from(article.querySelectorAll('button[aria-label]')).find(b =>
    /bookmark|ブックマーク/i.test(b.getAttribute('aria-label'))
  );

// ダイアログ（Media Viewer）が開いて画像が読み込まれるまで待つ
const waitForMediaDialog = async (timeoutMs = 5000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const dialog = document.querySelector('div[role="dialog"]');
    if (dialog && isPhotoPage() && dialog.querySelector('img[src*="pbs.twimg.com/media/"]')) {
      return dialog;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return null;
};

const createPostButton = (bookmarkButton) => {
  // アイコンのみのボタン（ブックマークの右隣にある Share ボタン）の見た目をそのまま借りる
  // 2026-12時点: button.x-engagement-button > span.x-engagement-pill > svg
  //   TL:         pill が h-9 w-9 / アイコン 18.75px
  //   ポスト画面: pill が h-10 w-10 / アイコン 20px
  const row = bookmarkButton.closest('div.flex.shrink-0') || bookmarkButton.parentElement;
  const bookmarkWrapper = Array.from(row.children).find(c => c.contains(bookmarkButton));
  const template = bookmarkWrapper.nextElementSibling?.matches('button')
    ? bookmarkWrapper.nextElementSibling
    : bookmarkButton;
  const templatePill = template.querySelector('span');

  // ブックマークボタンと同じラッパー（TL では狭い幅で非表示になる @max-[290px]:hidden）で包む
  const wrapper = document.createElement('div');
  wrapper.className = bookmarkWrapper === bookmarkButton ? '' : bookmarkWrapper.className;
  wrapper.classList.add(POST_BUTTON_CLASS);

  const button = wrapper.appendChild(document.createElement('button'));
  button.type = 'button';
  button.className = template.className;
  button.setAttribute('aria-label', 'Show original images');
  button.title = 'Show original images';

  const pill = button.appendChild(document.createElement('span'));
  pill.className = templatePill ? templatePill.className : '';

  const svg = pill.appendChild(document.createElementNS(SVG_NS, 'svg'));
  svg.setAttribute('viewBox', '0 -960 960 960');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = svg.appendChild(document.createElementNS(SVG_NS, 'path'));
  path.setAttribute('d', PREVIEW_ICON_PATH);

  button.addEventListener('click', async (ev) => {
    // ポスト本体のクリック（ポスト画面への遷移）を発火させない
    ev.preventDefault();
    ev.stopPropagation();
    console.log('[porphyrio] post original button clicked');

    // ポストの画像をクリックして Media Viewer を開く
    // （article 要素は再利用されることがあるため、クリック時点の画像リンクを探す）
    const photoLink = button.closest('article')?.querySelector('a[href*="/photo/"]');
    if (!photoLink) {
      console.warn('[porphyrio] photo link not found');
      return;
    }
    photoLink.click();
    const dialog = await waitForMediaDialog();
    if (!dialog) {
      console.warn('[porphyrio] media dialog did not open');
      return;
    }
    await openOriginalImages();
  });

  row.insertBefore(wrapper, bookmarkWrapper);
};

const addPostButtons = () => {
  document.querySelectorAll('article').forEach(article => {
    // 画像付きのポストのみ（動画のみのポストは /photo/ リンクを持たない）
    const hasPhoto = article.querySelector('a[href*="/photo/"]') !== null;
    const existing = article.querySelector(`.${POST_BUTTON_CLASS}`);
    if (existing) {
      // article 要素が画像なしのポストに再利用された場合は取り除く
      if (!hasPhoto) {
        existing.remove();
      }
      return;
    }
    if (!hasPhoto) {
      return;
    }
    const bookmarkButton = findBookmarkButton(article);
    if (!bookmarkButton) {
      return;
    }
    createPostButton(bookmarkButton);
  });
};

// DOM の変更を監視して、dialog の追加・削除に対応
let postButtonsScheduled = false;
const observer = new MutationObserver(() => {
  // アクションバーのボタン追加（変更が続いても 1 フレームに 1 回だけ走査する）
  if (!postButtonsScheduled) {
    postButtonsScheduled = true;
    requestAnimationFrame(() => {
      postButtonsScheduled = false;
      addPostButtons();
    });
  }

  const dialog = document.querySelector('div[role="dialog"]');
  const button = document.querySelector('.porphyrio-original');
  const isPhotoPageNow = isPhotoPage();

  // dialog がある && photo ページ && ボタンがない → ボタン作成
  if (dialog && isPhotoPageNow && !button) {
    console.log('[porphyrio] photo page detected, adding button');
    addOriginalImageButton();
  }

  // (dialog がない OR photo ページではない) && ボタンがある → ボタン削除
  if ((!dialog || !isPhotoPageNow) && button) {
    console.log('[porphyrio] leaving photo page or dialog closed, removing button');
    removeOriginalImageButton();
  }
});

console.log('[porphyrio] starting MutationObserver');
observer.observe(document.body, {
  childList: true,
  subtree: true,
  attributes: false
});
