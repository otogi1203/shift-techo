# 指示書: 給料タブの「◯年の推移」を外す

## 目的と背景

ユーザーから、給料タブの年間の推移はいらないと言われた。

## 仕様

- `app.js` の `renderPay`: 「${view.y}年の推移」のカード（年間の累計と12か月の棒グラフ）を丸ごと消す。そのためだけの変数（`months`、`ytotal`、`max`）と、`data-month` を押して月を移る処理も消す。
- `style.css`: 使われなくなる `.year-bars`、`.ybar` 関連の指定と、各テーマの `--bar-soft` を、ほかで使われていないことを確かめて消す。
- `README.md` の給料計算の説明から「年間の推移も表示」を消す。
- `sw.js` の `CACHE` を `shift-techo-v9` にする。
- 今月の見込み給料、勤務先ごとの内訳、注意書き、画面上部の月の切り替えは変えない。
- 既存のテストが消した部分に触れていれば合わせて直す。新しいテストは不要。

## やらないこと

- ほかの見た目や動きの変更、commit・push、外部への通信。`relay/` と `docs/` は変えない。

## 確認方法

- `node --check app.js` と `node --test tests/` が通る。
- `app.js`、`style.css` に `ybar`、`year-bars`、`bar-soft`、`data-month`、`dataset.month` が残っていない。
