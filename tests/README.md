# tests

## 単体テスト

```
node --test tests/
```

`web/judge/` の判定ロジックを、合成データ（`tests/fixtures-sample/`）の期待値と突き合わせます。実在の PC の情報は入っていません。

## その他の確認

- `node tests/security.mjs`：安全性のチェック（外部送信・許可リスト・危険な呼び出しがないか）。
- `node tests/tools/check-ps-encoding.mjs`：`ps/` 以下の .ps1 / .cs が ASCII のみ・CRLF であることの確認（Windows PowerShell 5.1 は UTF-8（BOM なし）や LF で壊れるため）。
- `node tests/tools/actions-dry.mjs`：「直す」ボタンが組み立てるコマンドを、実行せずに検証する（保守者向け。`tests/fixtures/real/` が必要）。

## 実機データ（保守者向け）

`tests/fixtures/real/` は実機から取った凍結データの置き場で、**gitignore 済み（リポジトリには入りません）**。
`tests/tools/` の比較ツール（`diff-items.mjs`・`compare-live.mjs`・`to-facts.mjs` など）は、このデータを使う保守者専用です。
データを取る・正解を作るための Python スクリプトは、旧版のチェックアウトが必要なため同梱していません。
`fixtures/real` が無くても `node --test tests/` は通ります（該当部分は skip）。

node は開発機だけに必要です（v26 で確認）。利用者の PC には要りません。
