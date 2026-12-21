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

// ---- 元ポスト情報の読み取り ----

// ポスト ID（Snowflake）から投稿日時（ミリ秒）を求める
const TWITTER_EPOCH = 1288834974657n;
const postedAtFromId = (postId) => {
  try {
    return Number((BigInt(postId) >> 22n) + TWITTER_EPOCH);
  } catch (e) {
    return null;
  }
};

// 本文要素をテキストにする（短縮表示のリンクは title の元 URL、絵文字画像は alt に置き換える）
const elementText = (el) => {
  const clone = el.cloneNode(true);
  clone.querySelectorAll('a[title]').forEach(a => {
    a.textContent = a.getAttribute('title');
  });
  clone.querySelectorAll('img[alt]').forEach(img => {
    img.replaceWith(document.createTextNode(img.getAttribute('alt')));
  });
  return clone.textContent;
};

// URL の /{screenName}/status/{postId}/photo/{n} からポストを特定し、
// ページ上の該当ポスト（article）から表示名と本文を読み取る
// ポストの URL・投稿者・日時は URL と ID から求めるため、DOM の構造が変わっても記録できる
// pathname を省略したときは現在の URL を使う（TL から直接開くときは画像リンクの href から求めたパスを渡す）
const capturePostInfo = (pathname = window.location.pathname) => {
  const m = pathname.match(/^\/([^/]+)\/status\/(\d+)/);
  if (!m) {
    return null;
  }
  const [, screenName, postId] = m;
  const post = {
    postId,
    url: `https://x.com/${screenName}/status/${postId}`,
    screenName,
    displayName: null,
    postedAt: postedAtFromId(postId),
    text: null,
    capturedAt: Date.now()
  };

  const statusPath = `/status/${postId}`;
  const linksToPost = (node) =>
    Array.from(node.querySelectorAll('a[href*="/status/"]')).some(l => l.getAttribute('href').includes(statusPath));
  const articles = Array.from(document.querySelectorAll('article')).filter(linksToPost);

  for (const article of articles) {
    // 表示名: /{screenName} へのリンクのうち、@ で始まらないテキストを持つもの
    if (post.displayName == null) {
      const nameLink = Array.from(article.querySelectorAll('a[href]'))
        .filter(a => a.getAttribute('href').toLowerCase() === `/${screenName.toLowerCase()}`)
        .find(a => a.textContent.trim() && !a.textContent.trim().startsWith('@'));
      if (nameLink) {
        post.displayName = nameLink.textContent.trim();
      }
    }
    // 本文: lang 属性を持つ要素のうち、引用ポストではなくこのポストに属するもの
    // （最も近い「ポストへのリンクを含む祖先」に、このポストへのリンクがあるものをこのポストの本文とみなす）
    if (post.text == null) {
      const textEl = Array.from(article.querySelectorAll('[lang]')).find(el => {
        for (let node = el.parentElement; node && node !== article.parentElement; node = node.parentElement) {
          if (node.querySelector('a[href*="/status/"]')) {
            return linksToPost(node);
          }
        }
        return false;
      });
      if (textEl) {
        post.text = elementText(textEl).trim();
      }
    }
  }
  // 本文のない画像だけのポストでは本文の要素（[lang]）自体が存在せず、そのポストの DOM だけでは
  // 「本文がない」と「DOM の変更で読み取れない」を区別できない。
  // そのため、ポストやほかの要素が読めているかを見て、DOM 変更の疑いがあるときだけ警告する
  if (articles.length === 0) {
    console.warn('[porphyrio] post article not found:', postId);
  } else if (post.displayName == null) {
    console.warn('[porphyrio] post display name not found:', postId);
  }
  if (post.text == null) {
    // ほかのポストの article が表示されていて、そのどれにも [lang] がない:
    // 本文の目印（lang 属性）が使われなくなった疑い
    // （photo ページを直接開いたときなど、このポストの article しかないページでは判定できないため警告しない）
    const allArticles = Array.from(document.querySelectorAll('article'));
    const hasOtherArticles = allArticles.length > articles.length;
    if (articles.length > 0 && hasOtherArticles && !allArticles.some(a => a.querySelector('[lang]'))) {
      console.warn('[porphyrio] no post text ([lang]) found on page:', postId);
    }
    // 上記以外は本文のないポストとみなし、空文字で記録する
    post.text = '';
  }
  return post;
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
      // ポスト内の何枚目か（スライドの位置。1枚画像は 1）
      const item = img.closest('[role="listitem"]');
      const index = item ? Array.from(item.parentElement.children).indexOf(item) + 1 : 1;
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
        images.push({ src, index });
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

// 画像（{ src, index }）をオリジナルサイズで新規タブに開く
const sendOpenOriginalImages = (images, post) => {
  console.log('[porphyrio] opening original images, total:', images.length);

  // 各画像URLに name=orig を追加して新規タブで開く
  images.forEach(({ src, index }) => {
    const originalUrl = setOriginalParam(src);

    if (originalUrl) {
      console.log('[porphyrio] sending message to open:', originalUrl);

      chrome.runtime.sendMessage({
        action: 'openOriginalImage',
        url: originalUrl,
        index,
        post
      });
    }
  });
};

// ダイアログ内の全画像をオリジナルサイズで新規タブに開き、ダイアログを閉じる
const openOriginalImages = async () => {
  // 元ポスト情報（スライドを進める前の URL から読み取る）
  const post = capturePostInfo();
  console.log('[porphyrio] post info:', post);

  // 画像を収集
  const images = await collectAllImages();

  if (images.length === 0) {
    console.warn('[porphyrio] no images collected');
    return;
  }

  sendOpenOriginalImages(images, post);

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

// ポスト内のサムネイルから全画像の URL を読み取る
// TL・ポスト画面ではポストの画像がすべて（2枚以上はカルーセルに）並び、各画像は /{screenName}/status/{postId}/photo/{n} のリンクに入っている
// 読み取れたのが 1..N の連番で、動画を含まない場合のみ「全画像が揃った」とみなす
// それ以外（動画を含む、画像が読み込まれていない等）は null を返し、Media Viewer を開く方法にフォールバックする
const collectImagesFromArticle = (article, photoLink) => {
  const m = photoLink.getAttribute('href').match(/^(\/[^/]+\/status\/\d+)\/photo\//);
  if (!m) {
    return null;
  }
  const postPath = m[1];
  const prefix = `${postPath}/photo/`;
  // 同じポストの画像リンクのみ（引用ポストの画像は postId が違う）
  const links = Array.from(article.querySelectorAll('a[href*="/photo/"]'))
    .filter(l => l.getAttribute('href').startsWith(prefix));

  const byIndex = new Map();
  for (const link of links) {
    const index = Number(link.getAttribute('href').slice(prefix.length));
    const img = link.querySelector('img[src*="pbs.twimg.com/media/"]');
    if (!Number.isInteger(index) || index < 1 || !img) {
      return null;
    }
    byIndex.set(index, img.getAttribute('src'));
  }
  if (byIndex.size === 0 || [...byIndex.keys()].some(i => i > byIndex.size)) {
    return null; // 欠番がある（動画など画像以外のメディアが間にある）
  }

  // 2枚以上の画像は横スクロールのカルーセルに並ぶ（2026-12時点、画像リンクの共通の親がスライドの並び）
  // 画像リンクを持たないスライド（動画・読み込み前のスライドなど）がある場合はフォールバックする
  if (links.length > 1) {
    let slides = links[0].parentElement;
    while (slides !== article && !links.every(l => slides.contains(l))) {
      slides = slides.parentElement;
    }
    if (Array.from(slides.children).some(slide => !links.some(l => slide.contains(l)))) {
      return null;
    }
  }

  // 動画を含む場合は、動画が最後にあると欠番にならないためフォールバックする
  // 画像と同じポストの動画のみ見る（引用ポストは入れ子の article になるため、画像リンクに最も近い article で比べる）
  const mediaArticle = photoLink.closest('article');
  const hasVideo = Array.from(mediaArticle.querySelectorAll('video, [data-testid="videoPlayer"], a[href*="/video/"]'))
    .some(v => v.closest('article') === mediaArticle);
  if (hasVideo) {
    return null;
  }

  return {
    postPath,
    images: [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([index, src]) => ({ src, index }))
  };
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

    // （article 要素は再利用されることがあるため、クリック時点の画像リンクを探す）
    const article = button.closest('article');
    const photoLink = article?.querySelector('a[href*="/photo/"]');
    if (!photoLink) {
      console.warn('[porphyrio] photo link not found');
      return;
    }

    // ポスト内から全画像の URL が読み取れる場合は、Media Viewer を開かずに直接開く
    const collected = collectImagesFromArticle(article, photoLink);
    if (collected) {
      const post = capturePostInfo(collected.postPath);
      console.log('[porphyrio] opening directly from post:', collected.images.length, post);
      sendOpenOriginalImages(collected.images, post);
      return;
    }

    // 読み取れない場合は、ポストの画像をクリックして Media Viewer を開く
    console.log('[porphyrio] falling back to media viewer');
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
