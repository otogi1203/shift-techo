# 指示書: Googleカレンダーからの取り込み機能を外す

## 目的と背景

ユーザーが必要としているのは「アプリのシフト → Googleカレンダー」の一方向同期だけで、逆向きの取り込みは使わない。コミット `6eb6b17` と `b205237` で入れた取り込み機能を、アプリと中継の両方から取り除く。取り込み前の状態はコミット `56bf88d` にある（`git show 56bf88d:app.js` などで読める）。

## 変更対象と仕様

### 1. 取り込み前の内容に戻す

次のファイルを、下の例外を除いて `56bf88d` の内容と完全に同じにする。

- `README.md`
- `relay/Code.gs`（例外なし。1文字も違わないこと。`find` と、そのための定数・関数はすべて消える）
- `tests/mock-relay.mjs`
- `tests/support/app.mjs`（下の 2 のテストに必要な差し替え口だけは残してよい）
- `app.js`（例外は下の 2 だけ）

`tests/app-import.test.mjs` と `tests/relay-import.test.mjs` は削除する。ただし「Code.gs に数値の区切り文字や論理代入演算子がない」テストは `tests/relay.test.mjs` に移して残す。

### 2. 取り込み済みのデータの後始末（`app.js`）

取り込みを一度でもオンにした端末には、`source` を持つシフト、`ignoredEvents`、`settings.importEvents`、`settings.lastImport` が保存されていることがある。バックアップの JSON にも入りうる。

- 起動時の読み込みとバックアップからの復元の両方で、同じ小さな関数を1つ通して片付ける。
- `source` を持つシフトが1件以上あるときだけ、一度確認を出す。文言:
  `取り込み機能はなくなりました。Googleカレンダーから取り込んだシフト N 件をアプリから消しますか？（「キャンセル」で普通のシフトとして残ります。残したシフトは「全シフトを同期」で Google にも送られます。どちらでも Google の元の予定は消えません）`
  - OK: `source` を持つシフトだけを消す。
  - キャンセル: `source` だけを外して残す。ほかの項目（`dirty: false` を含む）は変えない。起動しただけで Google に送られないこと。
- `ignoredEvents`、`settings.importEvents`、`settings.lastImport` は確認なしで取り除く。
- 片付けた結果はすぐ保存し、次の起動で確認を再び出さない。上の項目が何もないデータでは、確認も保存もしない。
- 手入力のシフト、`pendingDeletes`、勤務先、そのほかの設定は変えない。`pendingDeletes` に何も足さない。

### 3. `sw.js`

`CACHE` を `shift-techo-v7` にする（v5 に戻さないこと）。

## テスト

`tests/` に後始末のテストを足す: OK を選んだ場合、キャンセルを選んだ場合、次の起動で確認が出ないこと、`source` がないデータでは確認が出ずシフトが変わらないこと、Google への通信が起きないこと。

## 制約・やらないこと

- シフトを Google に送る同期、中継の接続、テーマ、カレンダーの枠線の動きを変えない。
- `docs/` の過去の指示書は変えない。`relay/appsscript.json`、`index.html`、`style.css` も変えない。
- commit・push・ブランチの切り替えはしない。外部への通信もしない。

## 確認方法

- `node --check app.js` と `node --test tests/` が通る。
- `git diff 56bf88d -- relay README.md tests/mock-relay.mjs index.html style.css` が空。
- `git diff 56bf88d -- app.js` に残るのは 2 の後始末だけ。
- `app.js`、`relay/Code.gs`、`README.md` に `importEvents(`、`findEvents`、「今すぐ取り込む」が残っていない。
