# drawDot Cli 設計書

- 作成日: 2026-05-11
- 対象: `/Users/osia/Documents/claude/lllmAgents/proj/drawDot Cli`
- 目的: MCP から利用可能な CLI ベースのドット絵描画ツールを実装し、生成AI が 8/16/32/64/128px の正方キャンバスへ複数描画コマンドを安全に実行できるようにする。

## 1. 要件整理

### 必須要件
1. CLI 実装と利用手順ファイルが存在する
2. 8 / 16 / 32 / 64 / 128 px の正方キャンバスを新規作成できる
3. 点・線・矩形・塗り矩形・塗りつぶし・消しゴム・パレット操作を CLI で実行できる
4. 1 回の要求で複数コマンドを受け付け、各処理後に保存する
5. 主要コマンドの自動テストが存在し、全件パスする

### 補足方針
- ユーザールールに従い、設計書を `docs/` 配下に置く
- アプリ内で扱うパスは絶対パスのみ許可する
- 生成画像などの検証成果物は `sandbox/` 配下へ出力する
- MCP 連携を優先しつつ、CLI 単体でも十分に動作する構成にする

## 2. 採用アーキテクチャ

## 2.1 方式
- 実装言語: TypeScript (Node.js)
- 画像形式: PNG
- 外部依存: なし（PNG エンコードは内製）
- 実行形態:
  - CLI: `node dist/src/cli.js <command> ...`
  - MCP server: `node dist/src/mcp-server.js`

## 2.2 理由
- 既存リポジトリが TypeScript/Node ベースで統一されている
- 依存を極小化して、MCP サーバ起動時のセットアップ負荷を下げる
- 透明背景や単色塗りに必要な PNG 生成は最小限の実装で足りる

## 3. ディレクトリ構成

```text
proj/drawDot Cli/
├── docs/
│   └── design.md
├── sandbox/
│   └── .gitkeep
├── scripts/
│   └── verify.mjs
├── src/
│   ├── cli.ts
│   ├── mcp-server.ts
│   ├── types.ts
│   ├── command-parser.ts
│   ├── draw-engine.ts
│   ├── png.ts
│   └── fs-utils.ts
├── tests/
│   └── drawdot.test.ts
├── package.json
├── tsconfig.json
└── README.md
```

## 4. データモデル

### 4.1 ドキュメント JSON
キャンバスの編集状態は PNG と同時に JSON に保存する。

```json
{
  "version": 1,
  "width": 16,
  "height": 16,
  "palette": {
    "primary": "#ff0000ff",
    "secondary": "#00000000"
  },
  "pixels": ["#00000000", "#ff0000ff", "..."]
}
```

### 4.2 保存対象
- `<name>.json`: 編集用ソース
- `<name>.png`: 表示・成果物確認用

各コマンド適用後に上記 2 ファイルを上書き保存する。

## 5. CLI コマンド仕様

## 5.1 create
新規キャンバス作成。

例:
```bash
node dist/cli.js create \
  --canvas /abs/path/art/cat.json \
  --size 16 \
  --background transparent
```

- 許可サイズ: 8, 16, 32, 64, 128
- `--background`: `transparent` または色コード

## 5.2 apply
既存キャンバスに複数コマンドを適用。

例:
```bash
node dist/cli.js apply \
  --canvas /abs/path/art/cat.json \
  --commands '[
    {"op":"palette.set","slot":"primary","color":"#ff0000"},
    {"op":"dot","x":1,"y":1},
    {"op":"line","x1":1,"y1":1,"x2":5,"y2":5},
    {"op":"rect.fill","x":8,"y":8,"w":3,"h":3,"color":"#00ff00"}
  ]'
```

### command 一覧
- `palette.set`
- `dot`
- `erase`
- `line`
- `rect`
- `rect.fill`
- `fill`

### 色指定ルール
- `#rgb`
- `#rrggbb`
- `#rrggbbaa`
- 省略時は palette の `primary` を使用
- `erase` は透明色を書き込む

## 5.3 inspect
編集結果確認用にメタ情報を返す。
- width / height
- palette
- 出力 PNG パス
- 非透明ピクセル数

## 6. 描画アルゴリズム

### 6.1 dot / erase
- 単一点に RGBA を書き込む

### 6.2 line
- Bresenham 法を採用
- 端点を含む

### 6.3 rect / rect.fill
- 境界線描画と内側塗りを分離

### 6.4 fill
- 4 近傍 flood fill
- 既存色と同色指定なら no-op

## 7. MCP 連携方針

`mcp-server.ts` は stdio/NDJSON で JSON-RPC 2.0 を実装する。

### 提供ツール
1. `create_canvas`
2. `apply_commands`
3. `inspect_canvas`

### 返却内容
- テキスト要約
- 保存先 PNG の絶対パス
- 実行コマンド数
- 更新後パレット

### mcp-servers.json 設定例
```json
{
  "mcpServers": {
    "drawdot": {
      "name": "drawdot",
      "transport": "stdio",
      "command": "node",
      "args": [
        "/Users/osia/Documents/claude/lllmAgents/proj/drawDot Cli/dist/src/mcp-server.js"
      ],
      "permissionLevel": "auto"
    }
  }
}
```

## 8. 検証方針

### 自動テスト
- create で全許可サイズを作成できる
- dot / line / rect / rect.fill / fill / erase / palette.set が動く
- 1 回の apply で複数コマンドを順に処理できる
- PNG / JSON の両方が保存される

### 統合検証
- `scripts/verify.mjs` で CLI を実行
- `sandbox/` に検証用 JSON / PNG を出力
- 代表的な描画結果を inspect で確認

## 9. 非機能要件
- 相対パスは禁止
- 例外メッセージは日本語中心で返す
- 範囲外座標はエラー
- ディレクトリが存在しない場合は自動作成

## 10. 反復改善ループ
- drawDot は refinement session JSON を保持する
- 1 iteration ごとに Vision の分析結果を受け取り、`suggestedEdits` を適用する
- 画像そのものは保存済み PNG を `vision_analyze` に渡して共有する
- ループの停止条件は `done=true` / `maxIterations` / repeated summary / stagnant
- drawDot MCP は状態管理と再描画を担当し、Vision 呼び出し自体はホスト側ツールに委ねる

## 11. 現在の制約
- drawDot MCP サーバ単体では Vision LLM を直接内包しない
- 完全自律の単一サーバではなく、MCP + vision_analyze + Skill の協調実装である

## 12. 実装完了条件
- README に CLI/MCP の使い方がある
- verify と test がパスする
- 設計書のキーワード（MCP, CLI, PNG, palette, fill）と実装内容が一致する
