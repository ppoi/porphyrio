# Porphyrio 技術設計書

## 機能概要

### オリジナル画像表示
- `https://x.com/*` 配下のページで、画像ダイアログ要素が検出された時に画面右上に **Original** ボタンが表示されます
- **表示タイミング**:
  - ページ直接表示時: dialog 要素が存在する場合に表示
  - ページ遷移時: TL から画像をクリックしてカルーセル画面に遷移した場合に表示
  - ページ戻り時: TL に戻るとボタンはDOMから削除される
- **Original ボタンの動作**: クリックすると、以下の処理でオリジナル画像を新規タブで表示します。
  - `div[role="dialog"]` 要素内の `img[src*="pbs.twimg.com/media/"]` から画像を取得（複数画像ではカルーセルの `[role="listitem"]` 内に限定）
  - 次表示ボタン (`button[aria-label="Next slide"]`) をクリックして次のスライドを表示（画像は遅延読み込みのため）
  - 全スライド分の画像が揃うか、スライドが進まなくなるまで繰り返して、全画像 URL を収集
  - URL API を使用して各画像 URL のクエリパラメータ `name` を `orig` に設定（既存パラメータがある場合は置き換え）
  - 新規タブで各画像 URL を表示（複数画像の場合、複数タブが開く）
- **アクションバーのボタン**: TL・ポスト画面の画像付きポストでは、ブックマークボタンの左にオリジナル画像表示ボタン（Material Symbols Outlined の `preview` アイコン）が表示されます
  - サイズ・色・ホバー表示は右隣の Share ボタンと同じ（TL: 36px / ポスト画面: 40px）
  - クリックするとポストの画像をクリックして Media Viewer（dialog）を開き、以降は **Original** ボタンと同じ処理を行います

### 画像ダウンロード
- `https://pbs.twimg.com/media/*` のページにアクセスすると、画像上部にコントロールバーが表示されます
- **SAVE ボタン**: 表示されている画像をダウンロードします（ダウンロード保存ダイアログが表示されます）
- **CLOSE ボタン**: 現在のタブを閉じます
- **ダブルクリック保存**: 画像上でダブルクリックすると SAVE ボタンと同じ動作でダウンロードします
- **自動タブクローズ機能**: チェックボックスで有効/無効を切り替え可能です
  - 有効時: ダウンロード完了後、他にタブが開いている場合は当該タブを自動クローズ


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
- `tabs`: タブ操作（作成・削除）に必要

**リソース**:
- **ポップアップ**: `popup.html`
- **アイコン**: `icon.png`
- **バックグラウンドワーカー**: `scripts/worker.js`

**コンテンツスクリプト**:
- `scripts/save-button.js` 
  - 対象: `https://pbs.twimg.com/media/*`
  - 機能: 画像ダウンロード
- `scripts/original-image-button.js`
  - 対象: `https://x.com/*`
  - 機能: オリジナル画像表示（dialog検出時のみボタン表示）

---

### `scripts/save-button.js`

**機能**: 画像ダウンロード機能のコンテンツスクリプト

**UI/UXデザイン**:
- 画像上部に固定のコントロールバーを表示（40px の高さ）
- ホバー時にコントロール要素を表示

**ボタン・要素**:

| 要素 | 動作 | 説明 |
|------|------|------|
| **SAVE ボタン** | クリック | 画像 URL をバックグラウンドワーカーに送信（ダウンロード実行） |
| **CLOSE ボタン** | クリック | `window.close()` でタブを閉じる |
| **ダブルクリック** | 画像上で実行 | SAVE ボタンと同じ動作でダウンロード |
| **チェックボックス** | ON/OFF | タブ自動クローズ機能の有効/無効を制御 |

**処理フロー**:
```
1. コンテンツスクリプトが img 要素を取得
2. SAVEボタン/ダブルクリック時に chrome.runtime.sendMessage() 実行
3. バックグラウンドワーカーがダウンロード処理を実行
4. チェックボックスが有効 && 複数タブ開放中 → タブ自動クローズ
```

**スタイル**:
- **コンテナ背景**:
  - デフォルト: 透明 (`#00000000`)
  - ホバー: 半透明黒 (`#0000006F`)
- **ボタン**:
  - デフォルト: 薄紫 (`#C0C1FF`)
  - ホバー: より明るい紫 (`#E1E0FF`)
  - アクティブ: 影付きフィードバック (`#A0A3FE`)
  - クリック済み: ピンク色 (`#CC9EB8`)

**デバッグ機能**:
- コンソールログ出力: `[porphyrio]` プレフィックス付き

---

### `scripts/original-image-button.js`

**機能**: オリジナル画像表示機能のコンテンツスクリプト

**URL チェック** (`isPhotoPage()` 関数):
- URL パターン: `https://x.com/{username}/status/{tweetid}/photo/{imageno}`
- 正規表現: `/https:\/\/x\.com\/[^/]+\/status\/[^/]+\/photo\/[^/]+/`
- Base64互換文字を含むID形式に対応
- 将来のID形式変更にも耐性あり

**監視・検出**:
- `MutationObserver` で DOM 変更を常時監視
- `div[role="dialog"]` 要素の追加・削除を監視
- dialog 追加時 && photo ページ → Original ボタンを作成・表示
- dialog 削除時 OR photo ページではない → Original ボタンを削除

- 同じ MutationObserver で、1フレームに1回 `addPostButtons()` を実行し、画像付きポストのアクションバーにボタンを追加

**アクションバーのボタン** (`addPostButtons()` / `createPostButton()`):
- 対象: `article` 要素のうち `a[href*="/photo/"]`（画像リンク）とブックマークボタンを持つもの
  - ブックマークボタン: `aria-label` が `/bookmark|ブックマーク/i` に一致する `button`
    - TL: 未ブックマークは `Bookmark`、ブックマーク済みは `Remove bookmark`（小文字）
    - ポスト画面: `62 Bookmarks. Bookmark` のように件数付き
  - 追加済み判定: `.porphyrio-post-original`。article が画像なしポストに再利用された場合は取り除く
- 配置: ブックマークボタンを包む要素の直前（同じ `div.flex.shrink-0` の行内）。ラッパーにはブックマーク側ラッパーの class を複製（TL では `@max-[290px]:hidden`）
- 見た目: 右隣の Share ボタンの `button` と内側 `span`（`x-engagement-pill`）の class を複製し、svg だけ `preview` アイコン（viewBox `0 -960 960 960`、`fill="currentColor"`）に差し替え
- クリック: ポスト内の最初の `a[href*="/photo/"]` をクリック → dialog が開き画像が読み込まれるまで最大 5 秒待機 → `openOriginalImages()`（Original ボタンと共通）
- DOM 構造（2026-12 時点）:
  ```
  div.flex.shrink-0.items-center                      … 右側のボタン行
    button[aria-label="Explain this post"]            … TL のみ
    div.@max-[290px]:hidden（ポスト画面は class なし）
      span.contents > button[aria-label="Bookmark"]   … ポスト画面は "62 Bookmarks. Bookmark"
    button[aria-label="Share"]
      span.x-engagement-pill.h-9.w-9 > svg            … ポスト画面は h-10 w-10 / svg 20px
  ```

**UI/UXデザイン**（Original ボタン）:
- 画面右上に固定表示
- z-index: 10000（最前面）
- スタイルは `id="porphyrio-original-style"` の `<style>` 要素として `document.head` に追加
  - ボタンは表示のたびに再作成されるが、style 要素は未追加の場合のみ追加（重複蓄積を防止）

**ボタンスタイル**:
- **デフォルト**: 薄紫 (`#C0C1FF`)、影付き (0 2px 8px rgba(0, 0, 0, 0.15))
- **ホバー**: より明るい紫 (`#E1E0FF`)
- **アクティブ**: 影付きフィードバック (`#A0A3FE`)

**collectAllImages() 関数** (async/await):

非同期で全画像 URL を収集する関数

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

**処理フロー**:

```
[Original ボタンクリック]
  ↓
collectAllImages() 実行
  ├─ dialog から表示中の画像を取得
  ├─ Next ボタンクリック
  ├─ 500ms 待機
  ├─ 遅延読み込みされた画像を取得
  ├─ ...（繰り返し）
  └─ 全スライド分取得 / スライドが進まない / Next ボタンなし / 20回超過 → 終了
  ↓
URL API で name=orig を設定
  ↓
chrome.runtime.sendMessage() で各 URL を送信
  ↓
各バックグラウンドワーカーが新規タブを作成
  ↓
500ms 待機（タブ作成完了を待つ）
  ↓
Close ボタン（div[role="dialog"] button[aria-label="Close"]）をクリック
  ↓
ダイアログが閉じて元のページに戻る
```

**ボタンクリック時の処理**:
- `collectAllImages()` で全画像 URL を非同期に取得
- URL API を使用してクエリパラメータ `name` を `orig` に設定（既存パラメータ重複回避）
- 各 URL を `chrome.runtime.sendMessage()` でバックグラウンドワーカーに送信
- 複数画像の場合は複数タブが開く
- 500ms 待機してタブ作成完了を待つ
- dialog 内の Close ボタン（`div[role="dialog"] button[aria-label="Close"]`）をクリックしてダイアログを閉じる
- Close ボタンが見つからない場合は warn ログを出力

**重要な仕様**:
- **URL チェック**: 表示条件として `/status/*/photo/*` パターンを確認
- **Set で重複管理**: 同一画像（`/media/{id}` が同じもの）を複数回追加しない
- **500ms 待機** (collectAllImages内): X の SPA で DOM が更新されるまでの時間
- **500ms 待機** (ダイアログ内): タブ作成完了を待ってからダイアログを閉じる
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

**メッセージリスナー**:

```javascript
chrome.runtime.onMessage.addListener(async (message, sender, senResponse) => {
  if (message.action === 'openOriginalImage') {
    // オリジナル画像表示処理
  } else if (message.imageUrl) {
    // 画像ダウンロード処理
  }
});
```

**処理タイプ1: 画像ダウンロード** (`message.imageUrl`)

```
[メッセージ受信: { imageUrl: "...", closeTab: true }]
  ↓
chrome.downloads.download({
  url: message.imageUrl,
  saveAs: true  // ダウンロードダイアログを表示
})
  ↓
ダウンロード成功？
  ├─ YES:
  │   ├─ message.closeTab === true?
  │   │   └─ YES: 2秒待機 → 送信元タブを削除
  │   └─ NO: 何もしない
  └─ NO: エラーログ出力
```

**処理タイプ2: オリジナル画像表示** (`message.action === 'openOriginalImage'`)

```
[メッセージ受信: { action: 'openOriginalImage', url: "...?name=orig" }]
  ↓
chrome.tabs.create({
  url: message.url,
  active: false  // バックグラウンドで開く
})
  ↓
[新規タブ作成完了]
```

**タブ自動クローズの仕様**:
- 条件:
  1. `message.closeTab === true`
  2. 複数タブが開いている（閉じた後に1つ以上残る）
  3. 送信元タブが存在
- 動作:
  - ダウンロード完了後 **2秒待機**
  - その後タブを削除
  - 理由: ダウンロード完了のタイミングを確保するため

**複数タブ作成**:
- コンテンツスクリプトから複数の `message` を受け取った場合、各 URL ごとに新規タブを作成

**デバッグ機能**:
- コンソールログ出力: `[porphyrio]` プレフィックス付き

---

## 通信フロー

### オリジナル画像表示フロー

```
┌─────────────────────────────┐
│ コンテンツスクリプト        │
│ (original-image-button.js)  │
└──────────────┬──────────────┘
               │ [Original ボタン クリック]
               │ collectAllImages() 実行
               │ → 全画像 URL を取得
               │ [複数URL送信]
               │ chrome.runtime.sendMessage()
               ↓
┌──────────────────────────────┐
│ バックグラウンドワーカー     │
│ (worker.js)                  │
│ chrome.runtime.onMessage()   │
└──────────────┬───────────────┘
               │ action: 'openOriginalImage'
               │ chrome.tabs.create()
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
               │ { imageUrl: "...", closeTab: true }
               ↓
┌──────────────────────────────┐
│ バックグラウンドワーカー     │
│ (worker.js)                  │
│ chrome.downloads.download()  │
└──────────────┬───────────────┘
               │
               ├─ [ダウンロード成功]
               │   └─ closeTab === true?
               │       └─ YES: 2秒待機 → タブ削除
               │
               └─ [ダウンロード失敗]
                   └─ エラーログ出力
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

## バージョン情報

- **現在のバージョン**: 0.1.1
- **Manifest Version**: 3
- **対応ブラウザ**: Chrome（MV3対応）

---

## 開発メモ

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
