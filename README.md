# シフト手帳

バイトのシフトを登録して、給料の見込みを計算し、Googleカレンダーへ同期できる Web アプリです。
スマホのホーム画面に追加すると、アプリのように全画面で使えます（PWA）。
アプリ本体はビルド不要で、静的ファイルを置くだけで動きます。ずっと自動で同期したい場合は、自分の Google アカウントで動く Google Apps Script の中継を追加できます。

## できること

- **カレンダー**: 日付をタップしてシフトを登録。よく使うシフト（早番・遅番など）はワンタップで登録。左右スワイプで月移動
- **日付またぎ**: 終了が開始より前なら翌日扱い（例: 22:00〜翌5:00）
- **給料計算**: 時給・休憩・深夜割増（22〜5時、%指定）・交通費から月ごとの見込み額を計算。年間の推移も表示
- **勤務先**: 複数登録でき、色は Googleカレンダーの予定色と同じ11色から選べる
- **Googleカレンダー同期**: 追加・変更・削除をそのまま反映（アプリ → Google の一方向）。同期先のカレンダーも選べる
- **オフライン**: 電波がなくても開いて登録でき、つながったときに同期
- **.ics 書き出し / バックアップ**: Google 連携なしでも取り込める .ics と、JSON での保存・復元

## テーマ

「設定」タブの「テーマ」で「霧島ナイト」「ナイト」「霧島」を選べます。選択はブラウザごとに保存されます。

テーマを足すには、`index.html` の `themes` に ID・表示名・背景色を登録し、`style.css` に同じ ID の `[data-theme="…"]` を追加して色の変数と `color-scheme` を定義します。

## スマホで使うまでの流れ

### 1. ネット上に公開する（GitHub Pages の例）

スマホから開くには HTTPS の URL が必要です。GitHub Pages なら無料で公開できます。

```bash
git init && git add . && git commit -m "シフト手帳"
gh repo create shift-techo --public --source . --push
gh api -X POST repos/{owner}/shift-techo/pages -f "source[branch]=main" -f "source[path]=/"
```

1〜2分で `https://<GitHubのユーザー名>.github.io/shift-techo/` で開けるようになります。
（Netlify や Cloudflare Pages に、このフォルダをそのままアップロードしても動きます）

> シフトや給与計算の設定はブラウザに保存されます。Googleカレンダーと同期すると、勤務先名・日時・休憩・メモなど、予定に必要な項目が Google に送られます。中継を使う場合は、自分の Google Apps Script を経由します。

### 2. スマホのホーム画面に追加する

- **iPhone**: Safari で URL を開く → 共有ボタン（□に↑）→「ホーム画面に追加」
- **Android**: Chrome で URL を開く →「設定」タブの「アプリとしてインストール」、またはメニュー（︙）→「アプリをインストール」

> データはブラウザごとに別々に保存されます。iPhone では Safari とホーム画面のアプリも別扱いなので、**先にホーム画面に追加してから**使い始めてください。機種変更に備えて、ときどき「バックアップ（JSON）を保存」しておくと安心です。

### 3. Googleカレンダー連携を設定する（初回のみ・約5分）

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成する
2. 「API とサービス → ライブラリ」で **Google Calendar API** を有効にする
3. 「Google Auth Platform（OAuth 同意画面）」を開き、以下を設定する
   - ユーザーの種類: **外部**
   - アプリ名・サポートメール: 任意
   - 「対象（テストユーザー）」に**自分の Google アカウント**を追加する
4. 「クライアント → クライアントを作成」で
   - アプリケーションの種類: **ウェブ アプリケーション**
   - **承認済みのリダイレクト URI**: アプリの「設定」タブに表示される URL（例: `https://<ユーザー名>.github.io/shift-techo/`）。パソコンで試すなら `http://localhost:8000/` も追加
5. 作成された **クライアント ID**（`〜.apps.googleusercontent.com`）をコピー
6. アプリの「設定」タブに貼り付けて「Googleアカウントで接続」を押す

> テスト中のアプリなので、ログイン時に「Google はこのアプリを確認していません」と表示されます。自分で作ったアプリなので「続行」で進めて問題ありません。
>
> Google の画面で `redirect_uri_mismatch` と出たら、手順4の URI が「設定」タブの表示と完全に一致しているか（最後の `/` も含めて）確認してください。

### ずっと自動で同期する（任意）

1. 同期に使う Google アカウントで [Google Apps Script](https://script.google.com/) を開き、「新しいプロジェクト」を作ります。
2. エディタにある `Code.gs` の中身を、このリポジトリの [`relay/Code.gs`](relay/Code.gs) で置き換えます。コード先頭の `CLIENT_ID` に、アプリの「設定」タブと同じ OAuth クライアント ID を入れます。
3. プロジェクトの設定で「マニフェスト ファイルをエディタで表示する」をオンにします。エディタに表示された `appsscript.json` の中身を [`relay/appsscript.json`](relay/appsscript.json) で置き換え、保存します。このマニフェストで Calendar 拡張サービスを追加します。Apps Script を標準の Google Cloud プロジェクトに紐づけている場合は、そのプロジェクトでも Google Calendar API を有効にします。 [マニフェストの編集](https://developers.google.com/apps-script/concepts/manifests)、[拡張サービスの設定](https://developers.google.com/apps-script/guides/services/advanced)
4. 「デプロイ → 新しいデプロイ」で種類を「ウェブアプリ」にします。「次のユーザーとして実行」は **自分**、「アクセスできるユーザー」は **全員**（Google にログインしていない人も含む設定）を選びます。「デプロイ」を押し、同期に使う Google アカウントでカレンダーへのアクセスを許可します。 [ウェブアプリのデプロイ](https://developers.google.com/apps-script/guides/web)
5. 発行された `/exec` で終わるウェブアプリの URL をコピーし、シフト手帳の「設定 → ずっと自動で同期する」に貼って「オンにする」を押します。Google の画面が出たら、中継をデプロイしたアカウントでログインします。

中継 URL は誰でも開けます。カレンダーの一覧取得や予定の操作には、最初の接続で発行される端末ごとの合鍵が必要です。合鍵はブラウザに保存され、JSON バックアップには含まれません。中継は最大10台分の合鍵を保持し、11台目を登録すると最も古い合鍵が無効になります。

端末で中継の利用をやめるときは「オフにする」を押します。中継そのものを停止するには、Apps Script の「デプロイ → デプロイを管理」で該当のデプロイをアーカイブします。 [デプロイの管理](https://developers.google.com/apps-script/concepts/deployments)

### 同期のしくみ

- シフトを保存・削除すると「未同期」の印が付きます。「シフトを保存したら自動で同期する」がオンで、中継か有効な Google ログインがあれば反映されます。オフライン中の変更は、アプリがオンラインに戻ったときに同期します
- 中継を使う場合は、アプリの Google ログインが切れたあとも自動同期が続きます。直接同期ではログインが約1時間で切れます。そのあとは画面上部の「同期する」からログインし直して同期できます
- 「◯月を同期」「全シフトを同期」は、Google 側で予定を消してしまった場合などに作り直すときに使います
- Google 側で予定を編集しても、アプリには戻りません（一方向同期）

## パソコンで動かす

```bash
python3 -m http.server 8000
```

ブラウザで http://localhost:8000 を開きます。

中継のテストは `node --test tests/` で実行できます。`node tests/mock-relay.mjs` を起動すると、localhost のアプリから `http://localhost:8798/` を中継 URL として使えます。模擬中継は `test-token` を受け付け、`GET /__events` で模擬カレンダーの内容を確認できます。

## ファイル構成

| ファイル | 内容 |
| --- | --- |
| `index.html` | 画面の骨組み |
| `style.css` | 見た目 |
| `app.js` | データ保存・給料計算・Google 同期など全ロジック |
| `manifest.webmanifest` | ホーム画面アプリとしての名前・アイコン |
| `sw.js` | オフラインで開けるようにするキャッシュ処理 |
| `icons/` | アプリのアイコン |
| `relay/Code.gs` | 任意の Apps Script 中継 |
| `relay/appsscript.json` | 中継のマニフェストと権限設定 |
| `tests/` | Node.js のテストとローカル用模擬中継 |

アプリを更新して公開し直すときは、`sw.js` の `CACHE` の番号（現在は `shift-techo-v5`）を上げると、Service Worker が古いキャッシュを削除します。

## この先の拡張アイデア

- Google 側の変更を取り込む双方向同期
- 給料日（締め日）ベースの集計
- Firebase などでデータを複数端末で共有
