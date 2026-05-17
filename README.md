# drawDot Cli

CLI と MCP server の両方で使えるドット絵描画ツールです。生成AI から 8 / 16 / 32 / 64 / 128 px の正方キャンバスに対して、複数の描画コマンドを 1 回で実行できます。

## セットアップ

```bash
cd "/Users/osia/Documents/claude/lllmAgents/proj/drawDot Cli"
npm install
npm run build
```

## CLI 使い方

### 1. キャンバス作成

```bash
node dist/src/cli.js create \
  --canvas "/Users/osia/Documents/claude/lllmAgents/proj/drawDot Cli/sandbox/sample.json" \
  --size 16 \
  --background transparent
```

### 2. 複数コマンド適用

```bash
node dist/src/cli.js apply \
  --canvas "/Users/osia/Documents/claude/lllmAgents/proj/drawDot Cli/sandbox/sample.json" \
  --commands '[
    {"op":"palette.set","slot":"primary","color":"#ff0000"},
    {"op":"dot","x":1,"y":1},
    {"op":"line","x1":1,"y1":1,"x2":6,"y2":6},
    {"op":"rect","x":8,"y":1,"w":5,"h":5,"color":"#00ff00"},
    {"op":"rect.fill","x":2,"y":10,"w":4,"h":4,"color":"#0000ff"},
    {"op":"fill","x":15,"y":15,"color":"#222222"},
    {"op":"erase","x":1,"y":1}
  ]'
```

### 3. 状態確認

```bash
node dist/src/cli.js inspect \
  --canvas "/Users/osia/Documents/claude/lllmAgents/proj/drawDot Cli/sandbox/sample.json"
```

## コマンド仕様

- `palette.set`: `primary` / `secondary` の palette を更新
- `dot`: 1 ピクセル描画
- `erase`: 1 ピクセルを透明化
- `line`: Bresenham 法の直線
- `rect`: 枠線矩形
- `rect.fill`: 塗り矩形
- `fill`: 4 近傍 flood fill

色は `#rgb`, `#rrggbb`, `#rrggbbaa`, `transparent` を受け付けます。

## 背景の透過 vs 単色

`create --background` で選択します。 PNG は **RGBA truecolor (color type 6)** で書き出すので、 alpha 0 がそのまま透過になります。

```
# 透過背景 (省略時もこれ)
node dist/src/cli.js create --canvas /abs/path.json --size 32

# 透過背景 (明示)
node dist/src/cli.js create --canvas /abs/path.json --size 32 --background transparent

# 単色背景 (例: 空色)
node dist/src/cli.js create --canvas /abs/path.json --size 32 --background "#87ceeb"
```

## 画像情報の確認

PNG のサイズや非透過ピクセル数を確認したい時は `inspect` を使う。 戻り値に `width`, `height`, `pngPath`, `nonTransparentPixels` 等が含まれる:

```
node dist/src/cli.js inspect --canvas /abs/path.json
# → { width, height, pngPath, palette, nonTransparentPixels }
```

外部の画像ライブラリ (Pillow 等) は不要です。

## 保存形式

1 コマンドごとに次の 2 ファイルを保存します。

- `<canvas>.json`: 編集可能なキャンバス情報
- `<canvas>.png`: プレビュー PNG

## 反復改善のアニメ APNG 自動出力

`refinement-start` から `refinement-finalize` までの間、 各反復後の canvas 状態が session に蓄積されます。 `refinement-finalize` 時に **frames が 2 つ以上あれば自動で APNG (Animated PNG) を出力** します。

- 出力先: `<canvas>.refinement.apng.png`
- 形式: 標準 PNG の後方互換拡張 (acTL/fcTL/fdAT chunks)。 APNG 対応ブラウザ (Chrome/Safari/Firefox) や macOS Preview でアニメ再生可。 非対応 viewer では 1 フレーム目だけ静止画として表示される
- 透過: RGBA で出力されるため、 透過背景の反復過程もそのままアニメ化される
- フレーム間隔: 各 600ms、 最終フレームのみ 1500ms (仕上がり確認のためポーズ)

finalize の戻り値に `apngPath` が含まれます。

## MCP 連携

`dist/src/mcp-server.js` を stdio MCP server として起動できます。

### 提供ツール
- `create_canvas`
- `apply_commands`
- `inspect_canvas`

### mcp-servers.json 例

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

この設定後、アプリ側で `/mcp reload` すると `mcp__drawdot__create_canvas` などのツールとして使えます。

## 反復改善ループ

このツールは、単発描画だけでなく **反復改善セッション** を持ちます。

### 追加された機能
- `start_refinement_session`: 目標と停止条件を持つセッション開始
- `get_refinement_prompt`: `vision_analyze` に渡す構造化プロンプト取得
- `refine_with_feedback`: Vision の分析結果を受けて追加描画し、停止条件を判定
- `get_refinement_status`: 現在の反復状況を取得
- `finalize_refinement`: 明示終了

### 反復の考え方
1. drawDot で下描きを作る
2. `inspect_canvas` で PNG パスを得る
3. `vision_analyze` で画像を分析する
4. 返ってきた JSON の `suggestedEdits` を `refine_with_feedback` に渡す
5. `done=true` または停止条件成立まで繰り返す

### 停止条件
- Vision が `done=true` を返した
- `maxIterations` に到達した
- 同じ summary が連続した
- 変化が止まった

### 重要
- drawDot MCP サーバ自身は Vision LLM を内蔵していません
- 画像認識はホスト側の `vision_analyze` と組み合わせて使います
- つまり **MCP + Vision + Skill** を組み合わせることで、「途中でやめにくい」反復改善を実現します

## テストと検証

```bash
npm test
npm run verify
```

検証結果は `sandbox/verification-report.json` に保存されます。
