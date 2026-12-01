# Git Orbit

VS Code の下部パネル（ターミナル横）に常駐し、ベジェ曲線の軌道（Orbit）で Git コミットグラフを可視化・操作できる VS Code 拡張機能です。

## 主な機能

- **下部パネル 3ペイン構成**
  - **左ペイン**: ローカル/リモートブランチ（Ahead/Behind `↑↓` 表示）、タグ、Stash、Submodule（状態バッジ・クリックでのログ切り替え対応）
  - **中央ペイン**: なめらかなベジェ曲線による Orbit コミットグラフ、仮想スクロール、Working Tree（未コミット変更）ノード表示、検索・フィルタ（メッセージ / SHA / Author / ファイルパス）
  - **右ペイン**: コミット詳細メタデータ＆変更ファイル一覧（フラット表示 ⇔ ツリー表示切替）。ファイルクリックで上部の **VS Code 標準 Diff エディタ** を起動
- **Git 操作**
  - 上部ツールバーから `Fetch`（`--prune` 対応）、`Pull`（`--rebase` 対応）、`Push`（未設定時の `--set-upstream` 自動付与・確認ダイアログ付き `--force-with-lease` 対応）
  - 右クリックメニューから `Checkout`、ブランチ作成・リネーム・削除、タグ作成・削除、`Merge`（通常 / `--no-ff` / `--squash`）、`Rebase`、`Stash`（Save / Pop / Apply / Drop）
  - **Submodule 操作**: `Init`、`Update (--init --recursive)`、`Sync`、`Update (--remote)`、および Submodule 自身のコミットグラフへのワンクリック切り替え
- **Interactive Rebase 専用エディタタブ**
  - コミットの右クリック `Interactive Rebase from Here...` から上部エディタタブに専用 UI を展開
  - ドラッグ＆ドロップまたは `↑` / `↓` ボタンでコミット順序を入れ替え、`pick` / `reword` / `squash` / `fixup` / `drop` および書き換えメッセージを事前編集して一括実行
- **コンフリクト解消連携**
  - Merge / Rebase 進行中はパネル上部にステータスバナー（`Continue` / `Skip` / `Abort`）を表示し、競合ファイルをクリックすると **VS Code 標準のマージエディタ** を起動
- **日英ローカライズ対応**
  - VS Code の表示言語設定（日本語 / 英語）に自動追従

## インストール方法（GitHub Releases）

1. [Releases ページ](https://github.com/Nomurad/git-orbit/releases) から最新の `git-orbit-x.y.z.vsix` をダウンロードします。
2. VS Code の拡張機能ビュー（`Ctrl+Shift+X`）右上の `⋯` メニュー → **「VSIX からインストール... (Install from VSIX...)」** を選択し、ダウンロードした `.vsix` ファイルを指定します（または CLI で `code --install-extension git-orbit-x.y.z.vsix` を実行）。

## リリース手順（メンテナ向け）

`v*` タグを Push すると、GitHub Actions（`.github/workflows/release.yml`）が自動で型チェック・テスト・ビルド・`.vsix` 生成を行い、GitHub Releases に公開します。

```bash
git tag v0.1.0
git push origin v0.1.0
```

手動でローカル `.vsix` を生成する場合は `npm run package` を実行してください。

## 開発・動作確認手順

```bash
# 依存パッケージのインストール
npm install

# 型チェック
npm run typecheck

# 拡張機能本体 + Webview UI のビルド
npm run build

# ユニットテスト・Git結合テスト実行
npm test
```

VS Code でこのフォルダを開き **`F5` キー**（`Run Git Orbit Extension`）を押すと、Extension Development Host が起動し、下部パネルの **Git Orbit** タブから動作を確認できます。
