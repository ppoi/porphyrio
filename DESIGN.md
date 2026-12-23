# Porphyrio 技術設計書

## 機能概要

### オリジナル画像表示
- `https://x.com/*` の TL・ポスト画面で、画像付きポストのアクションバー（ブックマークボタンの左）に **Preview** ボタン（Material Symbols Outlined の `preview` アイコン）が表示されます
  - サイズ・色・ホバー表示は右隣の Share ボタンと同じ（TL: 36px / ポスト画面: 40px）
- **Preview ボタンの動作**: クリックすると、ポストの全画像のオリジナル版を新規タブで表示します（複数画像の場合、複数タブが開く）
  - タブは最後の画像から逆順に並べ（左から N, …, 2, 1）、1枚目のタブをウィンドウ内でアクティブにする。ウィンドウ自体は前面に出さない（下記「複数タブ作成」）
  - **直接開く**（`collectImagesFromArticle()`）: ポスト内の画像リンク（`/{screenName}/status/{postId}/photo/{n}`）の `img` から全画像 URL を読み取れた場合は、Media Viewer を開かずに開く
  - **フォールバック**（`openOriginalImages()`）: 次の場合は、ポストの画像をクリックして Media Viewer（`div[role="dialog"]`）を開き、スライドを送りながら全画像 URL を集め（`collectAllImages()`）、Media Viewer を閉じてから開く
    - 画像番号が 1..N の連番にならない（動画など画像以外のメディアが間にある、画像が読み込まれていない）
    - カルーセルに画像リンクのないスライドがある
    - 同じポストに動画がある
  - いずれも URL API で各画像 URL のクエリパラメータ `name` を `orig` に設定（既存パラメータがある場合は置き換え）してから開く
- Media Viewer を自分で開いている状態や、`/photo/{n}` の URL を直接開いた状態にはボタンを表示しない（Media Viewer を閉じてからポストの Preview ボタンを使う）

### 画像ダウンロード
- `https://pbs.twimg.com/media/*` のページにアクセスすると、画面左上に保存ボタン、右上に閉じるボタンが常に表示されます
- **保存ボタン**（Material Symbols `library_add`）: 表示されている画像を `Downloads/porphyrio/{投稿者}/{ポストID}_{n}.{拡張子}` に保存します（保存ダイアログは表示しません）
  - 保存先を設定している場合は、補助アプリを使って `{保存先}/{投稿者}/{ポストID}_{n}.{拡張子}` に保存します
  - 保存が完了するとアイコンが `library_add_check` に変わり、タブを自動で閉じます（ウィンドウの最後のタブでも閉じます）
  - 保存済みの画像は `library_add_check` で表示し、押すと保存せずにタブを閉じます
  - 元ポストが分からない画像（Preview ボタンを経由せずに画像 URL を開いた場合など）では表示しません
- **閉じるボタン**（Material Symbols `close`）: 現在のタブを閉じます
- **ダブルクリック保存**: 画像上でダブルクリックすると保存ボタンと同じ動作をします（保存済みならタブを閉じるだけ）

### 保存履歴
- 保存した画像ごとに、元ポストの情報（ポストの URL、投稿者、投稿日時、本文）を IndexedDB に記録します
- ポップアップの **保存履歴** ボタンで履歴ページ（`history.html`）を開きます
  - 保存日の新しい順にサムネイル・投稿者・投稿日時・保存日時・本文を表示し、ポストとオリジナル画像へのリンクを付けます
  - サムネイルは保存時に作った縮小版（220×160px の WebP）を表示します。元ポストが削除されてもサムネイルが残ります
  - 投稿者・本文（表示名を含む）・保存日・お気に入りで絞り込めます
  - 画像ごとにお気に入りを付け外しできます
  - 1 件ずつ、または選択した複数件の記録を削除できます。保存済みのファイルは削除しません
  - 全履歴を縮小版も含めて 1 つのファイルにバックアップし、そのファイルから復元できます（下記「`scripts/backup.js`」）
- 規模は年間約 10 万件を前提としています（下記「保存履歴の規模」）


## アーキテクチャ

### 概要
- **Manifest Version**: 3
- **ベースディレクトリ**: `src/`
- **拡張機能タイプ**: Chrome Extension (SPA対応)

---

## ファイル構成

### `manifest.json`
拡張機能の設定ファイル

**権限**:
- `downloads`: 画像ダウンロード機能に必要
- `nativeMessaging`: Downloads 以外のフォルダへの保存・ファイルの移動・エクスプローラーでの表示を、補助アプリに任せるため（下記「補助アプリ」）。Chrome が警告を表示する権限のため、追加時に承認が必要になることがある
- `tabs`: タブ操作（作成・アクティブ化・削除）と、同じ画像を開いているタブを URL で探すために必要
- `storage`: 保存前の元ポスト情報・保存中のダウンロードを `chrome.storage.session` に一時保存するため、画像の保存先を `chrome.storage.local` に記録するために必要
- `unlimitedStorage`: 保存履歴（IndexedDB）がブラウザの容量逼迫時に削除されないようにするため

**ホスト権限**:
- `https://pbs.twimg.com/*`: Service Worker・履歴ページから画像を読み込み、サムネイルの縮小版を作るため（コンテンツスクリプトで同じホストを対象にしているため、新しい権限の警告は出ない）

**リソース**:
- **ポップアップ**: `popup.html`（`scripts/popup.js`）
- **保存履歴ページ**: `history.html`（`scripts/history.js`）
- **アイコン**: `icon.png`
- **バックグラウンドワーカー**: `scripts/worker.js`（ES モジュール。`scripts/db.js`・`scripts/thumbnail.js` を import する）

**コンテンツスクリプト**:
- `scripts/save-button.js` 
  - 対象: `https://pbs.twimg.com/media/*`
  - 機能: 画像ダウンロード
- `scripts/original-image-button.js`
  - 対象: `https://x.com/*`
  - 機能: オリジナル画像表示（画像付きポストのアクションバーにボタンを表示）

---

### `scripts/save-button.js`

**機能**: 画像ダウンロード機能のコンテンツスクリプト

**UI/UXデザイン**:
- 画面左上に保存ボタン（`.porphyrio-save`）、右上に閉じるボタン（`.porphyrio-close`）を常に表示
- アイコンは Material Symbols Outlined（FILL 0 / wght 400 / GRAD 0 / opsz 24）をインライン SVG で描画（Web フォントは読み込まない）

**ボタン・要素**:

| 要素 | 動作 | 説明 |
|------|------|------|
| **保存ボタン** | クリック | 未保存: 保存する（完了後にワーカーがタブを閉じる）／保存済み: 保存せずにタブを閉じる／別のタブで保存中: 保存せずに待ち、完了したらタブを閉じる |
| **閉じるボタン** | クリック | ワーカーに `closeTab` を送ってタブを閉じる |
| **ダブルクリック** | 画像（`img`）上で実行 | 保存ボタンと同じ動作。ボタン上のダブルクリックでは発火しない |

**画像の状態**（読み込み時に `getImageStatus` でワーカーに問い合わせる）:

| 状態 | 保存ボタン | 条件 |
|------|------|------|
| `loading` | `library_add`（押せない） | 問い合わせ中 |
| `unsaved` | `library_add` | 未保存で、元ポスト情報がある |
| `saving` | `library_add`（押せない） | このタブまたは別のタブで保存中。ワーカーから `imageSaved` を受けると `saved` に、`imageSaveFailed` を受けると `unsaved` に変わる。失敗の通知に `message`（理由と対処）があれば、保存ボタンの下に表示する |
| `saved` | `library_add_check` | 保存履歴にある |
| `unavailable` | 非表示 | 未保存で、元ポスト情報がない。ダブルクリック保存も無効 |

- 押せない状態は `aria-disabled="true"` と不透明度 0.6 で表す。押しても何もしない（多重実行の防止）

**処理フロー**:
```
1. 画像 ID（/media/{id}）で保存状態を問い合わせる
2. 保存ボタン/ダブルクリック時に chrome.runtime.sendMessage({ action: 'saveImage', imageUrl })
3. バックグラウンドワーカーがダウンロードし、完了時に保存履歴へ記録
4. 完了通知（imageSaved）で library_add_check 表示。1 秒後にワーカーがタブを閉じる
```

**同じ画像を複数のタブで開いているとき**（完了・失敗の通知は、同じ画像のすべてのタブに届く）:
- 保存を実行し、別のタブで保存中（`reason: 'saving'`）と応答されたタブは、`waitingForOtherTab` を立てて待つ。`imageSaved` を受けたら `closeTab` で閉じる
- 保存を実行していないタブは、`imageSaved` を受けると `saved` の表示に変わるだけで、閉じない
- `imageSaveFailed` は、`saving` と `loading` のタブだけが受け付けて `unsaved` になる（もう一度保存できる）。それ以外の状態のタブは変わらない
- 通知は `saveImage` / `getImageStatus` の応答より先に届くことがある。そのときは通知で決まった状態を優先し、応答の `saving` で上書きしない。保存を実行したタブは、すでに `saved` ならその時点で閉じる

**スタイル**:
- **ボタン**: 32×32px の円（`border-radius: 50%`）、画面の端から 16px
  - 背景: 不透明度 80% の黒（`rgba(0, 0, 0, 0.8)`）、ホバー時 `rgba(48, 48, 48, 0.8)`
  - 前景（アイコン）: 白、20px

**デバッグ機能**:
- コンソールログ出力: `[porphyrio]` プレフィックス付き

---

### `scripts/original-image-button.js`

**機能**: オリジナル画像表示機能のコンテンツスクリプト

**URL チェック** (`isPhotoPage()` 関数):
- フォールバック時に、Media Viewer が開いたか（URL が photo ページになったか）を確かめるために使う（`waitForMediaDialog()`）
- URL パターン: `https://x.com/{username}/status/{tweetid}/photo/{imageno}`
- 正規表現: `/https:\/\/x\.com\/[^/]+\/status\/[^/]+\/photo\/[^/]+/`
- Base64互換文字を含むID形式に対応
- 将来のID形式変更にも耐性あり

**監視・検出**:
- `MutationObserver` で DOM 変更を常時監視
- 1フレームに1回 `addPostButtons()` を実行し、画像付きポストのアクションバーにボタンを追加

**アクションバーのボタン** (`addPostButtons()` / `createPostButton()`):
- 対象: `article` 要素のうち `a[href*="/photo/"]`（画像リンク）とブックマークボタンを持つもの
  - ブックマークボタン: `aria-label` が `/bookmark|ブックマーク/i` に一致する `button`
    - TL: 未ブックマークは `Bookmark`、ブックマーク済みは `Remove bookmark`（小文字）
    - ポスト画面: `62 Bookmarks. Bookmark` のように件数付き
  - 追加済み判定: `.porphyrio-post-original`。article が画像なしポストに再利用された場合は取り除く
- 配置: ブックマークボタンを包む要素の直前（同じ `div.flex.shrink-0` の行内）。ラッパーにはブックマーク側ラッパーの class を複製（TL では `@max-[290px]:hidden`）
- 見た目: 右隣の Share ボタンの `button` と内側 `span`（`x-engagement-pill`）の class を複製し、svg だけ `preview` アイコン（viewBox `0 -960 960 960`、`fill="currentColor"`）に差し替え
- クリック（ポスト本体のクリックによる画面遷移は `preventDefault()` / `stopPropagation()` で止める）:
  1. `collectImagesFromArticle()` でポスト内から全画像 URL を読み取る
     - 同じポストの画像リンク（`/{screenName}/status/{postId}/photo/` で始まる `a`）の中の `img[src*="pbs.twimg.com/media/"]` を読む（引用ポストの画像は postId が違うため除かれる）
     - 次のいずれかに当たれば `null`（フォールバック）: リンクに `img` がない、番号が 1..N の連番でない、カルーセルに画像リンクのないスライドがある、同じポスト（画像リンクに最も近い `article`）に `video` / `[data-testid="videoPlayer"]` / `a[href*="/video/"]` がある
  2. 読み取れた場合: 画像リンクのパスから `capturePostInfo()` で元ポスト情報を読み取り、`sendOpenOriginalImages()` で開く（Media Viewer は開かない）
  3. 読み取れない場合（フォールバック）: ポスト内の最初の `a[href*="/photo/"]` をクリック → `waitForMediaDialog()` で dialog が開き画像が読み込まれるまで最大 5 秒待機 → `openOriginalImages()`
- DOM 構造（2026-12 時点）:
  ```
  div.flex.shrink-0.items-center                      … 右側のボタン行
    button[aria-label="Explain this post"]            … TL のみ
    div.@max-[290px]:hidden（ポスト画面は class なし）
      span.contents > button[aria-label="Bookmark"]   … ポスト画面は "62 Bookmarks. Bookmark"
    button[aria-label="Share"]
      span.x-engagement-pill.h-9.w-9 > svg            … ポスト画面は h-10 w-10 / svg 20px
  ```

**collectAllImages() 関数** (async/await):

Preview ボタンのフォールバック時に、開いた Media Viewer から非同期で全画像 URL を収集する関数

```javascript
collectAllImages() {
  1. div[role="dialog"] 要素を取得
  2. 画像URL取得
     - カルーセルあり: [role="listitem"] img[src*="pbs.twimg.com/media/"]
     - カルーセルなし（1枚画像）: dialog 内の img[src*="pbs.twimg.com/media/"]
  3. Set に格納（重複回避）
     - 判定キーはクエリを除いたパス（/media/{id}）。読み込み中に src が
       name=medium → name=large と変わるため、src 全体で判定すると同じ画像が2回入り、
       1枚画像でも同じ画像のタブが2つ開いてしまう
  4. 取得済み画像数 < スライド数 の間、以下を繰り返す
     - スライド数 = [role="list"] > [role="listitem"] の数（カルーセルなしは 1）
     - button[aria-label="Next slide"] が無ければ終了
     → クリック実行
     → 500ms 待機（DOM更新待ち）
     → 画像抽出
     → URL の /photo/{n} が変化していなければ終了（スライドが進まない）
     → クリック回数が 20 を超えたら終了（安全装置）
  5. 全画像 URL 配列を返却
}
```

**DOM 構造（2026-12 時点）**:
- dialog: `div[role="dialog"]`（`aria-label="Media Viewer"`）
- 複数画像: `div[role="group"][aria-roledescription="carousel"] > [role="list"] > [role="listitem"]` … `img[alt="Image"]`
- 1枚画像: carousel（list/listitem）は存在せず、dialog 内に直接 `img[alt="Image"]` が置かれる
- 最後のスライドでも `Next slide` ボタンは消えないため、ボタンの有無だけでは終了判定できない

**処理フロー**（Preview ボタンのフォールバック時。`openOriginalImages()`）:

```
[Preview ボタンクリック → ポスト内から全画像を読み取れない]
  ↓
ポストの画像をクリックして Media Viewer を開き、画像が読み込まれるまで待つ（最大 5 秒）
  ↓
capturePostInfo() で元ポスト情報を読み取る（スライドを進める前の URL から）
  ↓
collectAllImages() 実行
  ├─ dialog から表示中の画像を取得
  ├─ Next ボタンクリック
  ├─ 500ms 待機
  ├─ 遅延読み込みされた画像を取得
  ├─ ...（繰り返し）
  └─ 全スライド分取得 / スライドが進まない / Next ボタンなし / 20回超過 → 終了
  ↓
closeMediaDialog(): Close ボタン（div[role="dialog"] button[aria-label="Close"]）をクリックし、
ダイアログが閉じて元のページに戻るまで待つ（最大 2 秒）
  ↓
URL API で name=orig を設定
  ↓
chrome.runtime.sendMessage() で全画像を 1 つのメッセージで送信
  ↓
バックグラウンドワーカーが新規タブを作成し、1枚目のタブをアクティブにする
```

**フォールバック時の処理**:
- `collectAllImages()` で全画像 URL を非同期に取得
- URL API を使用してクエリパラメータ `name` を `orig` に設定（既存パラメータ重複回避）
- dialog 内の Close ボタン（`div[role="dialog"] button[aria-label="Close"]`）をクリックし、dialog がなくなり URL が photo ページでなくなるまで待つ（`closeMediaDialog()`）
  - 画像のタブがアクティブになると x.com のタブは背面に回り、タイマーや描画が抑制されるため、タブを開く前に閉じる
  - Close ボタンが見つからない場合や、2 秒以内に閉じない場合は warn ログを出力し、画像はそのまま開く
- 全画像を `chrome.runtime.sendMessage()` で 1 つのメッセージにまとめてバックグラウンドワーカーに送信

**重要な仕様**:
- **URL チェック**: Media Viewer が開いたことを `/status/*/photo/*` パターンで確認
- **Set で重複管理**: 同一画像（`/media/{id}` が同じもの）を複数回追加しない
- **500ms 待機** (collectAllImages内): X の SPA で DOM が更新されるまでの時間
- **最大 2 秒待機** (closeMediaDialog内): 100ms ごとに、ダイアログが閉じて元のページに戻ったかを確認する
- **最大20回制限**: 無限ループ防止（1ポストの画像は最大4枚だが余裕を持たせる）
- **スライド前進チェック**: クリック後に URL の `/photo/{n}` が変わらなければ終了
- **URL API 使用**: クエリパラメータの重複を回避

**デバッグ機能**:
- コンソールログ出力: `[porphyrio]` プレフィックス付き
- ログ内容:
  - `[porphyrio] dialog element found`
  - `[porphyrio] clicking next button, count: N`
  - `[porphyrio] collected total images: X`

---

### `scripts/worker.js`

**機能**: バックグラウンド処理（ServiceWorker）

**メッセージ**（`message.action` で振り分け。応答は `sendResponse` で非同期に返す）:

| action | 送信元 | 内容 |
|------|------|------|
| `openOriginalImages` | original-image-button.js | `{ images: [{ url, index }], post }`。全画像の元ポスト情報を `ctx:{mediaId}` に一時保存し、新規タブで逆順に開いて 1枚目をアクティブにする |
| `getImageStatus` | save-button.js | `{ mediaId }` → `{ saved, saving, hasContext }` |
| `saveImage` | save-button.js | `{ imageUrl }` → `{ ok, reason, message }`（`message` は利用者に見せる理由と対処。補助アプリで保存できなかったときだけ） |
| `closeTab` | save-button.js | 送信元タブを閉じる |

**`chrome.storage.session` のキー**（Service Worker は止まることがあるため、メモリではなくここに持つ）:
- `ctx:{mediaId}`: Preview ボタン（アクションバー）で開いた画像の元ポスト情報 `{ post, index, ext }`。保存完了時に削除
- `pending:{mediaId}`: Downloads に保存中の画像（二重保存の防止）。履歴に記録した後、または失敗したときに削除する。記録より前に消すと、その間に別のタブから二重に保存できてしまうため
- `dl:{downloadId}`: 保存中のダウンロードと記録する内容、送信元タブ

補助アプリで保存中の画像は、メモリの `savingWithHost`（`Set`）に持つ。Service Worker が止まると保存も止まるため、`storage` に残すと「保存中」のまま戻らなくなる

`getImageStatus()` は、保存中の印（`pending`・`savingWithHost`）を読んだ後に履歴を読む。逆の順だと、間に記録が終わったときに、保存済みでも保存中でもないと判定してしまう

**タブへの通知** (`notifyTabs()`): `imageSaved`（`{ mediaId }`）と `imageSaveFailed`（`{ mediaId, message }`）は、保存を始めたタブだけでなく、同じ画像を開いているすべてのタブに送る。タブは `chrome.tabs.query()` で `https://pbs.twimg.com/media/{mediaId}*` の URL から探す（前方一致のため、受け取った側でも `mediaId` を確かめる）

**処理タイプ1: 画像の保存** (`saveImage`)

```
[メッセージ受信: { action: 'saveImage', imageUrl }]
  ↓
保存済み（IndexedDB）または保存中（pending）？ → YES: 保存しない（reason: saved / saving）
元ポスト情報（ctx）がない？                    → YES: 保存しない（reason: no-context）
保存先（storage.local の saveDir）を設定している？ → YES: 補助アプリで保存する（下記）
  ↓
chrome.downloads.download({
  url, filename: 'porphyrio/{screenName}/{postId}_{index}.{ext}',
  saveAs: false, conflictAction: 'overwrite'
})
  ↓
chrome.downloads.onChanged
  ├─ complete: 実際のファイルパスを取得 → images（downloadId を含む）/ posts に記録 → pending を削除 → 同じ画像のタブに imageSaved を通知
  │            → X の画像（name=small）から縮小版を作って thumbs に記録（失敗しても履歴ページで作り直す）
  │            → 1 秒後に送信元タブを削除（ウィンドウの最後のタブでも削除する）
  │            （記録に失敗したら pending を削除し、理由を付けて imageSaveFailed を通知。タブは閉じない）
  └─ interrupted: 記録しない → pending を削除 → 同じ画像のタブに imageSaveFailed を通知
```

**保存先を設定している場合** (`saveToFolder()`):
1. 補助アプリに接続し、保存先を使えることを確かめる（使えないときに画像を取得しないため、取得より先に行う）
2. `pbs.twimg.com` から画像を取得し、8MiB ずつ補助アプリに渡して保存する
3. 返された絶対パスを `images.filename` に記録する（`downloadId` は付けない）。以降は Downloads に保存したときと同じ（`finishSave()`）

- どこかで失敗したら記録せず、`imageSaveFailed` に `message` を付けて同じ画像のタブに知らせる。タブは閉じない。**Downloads への自動切り替えはしない**（ファイルが散らばるため）
- 投稿者名が Windows の予約名（`com1` など）のときは、フォルダ名の先頭に `_` を付ける

**処理タイプ2: オリジナル画像表示** (`openOriginalImages`)

```
[メッセージ受信: { action: 'openOriginalImages', images: [{ url: "...?name=orig", index }], post }]
  ↓
chrome.storage.session に全画像の ctx:{mediaId} = { post, index, ext } を保存
  ↓
index の降順に 1 つずつ、作成完了を待ちながら
chrome.tabs.create({ url, active: false, windowId: 送信元タブのウィンドウ })
  ↓
最後に開けたタブ（index が最小）を chrome.tabs.update(tabId, { active: true }) でアクティブにする
```

**タブ自動クローズの仕様**:
- 条件:
  1. 保存が完了し、履歴（`images` / `posts`）に記録できた（Downloads・補助アプリのどちらに保存したときも同じ）
  2. 送信元タブが存在
- ウィンドウに残っているタブの数は条件にしない。最後のタブを閉じるとウィンドウも閉じ、他にウィンドウがなければ Chrome が終了することがある
  - ファイルの保存と履歴の記録が終わってから閉じるため、どちらも失われない
  - 縮小版は完了を待たないため、作り終わる前に Chrome が終了することがある。そのときは履歴ページで表示したときに作り直す
- 動作:
  - 履歴の記録後 **1秒待機**（保存済みのアイコンを確認できるようにするため）
  - その後タブを削除
- 同じ画像の別のタブで、保存中に保存を実行して待っていたタブは、`imageSaved` を受けて自分で `closeTab` を送って閉じる（待ち時間なし）。保存を始めたタブを先に手動で閉じていても閉じる。保存を実行していないタブは閉じない

**複数タブ作成**:
- 並びは左から N, …, 2, 1。右側のタブから順に見ていくと 1枚目から見られるようにするため
- 画像ごとにメッセージを分けると並行して処理され、作成順が保証されないため、1 つのメッセージで受け取って順番に作る
- Preview ボタンを押したウィンドウ（`sender.tab.windowId`）に開く。指定しないと、最後にアクティブだったウィンドウに開いてしまう
- `chrome.windows.update()` は呼ばない（別のウィンドウで作業中でも前面に出さない）
- 一部のタブを開けなかった場合はログに出し、残りの画像を開く。アクティブにするのは、開けた画像のうち `index` が最小のもの
- `index` はポスト内の位置のまま扱う（ファイル名と履歴に使うため、開く順に振り直さない）

**デバッグ機能**:
- コンソールログ出力: `[porphyrio]` プレフィックス付き

---

### 元ポスト情報の読み取り（`original-image-button.js` の `capturePostInfo()`）

Preview ボタン（アクションバー）を押した時点で読み取り、`openOriginalImages` に付けて送る。
直接開く場合は画像リンクの `href` から求めたパス、フォールバック時は Media Viewer を開いたときの URL（`location.pathname`）を使う。

| 項目 | 取得元 |
|------|------|
| `postId`, `screenName`, `url` | URL の `/{screenName}/status/{postId}/photo/{n}` |
| `postedAt` | ポスト ID（Snowflake）から算出: `(id >> 22) + 1288834974657` ミリ秒 |
| `displayName` | 該当ポストの `article` 内で `/{screenName}` へのリンクのうち、`@` で始まらないテキスト |
| `text` | 該当ポストの `article` 内の `[lang]` 要素。引用ポストの本文を除くため、「最も近い `/status/` リンクを含む祖先」にこのポストへのリンクがあるものを選ぶ。短縮リンクは `title` の元 URL、絵文字画像は `alt` に置き換える |
| `index`（画像ごと） | 直接開く場合は画像リンクの `/photo/{n}`、フォールバック時は Media Viewer のカルーセルの `[role="listitem"]` の位置（1枚画像は 1） |

- 該当ポストの `article` は、`a[href*="/status/{postId}"]` を含む `article`（TL・ポスト画面・Media Viewer の背後）
- 本文が見つからない場合（画像のみのポスト）は空文字で記録する
  - 本文のないポストでは `[lang]` 要素自体が存在せず、そのポストの DOM だけでは「本文がない」と「DOM の変更で読み取れない」を区別できない。そのため、本文がないこと自体では警告せず、次の場合だけ DOM 変更の疑いとして `console.warn` を出す（記録する値は変えない）

    | 条件 | 警告 |
    |------|------|
    | 該当ポストの `article` が 1 件も見つからない | `post article not found` |
    | `article` は見つかったが表示名が取れない | `post display name not found` |
    | 本文が見つからず、該当ポスト以外の `article` があり、ページのどの `article` にも `[lang]` がない | `no post text ([lang]) found on page` |

  - photo ページを直接開いたときなど、該当ポストの `article` しか表示されていないページでは、`[lang]` が使われなくなったかを判定できないため、本文についての警告は出さない
  - 本文のあるポストが 1 件も表示されていないページでは、3 つ目の警告が誤って出ることがある（まれなため許容）
- TL で「さらに表示」で省略されている長いポストは、表示されている部分のみ記録される

---

### `scripts/db.js`

保存履歴の IndexedDB アクセス。Service Worker と履歴ページで共用する ES モジュール。

**DB**: `porphyrio`（version 2。version 2 で `thumbs` を追加）

| ストア | キー | 項目 | インデックス |
|------|------|------|------|
| `images` | `mediaId` | `postId`, `index`, `ext`, `filename`（実際の保存パス）, `downloadId`（`chrome.downloads` の ID。0.2.4 より前の記録と、補助アプリで保存・移動した記録にはない）, `savedAt`, `favoritedAt`（お気に入りにした日時。お気に入りでない記録にはない） | `postId`, `savedAtMediaId`（`[savedAt, mediaId]`） |
| `posts` | `postId` | `url`, `screenName`, `displayName`, `postedAt`, `text`, `capturedAt` | `screenName`, `postedAt` |
| `thumbs` | `mediaId` | `blob`（縮小版の WebP）, `createdAt` | なし |

- 1 ポストに複数画像があるため、本文などはポスト単位で持つ
- 縮小版は `images` と別のストアに持つ（一覧の読み込みで Blob を読まないようにするため）

**関数**:
- `getImage(mediaId)` / `getPost(postId)`
- `putSavedImage(image, post)`: 画像とポストを 1 トランザクションで記録
- `setImageDownloadId(mediaId, downloadId)`: 記録に `downloadId` を書き足す（`downloadId` のない既存の記録を履歴ページで引き直したとき）
- `setImageFavorite(mediaId, favoritedAt)`: `favoritedAt` だけを書き換える。`null` なら項目ごと消す。記録がなければ作り直さず、例外を投げる
- `updateImageFiles(updates)`: ファイルを移動した記録の `filename` を書き換え、移動前のファイルを指す `downloadId` を取り除く。削除された記録・パスが変わった記録には触れない
- `getThumb(mediaId)` / `putThumb(mediaId, blob)`: 縮小版の読み書き。`putThumb()` は、`images` に記録があるときだけ書き込む（縮小版の作成中に記録が削除されたとき、縮小版だけが残らないようにするため）
- `deleteImages(mediaIds)`: `images` の記録と対応する `thumbs` を削除し、画像の記録がすべてなくなったポストの `posts` も削除する。1 トランザクションで行い、途中で失敗したら何も削除しない
- `countImages({ savedFrom, savedTo })`: 件数（保存日の範囲指定可）
- `listImages({ limit, after, savedFrom, savedTo })`: 保存日の新しい順に `limit` 件。`after` に前ページ最後の `{ savedAt, mediaId }` を渡すと続き（`savedAtMediaId` インデックスのカーソル）
- `countRecords(storeName)` / `listRecords(storeName, { limit, afterKey })`: ストアの全件数と、キーの順に一定件数ずつの読み出し（バックアップ用）
- `addRecords(storeName, records)`: まだない記録だけを 1 トランザクションで追加し、`{ added, skipped }` を返す（復元用）。`add()` の `ConstraintError` をスキップとして扱うので、復元中に保存された記録も上書きしない
- `searchImages({ screenName, keyword, savedFrom, savedTo, favoritesOnly })`: 投稿者（`screenName` インデックス、一致しなければ大文字小文字を無視して全件）・本文／表示名キーワード（`posts` の全件走査）で絞り込み、該当分をすべて返す。`favoritesOnly` のときはお気に入りだけを返す
  - 投稿者・キーワードの指定がなければ、`images` を `savedAtMediaId` の順に 1,000 件ずつ読んで探す。`posts` の記録がない画像も漏らさない
  - `favoritedAt` のインデックスは作っていない（`DB_VERSION` を上げずに済ませるため）。遅くて困るようになったら追加する。項目のない記録はインデックスに入らないため、既存の記録の書き換えは要らない

---

### `scripts/thumbnail.js`

履歴ページのサムネイル（縮小版）。Service Worker と履歴ページで共用する ES モジュール。

- 縮小版: カードの画像枠（220×160px）に合わせて中央を切り抜いた WebP（quality 0.8）。`createImageBitmap` と `OffscreenCanvas` で作る
- 元画像: X の `?name=small`（長辺 680px 程度）。`orig` より通信量が少ない

**関数**:
- `createThumbnail(blob)`: 画像の Blob から縮小版の Blob を作る
- `generateThumbnail(image)`: X の画像から縮小版を作り、`thumbs` に記録する。元ポストが削除されていると失敗する
- `loadThumbnail(image)`: 記録済みの縮小版を返す（なければ `null`）。履歴ページのサムネイルの取得はこの関数にまとめている
- `mediaUrl(image, name)`: `pbs.twimg.com` の画像 URL

保存先のフォルダを変えても、縮小版は `thumbs` に持ち続ける（補助アプリは、画像の中身を拡張機能に返さない）

---

### `history.html` / `scripts/history.js`

保存履歴ページ。

- 絞り込みなし: `listImages()` で 100 件ずつ、末尾付近までスクロールしたら続きを読み込む
- 絞り込みあり（投稿者・キーワード・お気に入りのみ）: `searchImages()` で該当分をまとめて読み込む
- 保存日のみの絞り込み: `listImages()` の範囲指定でページング
- 表示は仮想スクロール: 固定サイズ（220×360px）のカードを格子状に並べ、見えている行と前後 2 行だけを DOM に置く
- サムネイル: `thumbs` に縮小版があればそれを表示する。なければ X の `?name=thumb` を表示し、裏で縮小版を作って記録する（同時に 3 件まで。画面外に出たカードの分は始める前に取りやめる）。縮小版も X の画像もないとき（元ポストが削除された古い記録）は枠だけ表示する
- カードの表示: 投稿者、投稿日時、保存日時、保存したファイル名（`filename` のディレクトリ部分を除いたもの。区切りは `\` と `/` の両方。`filename` がない記録は表示しない）、本文（3 行まで）。リンクは **ポスト**（元ポスト）・**画像**（`pbs.twimg.com` のオリジナル画像）・**フォルダ**（保存先フォルダ）
- **フォルダ** リンク（`showSavedFile(image)`）: 保存したファイルを選択した状態で保存先フォルダを開く。開けないときは、カードに理由を表示する
  - まず補助アプリに `filename` を渡して開く。Chrome のダウンロード履歴が消えていても開ける
  - 補助アプリを使えないときは、Chrome のダウンロード履歴から `chrome.downloads.show` で開く（以下はこの場合の動作）。保存先を設定していて履歴にもないときは「補助アプリを使えないため開けません」と表示する
  - `downloadId` で Chrome のダウンロード履歴を引く（ID の再利用を考え、`filename` と一致するかも確かめる）
  - `downloadId` がない記録（0.2.4 より前）は `chrome.downloads.search({ filename })` で引き直し、見つかったら `downloadId` を記録に書き戻す（移行処理は不要）
  - 見つからない（ダウンロード履歴が消されている）・ファイルが削除されている（`exists: false`）ときは、カードに「ファイルが見つかりません」と表示し、`chrome.downloads.showDefaultFolder()` で Downloads フォルダを開く。`exists` は Chrome が `search()` 時に確かめる値のため、古いことがある
  - ファイルを直接開く `chrome.downloads.open` は使わない（`downloads.open` 権限の追加が必要なため）。`file://` リンクは拡張機能ページから開けない
- **お気に入り**: サムネイル右上の星（オフは枠線、オンは塗りつぶし。X の「いいね」と紛れないようハートにはしない）で付け外しする。選択とは独立している
  - 先に表示を変えてから `setImageFavorite()` で書き込み、失敗したら表示を元に戻す（理由はボタンの `title` に出す）。書き込み中は押せない
  - 仮想スクロールでカードを作り直しても保たれるよう、読み込み済みの記録（`items`）にも反映する
  - 「お気に入りのみ」は切り替えるとすぐに、ほかの入力欄の内容と一緒に絞り込む
  - お気に入りのみの表示中に外しても、押し間違えたときに戻せるよう一覧からは消さない。次に絞り込むか読み込み直したときに消え、件数も変わる
- **記録の削除**: カードの「削除」（1 件）と、カード左上のチェックボックスで選んだ複数件の「選択した記録を削除」（選択中だけ画面下に出るバー）
  - どちらも件数を示すダイアログで確認してから `deleteImages()` で削除する。元に戻す機能はない。保存済みのファイルは消さない
  - 選択状態は `mediaId` の `Set` で持つ。仮想スクロールでカードが DOM から外れても保たれる
  - 絞り込みを変えたとき・復元で一覧を読み込み直したときは、一覧に出ていない記録を誤って削除しないよう選択を解除する。「すべて選択」は、誤操作の影響が大きいため用意していない
  - 削除後は一覧を読み込み直さず、該当するカードだけを取り除いて詰め、件数を減らす（スクロール位置を保つため）
  - 失敗したときはダイアログに理由を表示し、選択と一覧はそのまま残す
  - バックアップ・復元の実行中は削除できない（`images`・`posts` を分けて読み書きするため、間に削除が入ると元ポストのない画像ができる）
  - 削除した画像は未保存として扱われ、Preview ボタンから開き直すと再び保存できる（元ポスト情報が必要なため、画像 URL を直接開いた場合は保存できない）

### `scripts/save-location-panel.js` / `scripts/relocate.js`

履歴ページの「保存先」。`save-location-panel.js` が画面、`relocate.js` が既存ファイルの移動を受け持つ。

- **フォルダを選ぶ**: 補助アプリが出すフォルダ選択の画面で選ぶ → 確認ダイアログ（既存のファイルも移すかを選ぶ）→ 補助アプリに確定させ（`commitFolder`）、`saveDir` を記録 → 移すと選んだら移動
- **Downloads に戻す**: `saveDir` を消すだけ。ファイルは移動しない。補助アプリがなくても行える
- パネルを開いたときに保存先を確かめ、使えなければ理由と対処を表示する
- **既存のファイルを移動** (`relocateImages()`):
  - 対象は「`filename` が、今の保存先でのパス（`{保存先}\{今のパスの末尾 2 つ}`）と違う記録」。途中経過は記録せず、毎回この条件で探すため、中止・失敗しても、もう一度実行すれば残りから続けられる
  - 20 件ずつ補助アプリに渡し、移動できた分の `filename` をその都度書き換える
  - 見つからないファイル・移動できないファイルは件数を表示し、記録は変えない
  - 空になった元のフォルダは残す（補助アプリが保存先の外で消すのは、移したファイルだけにするため）
- 変更・移動の実行中は、記録の削除・バックアップ・復元をできないようにする（逆も同じ）
- `saveDir` はバックアップに含まれない。拡張機能を入れ直したときは、保存先を選び直す

### `scripts/native.js`

補助アプリとのやり取り。Service Worker と履歴ページで共用する ES モジュール。`withHost(task)` で接続・バージョンの確認・切断を行う。エラーは、利用者に見せる理由と対処を `message` に持つ `NativeError` にする。

- 未インストール（`host-missing`）と、ID が許可されていない場合（`host-forbidden`）は、`chrome.runtime.lastError` の文言で区別する

### `scripts/base64.js`

`blobToBase64(blob)`。バックアップと、補助アプリへの受け渡しで使う。

### `scripts/backup.js` / `scripts/backup-panel.js`

保存履歴のバックアップ（書き出し）と復元。`backup.js` がファイルの読み書き、`backup-panel.js` が履歴ページのボタン・進み具合・中止・結果の表示を受け持つ。追加の権限は使わない。

**ファイル形式**（JSONL、UTF-8。1 行に 1 件の JSON）:

| 行 | 内容 |
|------|------|
| 先頭行 | `{ "type": "porphyrio-backup", "version": 1, "createdAt": ミリ秒 }` |
| 記録 | `{ "store": "images" \| "posts" \| "thumbs", "value": 記録 }`。`value` は IndexedDB の記録そのまま。`thumbs` の `blob` だけ `{ "type": MIME タイプ, "base64": 文字列 }` に変換する |
| 最終行 | `{ "type": "end" }`。ない場合は、途中で切れたファイルとみなす |

- `version` は形式のバージョン（拡張機能や DB のバージョンとは別）。読み手が対応できない変更をしたときに上げる
- 記録は `images` → `posts` → `thumbs` の順。書き出し中に画像が保存されても、書き出した画像の元ポストが漏れないようにするため

**書き出し** (`exportBackup(writable, { signal, onProgress })`):
- `showSaveFilePicker()` で保存先を選んでもらい、`images`・`posts` は 1,000 件、`thumbs` は 200 件ずつ読んで書き込む。ファイル名の初期値は `porphyrio-backup-{年月日}-{時分秒}.jsonl`
- 書き込んだ内容は `close()` するまで選んだファイルに反映されない。中止・失敗したときは `abort()` で捨て、保存先を選んだ時点で作られた空のファイルも消す（既存のファイルを選んだ場合も、選んだ時点で空になるため残らない）
- 読み取れない縮小版は除いて続け、除いた件数を表示する

**復元** (`importBackup(file, { signal, onProgress })`):
- 先頭行（最大 64KB）を先に調べ、porphyrio のバックアップでない・`version` が新しいときは、何も書き込まずに理由を表示する
- ファイルを少しずつ読み、書き出しと同じ件数ごとに `addRecords()` で追加する。同じキーの記録があればスキップし、今ある記録を残す
- 壊れた行（JSON として読めない、必須項目がない、ポストの URL が `https://` でない等）はエラーとして数え、残りを続ける
- `downloadId` は復元しない。書き出した環境のダウンロード履歴の ID であり、別の環境では無関係なダウンロードを指すことがあるため。「フォルダ」リンクは保存パスから引き直す
- 中止・失敗しても、それまでに追加した記録は残る。同じファイルをもう一度復元すれば残りを補える（途中の状態では、元ポストやサムネイルがまだない画像がある）
- 終了時に追加・スキップ・エラーの件数を表示し、追加があれば一覧を読み込み直す

実行中はもう一方の操作を始められないようにし、タブを閉じようとしたら確認する。

### 保存履歴の規模

年間約 10 万件を前提とする。10 万件のテストデータでの計測（2026-12）:

| 項目 | 結果 |
|------|------|
| IndexedDB の使用量 | 約 110MB |
| 全件数 | 3ms |
| 最初の 100 件 | 13ms |
| 投稿者で絞り込み | 36ms |
| 本文キーワード検索（全件走査） | 約 0.7 秒 |
| お気に入りのみ（全件走査。うちお気に入り 1,000 件） | 約 1.6 秒 |
| 履歴ページの DOM 上のカード数 | 約 36 枚（件数によらない） |
| バックアップ（縮小版 10 万件・1 件 12KB を含む） | 約 31 秒、ファイルは約 1.6GB |
| 復元（同上。約 40% で中止し、同じファイルで最初から再開して完了するまで） | 約 116 秒。画面が止まった最長時間は 0.1 秒 |

- 縮小版（`thumbs`）は 1 枚あたり数 KB〜15KB 程度（細かい模様の多い画像ほど大きい。合成画像での計測で 12〜15KB）。年 10 万件で 0.5〜1.5GB 程度増える
- 本文検索が遅くなった場合は n-gram などの索引を検討する
- 保存先フォルダは投稿者ごと。特定の投稿者に偏ると 1 フォルダのファイル数が多くなる

---

## 通信フロー

### オリジナル画像表示フロー

```
┌─────────────────────────────┐
│ コンテンツスクリプト        │
│ (original-image-button.js)  │
└──────────────┬──────────────┘
               │ [Preview ボタン クリック]
               │ collectImagesFromArticle() で全画像 URL を取得
               │ （読み取れなければ Media Viewer を開いて
               │   collectAllImages() で取得）
               │ [全画像を 1 つのメッセージで送信]
               │ chrome.runtime.sendMessage()
               ↓
┌──────────────────────────────┐
│ バックグラウンドワーカー     │
│ (worker.js)                  │
│ chrome.runtime.onMessage()   │
└──────────────┬───────────────┘
               │ action: 'openOriginalImages'
               │ chrome.tabs.create()（逆順に 1 つずつ）
               │ chrome.tabs.update()（1枚目をアクティブに）
               ↓
        [複数タブ作成]
          各タブに
        オリジナル画像を表示
```

### 画像ダウンロードフロー

```
┌──────────────────────────┐
│ コンテンツスクリプト     │
│ (save-button.js)         │
└──────────────┬───────────┘
               │ [SAVE ボタン クリック]
               │ または
               │ [ダブルクリック]
               │
               │ chrome.runtime.sendMessage()
               │ { action: 'saveImage', imageUrl }
               ↓
┌──────────────────────────────┐
│ バックグラウンドワーカー     │
│ (worker.js)                  │
│ 保存済み・元ポスト情報を確認 │
│ chrome.downloads.download()  │
└──────────────┬───────────────┘
               │ chrome.downloads.onChanged
               ├─ [complete]
               │   ├─ IndexedDB（images / posts）に記録
               │   ├─ 同じ画像のタブに imageSaved を通知 → library_add_check 表示
               │   ├─ 1秒待機 → タブ削除
               │   └─ 縮小版を作って IndexedDB（thumbs）に記録
               │
               └─ [interrupted]
                   └─ 同じ画像のタブに imageSaveFailed を通知 → 未保存に戻す
```

---

## パフォーマンス考慮事項

### collectAllImages() の待機時間

**500ms の理由**:
- X(Twitter) のSPA実装で DOM 更新に要する時間
- 通常は 200-300ms で十分だが、安全マージンを設定
- ネットワーク遅延を考慮

**調整が必要な場合**:
- 画像取得漏れ → 500ms 増加を検討
- 取得が遅い → キャッシュ確認

### MutationObserver の負荷

**最適化**:
- `childList: true, subtree: true` で全 DOM 変更を監視
- 毎回クエリセレクターを実行（軽量）
- ボタンクリック時のみ `collectAllImages()` で重い処理を実行

---

## セキュリティ考慮

### URL 処理

**URL API の使用**:
```javascript
const urlObj = new URL(urlString);
urlObj.searchParams.set('name', 'orig');
```

**利点**:
- パラメータの自動エスケープ
- 既存パラメータとの重複なし
- 無効な URL 時の例外処理

### メッセージ通信

**ポリシー**:
- コンテンツスクリプト → バックグラウンドワーカー の単方向
- バックグラウンドワーカーは信頼できるスクリプトからのメッセージのみ処理

---

## 補助アプリ（`native-host/PorphyrioHost.cs`）

`chrome.downloads` は Downloads の下にしか保存できないため、Chrome の [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) で呼び出す Windows 用の小さなアプリに、ファイルの保存・移動・エクスプローラーでの表示を任せる。通信はしない。保存先を設定しなければ、なくても今までどおり使える。

File System Access API を使わないのは、フルパスを得られず「フォルダ」リンクからエクスプローラーを開けないため、またフォルダの許可を取り直す操作が必要になるため。

### 書き込む場所の制限

- 保存先は、アプリが自分で出すフォルダ選択の画面で選ばれたものだけを受け付け、`config.json`（アプリと同じフォルダ）に記録する。拡張機能から任意のパスを保存先に指定することはできない
- 拡張機能は要求ごとに保存先（`root`）を送り、アプリの設定と違えば `root-mismatch` で止まる
- 書き込むパスは `{投稿者}/{数字}_{数字}.{画像の拡張子}` の形だけを受け付け、保存先の下にあることを確かめる
- 移動元として読み取り・削除するのは、移動先と同じファイル名（上の形）のファイルだけ
- 保存先のフォルダ自体がないときは作らずに止まる（外付けドライブが外れているときに、別の場所へ保存しないため）
- `manifest.json` があるフォルダは保存先にできない（拡張機能のデプロイ先を選ぶと、デプロイ時に画像が消えるため）

### やり取りの形式

4 バイトの長さ（リトルエンディアン）と UTF-8 の JSON。拡張機能が `{ command, ... }` を 1 つ送り、応答を待ってから次を送る。応答は `{ ok: true, ... }` または `{ ok: false, code, message }`。

| command | 送る内容 | 応答 |
|------|------|------|
| `hello` | | `{ protocol, root }`。`protocol`（現在 1）が拡張機能の `PROTOCOL` と違えば、拡張機能が更新を案内する |
| `pickFolder` | `title` | `{ path }`（キャンセルは `null`）。書き込めるかも確かめる |
| `commitFolder` | | `{ root }`。直前に選ばれたフォルダを保存先にする |
| `checkFolder` | `root` | 保存先を使えなければエラー |
| `beginSave` | `root`, `path`, `size` | 一時ファイルを作る |
| `writeChunk` | `data`（Base64） | 一時ファイルに書き足す |
| `endSave` | | `{ path }`。大きさを確かめ、一時ファイルを本来の名前に置き換える（同名のファイルは上書き） |
| `move` | `root`, `items: [{ from, to }]` | `{ results: [{ status, path, sourceLeft }], fatal }` |
| `show` | `path` | エクスプローラーで選択して表示する。なければ `not-found` |

- 拡張機能からアプリへの 1 メッセージの上限は 64MiB のため、画像は 8MiB ずつ分けて渡す
- 保存は一時ファイル（`.porphyrio-tmp`）に書いてから置き換える。途中で切断されたら一時ファイルを消す。強制終了されたときは残ることがある

### 移動（`move`）

- 同じドライブでは名前の変更で移す。別のドライブでは、一時ファイルにコピーし、SHA-256 で内容を確かめてから置き換え、最後に元のファイルを消す
- `status` は `moved` / `missing` / `failed`。中断後の再開のため、次のようにする
  - 元のファイルがなく移動先にある: 移動した後、記録する前に止まったものとみなして `moved`
  - 両方にあり内容が同じ: 元のファイルを消して `moved`。消せなければ `sourceLeft: true`
  - 両方にあり内容が違う: どちらも変えずに `failed`（`conflict`）
- 空き容量不足や保存先がなくなったときは、続けても失敗するため、そこで止めて `fatal` を返す。それまでの結果も返すので、拡張機能は移動できた分を記録できる

### インストール（`tools/install-native-host.ps1`）

- Windows 標準の `csc.exe`（.NET Framework 4）でビルドし、既定では `C:\Porphyrio\native-host` に置く。ホストのマニフェスト（`com.github.ppoi.porphyrio.json`）を作り、`HKCU\Software\Google\Chrome\NativeMessagingHosts` に登録する。今のユーザーだけが対象で、管理者権限は要らない
- 接続を許可する拡張機能の ID は、`src/manifest.json` の `key` から求める
- もう一度実行すると、`config.json` を残したまま更新する
- `-Uninstall` は、登録・アプリ・`config.json` を取り除く。保存した画像には触れない

---

## 拡張機能の ID とデプロイ
## 拡張機能の ID とデプロイ

### 拡張機能の ID（`manifest.json` の `key`）

- ID は `enmeohjcppbkdiknnlnfbfeaeklcgddn`。`key`（公開鍵）から決まる
- `key` がないと、パッケージ化していない拡張機能の ID は読み込むフォルダのパスから決まる。フォルダを移すと別の拡張機能として扱われ、保存履歴（IndexedDB）を開けなくなるため、`key` で固定している
- `key` を変更・削除すると ID が変わるので、変えない
- 対になる秘密鍵は保管していない。`.crx` の署名にだけ必要なもので、このプロジェクトでは使わない
- 同じ ID になるため、同じ Chrome プロファイルに `src/` とデプロイ先を別々の拡張機能として同時に読み込むことはできない
- `key` を追加した 0.2.8 で ID が一度変わる。0.2.7 以前の保存履歴は、バックアップと復元で移す

### `tools/deploy.ps1`

`src/` の内容をデプロイ先（既定は `C:\Porphyrio\chrome-extension`。`-Destination` で変更可）に反映する。Windows PowerShell 5.1 と Windows 標準の `robocopy` だけを使う。

- `robocopy /MIR` で、`src/` にないファイルはデプロイ先からも削除する。日時とサイズが同じファイルは `robocopy` が飛ばすため、反映後にハッシュを比べ、内容が違うものをコピーし直す
- 次の場合は、何も変えずに中止する（終了コード 1）
  - デプロイ先が空でなく、`manifest.json` の `name` と `key` が `src/` と一致しない（`key` のない 0.2.7 以前の Porphyrio が置かれている場合も中止する）
  - デプロイ先が Git のワークスペースの中にある（開発用の `src/` を上書きしないため）
  - デプロイ先がドライブの直下・ファイルである、または中にリンク（ジャンクションなど）がある
  - `src/manifest.json` を読み取れない、または `key` がない（反映すると ID が変わるため）
- `manifest.json` を最初にコピーする。初回のデプロイが途中で失敗しても、もう一度実行すれば続けられるようにするため
- 反映したバージョンとコミット（`src/` に未コミットの変更があればその旨）を表示し、`chrome://extensions` での再読み込みを案内する

---

## バージョン情報

- **現在のバージョン**: 0.3.3
- **Manifest Version**: 3
- **対応ブラウザ**: Chrome（MV3対応）

---

## 開発メモ

作業の流れ・バージョンの上げ方・禁止事項（`x.com` の API を呼び出さない等）は [AGENTS.md](AGENTS.md) を参照。

### ログ出力

すべてのスクリプトで `[porphyrio]` プレフィックス付きのログを出力。
デバッグ時は F12 → Console タブで確認。

### 無限ループ防止

`collectAllImages()` で Next ボタンのクリック回数が20回を超えたら終了する制限を設定。
1ポストの画像は最大4枚のため、通常は3回以内で終了。

### DOM 選択

セレクターは Accessibility API に基づいて設定:
- `div[role="dialog"]`: 標準的なダイアログ要素（画像ビューア）
- `[role="list"] > [role="listitem"]`: カルーセルの各スライド（スライド数の算出に使用）
- `img[src*="pbs.twimg.com/media/"]`: 画像要素（src 属性から URL 取得）
- `button[aria-label="Next slide"]`: 次ボタンの識別
- `div[role="dialog"] button[aria-label="Close"]`: ダイアログの閉じるボタン
