# DevContainerの構成

開発に使用するDevContainerの構成をまとめます。定義ファイルは `.devcontainer/` 配下にあります。

## ファイル構成

```
.devcontainer/
├── devcontainer.json      # コンテナの実行設定（VS Code向け）
├── Containerfile          # イメージのビルド定義
└── configure/
    ├── install.sh         # イメージビルド時のセットアップ処理
    └── claude-store.sh    # コンテナ起動時に実行される設定共有処理
```

## ベースイメージ

`Containerfile` は次のイメージを土台にしています。

- `ghcr.io/ppoi/devcontainer-images/type-alpha:latest`

ベースイメージ側で提供される以下の仕組みを利用しています（中身はこのリポジトリには含まれません）。

- `/opt/setup-tools/install-apt-packages.sh`: aptパッケージのインストール
- `/usr/local/share/entrypoint.mod/functions`: エントリポイントモジュールの有効化関数
- `/usr/local/share/entrypoint.d/`: コンテナ起動時に実行されるスクリプトの配置先
- `awscli-store.sh` モジュール: AWS CLI関連の設定共有

## ビルド処理（Containerfile / install.sh）

`Containerfile` は `configure/` を `/tmp/configure/` にコピーし、`sudo` で `install.sh` を root として実行した後に一時ディレクトリを削除します。`install.sh` の処理は次のとおりです。

1. `install-apt-packages.sh` で apt パッケージ（`jq`）をインストール
2. AWS CLI をインストールし、`awscli-store.sh` エントリポイントモジュールを有効化
3. Claude Code CLI のインストールスクリプトを `/tmp` 配下にダウンロードし、`runuser -u vscode` で実行（インストール先は vscode のホーム）。その後 `~/.claude` を削除し、`claude-store.sh` を `/usr/local/share/entrypoint.d/` にコピー（起動時に実行される）
4. UV（Pythonパッケージ/プロジェクト管理ツール）のリリース tarball をダウンロードし、`UV_CHECKSUM` の SHA-256 で検証してから解凍・インストール（不一致の場合は失敗）
5. AIエージェント用の Python 環境を作成（[次節](#aiエージェント用python環境)）

`CMD` は `tail -f /dev/null` で、コンテナを起動したままにします。

## 起動時処理（Entrypoint Module）
- `~/.claude`, `~/.aws`の永続化
  - ステートボリュームとして `/workspaces` を利用します

## Claude CodeからBedrockを利用する設定

Claude Code から Amazon Bedrock のアプリケーション推論プロファイルを利用するための設定は、コンテナのビルドには含めていません。開発者が初回起動後に、ターミナルから手動で実行します。

手順:

1. プロジェクトをクローンし、DevContainer を起動します（初回はコンテナのビルドが走ります）。
2. VS Code のターミナルで次のスクリプトを実行します。

   ```bash
   scripts/setup-claude-bedrock.sh
   ```

3. スクリプトは次の処理を行います。
   - `aws login` を実行するため、画面の指示に従ってコンソールにログインします。
   - `Owner=claudestudy` タグが付いたアプリケーション推論プロファイルの ARN を検索します。
   - `.claude/settings.local.json` の `env` に `CLAUDE_CODE_USE_BEDROCK=1` と `ANTHROPIC_MODEL=<ARN>` を書き込みます。既存のほかの設定は保持されます。

該当するプロファイルが 0 件、または複数件の場合はエラーで終了し、設定ファイルは変更されません。複数件の場合は、表示された ARN から 1 つに絞れるようタグを整理してください。

注意:

- `.claude/settings.local.json` にはアカウント固有の ARN が入るため、コミットしないでください。

## AIエージェント用Python環境

AIエージェントが利用する Python3 環境を uv で構築しています。プロジェクト自体は Python ではないため、プロジェクト内に venv は作りません。

| 項目 | 値 | 設定箇所 |
|---|---|---|
| Python バージョン | `PYTHONVERSION`（既定 `3.15`） | `install.sh` |
| ランタイムの保存先 | `/home/vscode/.local/share/uv/python` | `Containerfile` の `UV_PYTHON_INSTALL_DIR`（`install.sh` の既定値も同じ） |
| venv | `/home/vscode/.venvs/agent` | `install.sh`（`AGENT_VENV`） |
| `PATH` | venv の `bin` を先頭に追加 | `Containerfile` の `ENV` |
| `VIRTUAL_ENV` | `/home/vscode/.venvs/agent` | `Containerfile` の `ENV` |

- ランタイムと venv は `/home/vscode` 配下にあるため、DevContainer を作り直すと一緒に破棄されます。
- `PATH` と `VIRTUAL_ENV` は `ENV` に置いているため、非対話的なシェルや VS Code のタスクでも同じ環境になります。

コンテナ内での確認例:

```bash
command -v python3
python3 --version
echo "$VIRTUAL_ENV"
```

## 実行設定（devcontainer.json）

| 項目 | 内容 |
|---|---|
| `name` | `porphyrio` |
| `build.dockerfile` | `Containerfile` |
| `overrideCommand` | `false`（イメージのCMDを使用） |
| `capAdd` | `AUDIT_WRITE`, `NET_RAW` |
| `mounts` | ホストの成果物用ディレクトリ（環境変数 `PORPHYRIO_ARTIFACT_DIR`）を `/mnt/artifacts` にバインド |

### VS Code向けカスタマイズ

- 拡張機能
  - `anthropic.claude-code`
  - `github.vscode-pull-request-github`
  - `redhat.vscode-yaml`
- 設定
  - `files.encoding`: `utf8`
  - `files.eol`: `\r\n`（CRLF）
  - `editor.useTabStops`: `false`
  - `editor.tabSize`: `2`

## ホスト側の前提

- ホストの環境変数 `PORPHYRIO_ARTIFACT_DIR` に成果物の出力先ディレクトリ（Windowsパスを WSL 形式に変換したもの、例: `/mnt/d/...`）を設定していること。未設定の場合は既定値 `/mnt/d/Workspace/services/porphyrio` が使われます。
  - 成果物は `/mnt/artifacts`（コンテナ内）からホストの出力先に直接書き込まれます。リポジトリのフォルダとは分離されています。
