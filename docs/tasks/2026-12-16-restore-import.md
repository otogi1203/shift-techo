# 指示書: Googleカレンダーからの取り込み機能を戻す

## 目的と背景

コミット `aff2793` で外した取り込み機能を、ユーザーがやはり使いたいとのこと。設定に登録した勤務先の名前がタイトルに入った Googleカレンダーの予定を、日付と開始・終了時刻つきでシフトとして取り込む。外す直前の状態はコミット `b205237` にある（`git show b205237:app.js` などで読める）。

## 仕様

- 次のファイルを `b205237` の内容と完全に同じに戻す: `README.md`、`app.js`、`relay/Code.gs`、`tests/mock-relay.mjs`、`tests/support/app.mjs`、`tests/relay.test.mjs`、`tests/app-import.test.mjs`、`tests/relay-import.test.mjs`。
- `aff2793` で入れた後始末（`cleanUpImportedShifts` とその呼び出し）は必ず消す。残すと、起動のたびに取り込んだシフトを消すか聞いてしまう。
- 後始末用の `tests/app-cleanup.test.mjs` は削除する。
- `sw.js` の `CACHE` は `shift-techo-v8` にする（v6 や v7 に戻さない）。
- 後始末で `ignoredEvents`、`settings.importEvents`、`settings.lastImport` が消えた保存データでも、起動と取り込みが正しく動くことを確かめるテストを `tests/app-import.test.mjs` に1件足す。このとき取り込んだシフトの日付・開始・終了が予定と一致することも見る。

## やらないこと

- 上に書いた以外の変更。`docs/` の過去の指示書、`index.html`、`style.css`、`relay/appsscript.json` は変えない。
- commit・push・ブランチの切り替え、外部への通信。

## 確認方法

- `node --check app.js` と `node --test tests/` が通る。
- `git diff b205237 -- README.md app.js relay tests/mock-relay.mjs tests/support tests/relay.test.mjs tests/relay-import.test.mjs index.html style.css` が空。
