# AGENTS.md

Porphyrio（Twitter(X) の画像のオリジナル版を表示・保存する Chrome 拡張機能）を開発する AI エージェント向けの作業ルールです。
Claude Project（企画・Issue 登録）と Claude Code（実装・PR 作成）の両方がこのファイルに従います。

- 拡張機能の概要: [README.md](README.md)
- 実装済みの仕様: [DESIGN.md](DESIGN.md)

## 絶対に守ること

- **拡張機能から `x.com`（`twitter.com` を含む）の API を呼び出さない。**
  - `fetch` / `XMLHttpRequest` などで `x.com` の API（`/i/api/...`、GraphQL など）を叩く実装は禁止です。
  - 情報は、ユーザーが開いているページの DOM から読み取ってください（例: `capturePostInfo()`）。
  - 画像 CDN（`pbs.twimg.com`）からの画像の読み込みは対象外です。
- Issue のクローズと PR のマージは、必ず人に確認してから行う（エージェントの判断だけで行わない）。

## 作業の流れ

```
Claude Project          Claude Code                          人
──────────────          ───────────                          ──
機能・改修を整理
  └→ Issue 登録 ──────→ Issue を指定して実装
                         ├ ブランチ作成・コード修正
                         ├ Claude in Chrome で調査・動作検証
                         ├ DESIGN.md / README.md / バージョン更新
                         └→ PR 作成 ─────────────────────→ デプロイして手動検証・レビュー
                                                           ├ マージ可否を判断（Rebase and Merge）
                                                           └ Issue クローズ可否を判断
                         マージ後: ブランチ削除・main 最新化 ←┘
                         └ main をデプロイ ─────────────→ 拡張機能を再読み込み
```

### 1. Issue 登録（Claude Project）

追加する機能や改修が必要な部分を整理し、GitHub Issue として登録します。Issue には次を書きます。

- **概要**: 何が問題か／何をしたいか
- **方針**: どう実現するか、制約（`x.com` の API を使わないこと等）、フォールバックの考え方
- **完了条件**: 何ができれば完了か
- **バージョン**: マイナーアップが必要になりそうか（下記「バージョン」）。分かる範囲で
- ラベル: 機能追加・改善は `enhancement`、不具合は `bug`、ドキュメントのみは `documentation`
- すぐに着手しないものはタイトル末尾に「（将来の課題）」を付ける

### 2. 実装（Claude Code）

Claude Code は、人から指定された Issue 番号を起点に作業します。

1. `gh issue view <番号>` で Issue を読み、不明点があれば実装前に人に確認する
2. `main` から作業ブランチを作る（`main` に直接コミットしない）
   - ブランチ名は `claude/issue-<番号>-<概要>` とする（概要は英小文字・数字・ハイフンで短く。例: `claude/issue-25-direct-preview`）
3. コードを修正する
4. 必要な調査や動作検証は **Claude in Chrome**（ユーザーの Chrome）で実施する
   - 実際の x.com の DOM 構造の調査、セレクターの検証、判定ロジックをページに読み込んでの確認など
   - x.com 上で投稿・いいね・フォローなど、アカウントの状態を変える操作はしない
5. 仕様の変更を [DESIGN.md](DESIGN.md) に、利用者から見た変更を [README.md](README.md) に反映する（下記「ドキュメント」）
6. バージョンを上げる（下記「バージョン」）
7. コミットし、PR を作成する

デプロイ先（`C:\Porphyrio\chrome-extension`）は人が普段使う拡張機能の読み込み元なので、実装中の動作確認では使わない。`tools/deploy.ps1` を試すときは、`-Destination` で一時フォルダを指定する。

### 3. PR 作成（Claude Code）

PR の本文には次を書きます（[.github/pull_request_template.md](.github/pull_request_template.md)）。

- **概要**と `Closes #<番号>`
- **変更内容**
- **バージョン**: 変更前 → 変更後と、その理由（リビジョン／マイナー）
- **確認済みの内容**: Claude in Chrome などで Claude が実際に確認したこと
- **人による確認が必要な内容**: Claude が実施できない検証を、手順として整理して書く。例:
  - `chrome://extensions` での拡張機能の再読み込み・インストール・更新
  - パーミッション追加時の警告ダイアログの表示と承認
  - バージョンアップ時の既存データ（保存履歴など）の移行結果
  - ダウンロードの保存先・保存ダイアログなど、ブラウザ設定に依存する動作
  - 拡張機能の再読み込みを伴う、通しの動作確認
- 未確認のことは未確認と明記する（確認したように書かない）

### 4. 手動検証（人）

PR のブランチをデプロイし、拡張機能を再読み込みして確認します。

1. PR のブランチに切り替える（`git switch <ブランチ名>`）
2. デプロイする。表示されたバージョンとコミットが PR のものであることを確かめる
   ```
   powershell -ExecutionPolicy Bypass -File tools\deploy.ps1
   ```
3. `chrome://extensions` で Porphyrio を再読み込みし、PR の「人による確認が必要な内容」を確認する

### 5. マージとクローズ（人）

- PR のマージ方法は **Rebase and Merge** とする（Squash / Merge commit は使わない）
- マージ・Issue のクローズはどちらも人に確認してから行う。エージェントは「マージしてよいか」「Issue を閉じてよいか」を尋ね、明確な了承を得てから実行する
  - `gh pr merge <番号> --rebase`
- `Closes #<番号>` でマージ時に Issue が自動で閉じるため、マージの確認時に「Issue #<番号> も閉じます」と併せて伝える

### 6. マージ後の後片付け（Claude Code）

マージしたら、作業ブランチを削除して `main` を最新にし、`main` をデプロイし直します。

1. PR がマージされたことを確認する
   ```
   gh pr view <番号> --json state -q .state   # MERGED であること
   ```
2. `main` に切り替えて最新化する
   ```
   git switch main
   git pull --ff-only origin main
   ```
3. 作業ブランチを削除する（リモートとローカル）
   ```
   git push origin --delete <ブランチ名>
   git branch -D <ブランチ名>
   git fetch --prune
   ```
   - Rebase and Merge ではコミットのハッシュが変わるため、`git branch -d` はマージ済みと判定できずに失敗する。手順 1 で `MERGED` を確認したうえで `-D` を使う
   - `gh pr merge --delete-branch` などで既に削除されている場合は、その手順は飛ばしてよい
4. `git log --oneline -3` で、マージした変更が `main` に入っていることを確認する
5. `main` をデプロイし直し、人に `chrome://extensions` での再読み込みを依頼する
   ```
   powershell -ExecutionPolicy Bypass -File tools\deploy.ps1
   ```

## バージョン

バージョンは `MAJOR.MINOR.REVISION` 形式で、PR ごとに上げます。

| 変更の種類 | 上げる桁 | 例 |
|---|---|---|
| 保存履歴などのデータの持ち方が変わり、互換性がなくなる（移行が必要になる）修正 | マイナー | 0.2.0 → 0.3.0 |
| Chrome のパーミッション（`permissions` / `host_permissions` 等）の追加 | マイナー | 0.2.0 → 0.3.0 |
| 上記以外（特に指定がない場合） | リビジョン | 0.2.0 → 0.2.1 |

- マイナーを上げたときはリビジョンを 0 に戻す
- メジャーは人の指示があるときだけ上げる
- バージョンは次の 3 か所をそろえて更新する
  - `src/manifest.json` の `version`
  - [README.md](README.md) の「バージョン」
  - [DESIGN.md](DESIGN.md) の「バージョン情報」
- データ移行を伴う場合は、移行処理（IndexedDB の `onupgradeneeded` 等）と移行の仕様を DESIGN.md に書き、PR の「人による確認が必要な内容」に移行の確認手順を入れる
- パーミッションを追加する場合は、必要な理由を DESIGN.md の「権限」に書き、PR に警告ダイアログの確認手順を入れる

## ドキュメント

- **README.md**: 利用者向けの大まかな概要。何ができるか・どう使うかを短く書く。内部実装は書かない
- **DESIGN.md**: 実装された仕様。ファイルごとの役割、処理の流れ、セレクター、データ構造、権限の理由、設計上の判断など
  - 実装と食い違わないように、コードの変更と同じ PR で更新する
  - 実装されていない構想は書かない（Issue に書く）
- **AGENTS.md**（このファイル）: 作業ルール。ルールが変わったら更新する

## 改行コード

- 改行コードは原則 LF とする。`.gitattributes` で強制しているので、`core.autocrlf` の設定は問わない
  - エディタ向けに `.editorconfig` でも LF・末尾改行ありを指定している
- 例外（CRLF）: `*.bat` / `*.cmd`（cmd.exe が LF だと誤動作することがあるため）。現在、該当するファイルはない
- CRLF が必要なファイルを新たに追加するときは、`.gitattributes`・`.editorconfig` とこの節の例外の一覧を同じ PR で更新する

文字コードは UTF-8（BOM なし）とする。例外（BOM あり）: `*.ps1`（Windows PowerShell 5.1 は、BOM がないと日本語を正しく読めないため）。改行コードは LF のままでよい。`.editorconfig` でも指定している。

## リポジトリ構成

```
src/                  拡張機能本体（デプロイ先にコピーし、chrome://extensions で「パッケージ化されていない拡張機能」として読み込む）
  manifest.json
  popup.html          ポップアップ
  history.html        保存履歴ページ
  scripts/
    worker.js         Service Worker（ES モジュール）
    db.js             保存履歴（IndexedDB）
    thumbnail.js      サムネイル生成
    native.js         補助アプリとのやり取り
    relocate.js       既存ファイルの保存先への移動
    save-location-panel.js / backup-panel.js / backup.js  履歴ページの「保存先」とバックアップ・復元
    base64.js         Base64 への変換
    save-button.js    pbs.twimg.com の画像ページ用コンテンツスクリプト
    original-image-button.js  x.com 用コンテンツスクリプト
    popup.js / history.js
native-host/          補助アプリ（Chrome の Native Messaging ホスト。C#）
  PorphyrioHost.cs / app.manifest
tools/
  deploy.ps1          src/ をデプロイ先（既定は C:\Porphyrio\chrome-extension）に反映するスクリプト
  install-native-host.ps1  補助アプリをビルドして Chrome に登録するスクリプト（-Uninstall で取り除く）
DESIGN.md / README.md / AGENTS.md
.gitattributes / .editorconfig  改行コードの指定（「改行コード」を参照）
```

- 拡張機能にビルド工程・パッケージマネージャーはありません。`src/` の内容をそのままデプロイ先にコピーして読み込みます
- 補助アプリは、`tools/install-native-host.ps1` が Windows 標準の `csc.exe` でビルドします。C# 5 までの構文だけを使ってください
  - やり取りの形式を互換性のない形に変えたら、`PorphyrioHost.cs` の `Protocol` と `src/scripts/native.js` の `PROTOCOL` をそろえて上げる
  - 補助アプリを変更した PR では、「人による確認が必要な内容」に `tools/install-native-host.ps1` の再実行を入れる
- `src/manifest.json` の `key` は変更・削除しない。拡張機能の ID が変わり、保存履歴を開けなくなる（[DESIGN.md](DESIGN.md) の「拡張機能の ID」）
- ログは `[porphyrio]` プレフィックスを付けて出力する
- ドキュメント・コミットメッセージ・Issue・PR は日本語で書く
