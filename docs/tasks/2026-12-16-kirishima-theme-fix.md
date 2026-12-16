# 指示書: 「霧島」テーマを最新の霧島の色に合わせる

## 目的と背景

`docs/tasks/2026-12-16-themes.md` で入れた `kirishima` テーマは、霧島の古い版のベージュ（`#f5f2e6`）を元にしていた。最新の霧島は、黄みのない青みがかった白の背景に白いカード。利用者からも「もっと明るい白」と指摘があった。`kirishima` だけを直す。

## 変更対象

`style.css`、`index.html`（`themes` の `kirishima` の背景色）、`tests/app-theme.test.mjs`。未公開なので `sw.js` の `CACHE` は v4 のままにする。

## 仕様

`[data-theme="kirishima"]` を次の値にする。

| 変数 | 値 | 霧島での元 |
| --- | --- | --- |
| `--bg` | `#f7f7fa` | background |
| `--surface` | `#ffffff` | surface |
| `--ink` | `#1f242b` | textPrimary |
| `--muted` | `#5c636e` | textSecondary |
| `--accent` | `#00c3d0` | カレンダーの「今日」の丸（明るいターコイズ） |
| `--on-accent` | `#04282b` | |
| `--accent-ink` | `#146375` | accent |
| `--sun` | `#c8102e` | |
| `--sat` | `#0a5fd0` | |
| `--line` | `#d0d4db` | |
| `--input` | `#f7f7fa` | |
| `--hover` / `--pressed` | `#f0f1f5` / `#e5e7ed` | |
| `--accent-hover` / `--accent-pressed` | `#1fcdd8` / `#00b3bf` | |
| `--accent-soft` | `#e2f6f8` | |
| `--danger` / `--danger-line` | `#a62e3b` / `#e0b4ba` | error |
| `--warn` / `--warn-bg` / `--warn-line` | `#7a4d0f` / `#fdf3de` / `#e3c890` | warning |
| `--bar-soft` | `#8ccfd6` | |
| `--toast-bg` / `--toast-ink` | `#1f242b` / `#ffffff` | |

- 背景と白いカードの明るさが近いので、霧島と同じように `.card` と `.cal-summary` に 1px の薄い線（`#dee0e6`）を付ける。変数（例 `--card-line`）にし、暗い2テーマでは透明にして見た目を変えない。寸法は変えない（`box-shadow: inset 0 0 0 1px` など）。
- 霧島テーマでは、主ボタンの枠線が塗りより濃く浮かないようにする（枠は塗りと同じ色でよい）。
- 黄み・ベージュの色をこのテーマに残さない（警告の色は除く）。

## 制約・やらないこと

- `kirishima-night` と `night` の色、配置、操作、同期処理は変えない。
- commit・push はしない。

## 受け入れ条件・確認方法

- `node --check app.js` と `node --test tests/` が通る。
- 霧島テーマの主な文字と背景の組み合わせが 4.5:1 以上（既存テストで確認）。`themes` の背景色と CSS の `--bg` が3テーマとも一致することをテストする。
