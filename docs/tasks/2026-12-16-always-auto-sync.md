# 指示書: ずっと自動で同期（Google Apps Script 中継）

## 目的と背景

シフト手帳は静的な PWA（ビルドなし、GitHub Pages で公開）。今は OAuth の implicit flow で得たトークンをブラウザに持ち、約1時間で切れると自動同期が止まる。利用者の Google アカウントで動く Google Apps Script（GAS）のウェブアプリを中継にして、期限なしで自動同期できるようにする。中継を使わない今の方式も残す。

## 変更対象

- `relay/Code.gs`、`relay/appsscript.json`（GAS 側）
  - 今あるものは Claude が書いた下書きで、正式なコードではない。以下の仕様をもとに確認し、書き直すこと。
- `app.js`、`style.css`、`sw.js`（`CACHE` を `shift-techo-v3` に上げる）
- `README.md`
- `tests/`（Node 標準の `node:test` のみ。npm パッケージは追加しない）

## 仕様 A: 中継

`appsscript.json`: V8、`Asia/Tokyo`、Calendar 拡張サービス v3（`Calendar`）。スコープは `calendar.events`、`calendar.readonly`、`script.external_request` だけ。webapp は `executeAs: USER_DEPLOYING`、`access: ANYONE_ANONYMOUS`。

`doGet` は動作確認用の短い固定文だけを返し、個人情報は出さない。

`doPost` は JSON 文字列を受け取り、必ず JSON を返す。例外も外に漏らさず次の形にする（HTML のエラー画面になるとブラウザから読めないため）。

- 成功: `{ok: true, data}`
- 失敗: `{ok: false, status, message}`。status は HTTP 風の数値。カレンダーの例外は `err.details.code` を使い、なければ 500

| action | 入力 | 戻り値 |
| --- | --- | --- |
| `pair` | `token` | `{key}` |
| `unpair` | `key` | `null` |
| `calendars` | `key` | `[{id, primary, summary, summaryOverride}]`（書き込めるもの） |
| `ops` | `key`, `ops`（最大20件） | 1件ごとの `{ok, id}` または `{ok: false, status, message}` の配列（入力と同じ順） |

### 合鍵

- `pair` は次の両方を満たすときだけ合鍵を発行する。満たさなければ 403。
  1. `https://oauth2.googleapis.com/tokeninfo` で調べた `aud` が、定数 `CLIENT_ID` と一致する
  2. そのトークンで読んだ `calendars/primary` の `id` が、中継の持ち主の primary の `id` と一致する
- `CLIENT_ID` はリポジトリでは `'ここにクライアントIDを貼る'` という仮の値にする。
- 合鍵は UUID 2つをつないだ64文字の16進数。スクリプトプロパティには SHA-256 のハッシュだけを保存する。最大10台で、超えたら古いものから外す。更新は `LockService` で守る。
- `pair` 以外は合鍵を必須とし、正しくなければ 401。

### 予定の操作

- `{op: 'delete', cal, id}`: 既にない、または `cancelled` なら成功扱い。
- `{op: 'upsert', cal, id, isNew, event}`: あれば更新、なければ指定された `id` で作成。ID が使えない（409）、または更新が 404/410 なら、ID なしで作成する。実際の予定 ID を返す。
- 更新・削除の前に予定を取得し、`extendedProperties.private.shiftTechoId` がない予定は 403 で拒否する（`cancelled` を除く）。
- `event` は許可した項目だけを通す: `summary`、`description`、`start`/`end` の `dateTime` と `timeZone`、`colorId`、`status`（`confirmed` 固定）、`extendedProperties.private.shiftTechoId`。`attendees` などは必ず落とす。`shiftTechoId` がなければ 400。
- 1件の失敗でほかを止めない。

## 仕様 B: アプリ

### 接続

- `settings.relayUrl` を追加。合鍵は別の localStorage キー `shift-techo-relay` に `{url, key}` で保存し、**JSON バックアップに含めない**。
- 同期できる条件は「中継がある、またはトークンが有効」。`renderSettings`、`requestSync`、`maybeAutoSync` などの判定をこれに合わせる。
- URL は `https://script.google.com/macros/s/<ID>/exec` だけを許可する。例外として、アプリ自体が `localhost` で動いているときだけ `http://localhost:<port>/` も許可（テスト用）。
- 中継への送信は `fetch(url, {method: 'POST', body: JSON文字列})`。プリフライトを避けるため Content-Type などのヘッダーは付けない。
- オンにする流れ: URL を保存 → トークンが有効なら `pair`、無効なら `beginAuth('pair')` で Google から戻ったあとに `pair`。成功したら未同期分をすぐ同期する。
- 中継から 401 が返ったら合鍵を消し、設定タブでもう一度オンにするよう案内する。それ以外の失敗では合鍵を残す。
- 「オフにする」「接続を解除」「すべてのデータを消去」では `unpair` を送り（失敗は無視）、合鍵を消す。

### 設定タブ

- オフのとき: 「ずっと自動で同期する」の折りたたみの中に、短い説明、URL 欄（`#relayUrl`）、「オンにする」ボタン。説明は「今は、接続してから約1時間たつと自動の同期が止まります。中継の URL を登録すると、止まらずに自動で同期できます。」
- オンのとき: 「● ずっと自動で同期: オン」と「オフにする」。1時間で切れるという説明は出さない。
- 中継があれば、クライアント ID が空でも同期ボタンを使える。
- 既存の見た目と書き方に合わせる。スマホ幅（375px）で崩れないこと。

### 同期処理

- 中継経由では10件ずつまとめて送る。直接方式は今までどおり1件ずつ。
- 新規の予定 ID はアプリが決める（`[a-v0-9]` だけ、`crypto.getRandomValues` で生成）。**送る前に**シフトへ保存し、未確定の印（例: `gcalNew`）を付ける。返事が届かずにやり直しても予定が二重にならないこと。直接方式でも同じにし、POST が 409 なら PUT する。
- 送信中に編集されたシフトは `dirty` のまま残す。
- 送信中に削除されたシフトは、作られた予定も後で消えること。
- 同期先カレンダーが変わったときは、元の予定の削除を `pendingDeletes` に積む。
- 1件が失敗しても残りは続け、最後に失敗を知らせる。通信エラーと 401 はその場で中断する。
- 成功して終わったあと、同期中に増えた変更があれば続けて自動同期する。失敗したときは続けない（無限ループ防止）。

## README

- 「ずっと自動で同期する（任意）」の節を追加: GAS プロジェクトの作成、2ファイルの貼り付け、`CLIENT_ID` の記入、ウェブアプリとしてデプロイ、URL をアプリに貼って「オンにする」までの手順。
- 中継の安全上の注意（URL は誰でも開けるが合鍵がないと操作できない、やめるときはデプロイをアーカイブする）を書く。
- 「サーバー側のプログラムも不要」「1時間で切れる」「データはサーバーに送られない」など、事実と合わなくなる記述を直す。ファイル構成の表も更新する。

## 制約

- 外部ライブラリとビルド工程を増やさない。既存の保存データをそのまま読めること。
- クライアント ID、メールアドレス、合鍵、実際の中継 URL をファイルに書かない。
- git の commit や push はしない。ネットワークへの公開作業もしない。

## 確認方法・受け入れ条件

- `node --check app.js` が通る。
- `node --test tests/` が通る。GAS のグローバルを差し替えて `relay/Code.gs` をそのまま読み込み、少なくとも次を確かめる: 別アプリの `aud` と別アカウントの拒否、合鍵なしの拒否、unpair 後の拒否、ハッシュだけの保存、同じ `id` の upsert を2回送っても予定が1件、無関係な予定の変更・削除の拒否、`attendees` が落ちること、1件の失敗がほかを止めないこと。
- `tests/mock-relay.mjs`: 本物の `relay/Code.gs` を使い、`http://localhost:8798/` で動く模擬中継。CORS は `Access-Control-Allow-Origin: *` だけを返し、OPTIONS には対応しない（プリフライトが起きたら失敗して気付けるように）。`GET /__events` で模擬カレンダーの中身を JSON で返す。Claude がブラウザでの確認に使う。模擬では `token` が `test-token` なら本人とみなす。

## やらないこと

- Google → アプリの取り込み、ほかの機能の変更、無関係なリファクタリング。
