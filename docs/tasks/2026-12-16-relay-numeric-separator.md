# 指示書: Apps Script で保存できない数値の書き方を直す

## 目的と背景

`relay/Code.gs` を Apps Script エディタで保存すると「構文エラー: ParseError: Unexpected token ILLEGAL 行: 112」で断られる。`const DAY_MS = 86_400_000;` の数値の区切り文字（`_`）に、Apps Script の保存時の構文チェックが対応していないため。Node のテストでは検出できなかった。

## 変更対象

`relay/Code.gs`、`tests/relay-import.test.mjs`（または `tests/relay.test.mjs`）

## 仕様

- `86_400_000` を `86400000` にする。ほかの動きは変えない。
- `relay/Code.gs` 全体を見直し、Apps Script が対応していない構文（数値の区切り文字、`??=` `||=` `&&=`、クラスの private フィールド `#x`、トップレベル await、正規表現の `v` フラグなど）が残っていないか確認し、あれば同じ動きのまま直す。`?.`、`??`、スプレッドは使ってよい。
- `relay/Code.gs` に数値の区切り文字と論理代入がないことを確かめるテストを1件足す。

## 制約・確認方法

- `app.js` など、ほかのファイルは変えない。commit・push はしない。
- `node --test tests/` が通る。
