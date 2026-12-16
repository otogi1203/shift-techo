'use strict';

/* =========================================================
   シフト手帳 — シフト管理 + 給料計算 + Googleカレンダー同期
   データはブラウザの localStorage に保存します。
   ========================================================= */

const STORAGE_KEY = 'shift-techo-v1';
const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',    // 予定の作成・更新・削除
  'https://www.googleapis.com/auth/calendar.readonly',  // 同期先カレンダーの一覧取得
];
const API = 'https://www.googleapis.com/calendar/v3';
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Tokyo';
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

// Googleカレンダーの予定色（colorId と色）。勤務先の色はこの中から選ぶので、同期後も同じ色になる
const GCOLORS = [
  { id: '11', hex: '#d50000', soft: '#ff8a80', name: 'トマト' },
  { id: '4',  hex: '#e67c73', soft: '#f7b5ae', name: 'フラミンゴ' },
  { id: '6',  hex: '#f4511e', soft: '#ff9d76', name: 'ミカン' },
  { id: '5',  hex: '#f6bf26', soft: '#ffd766', name: 'バナナ' },
  { id: '2',  hex: '#33b679', soft: '#8ddcb0', name: 'セージ' },
  { id: '10', hex: '#0b8043', soft: '#5fbf8f', name: 'バジル' },
  { id: '7',  hex: '#039be5', soft: '#8ecbff', name: 'ピーコック' },
  { id: '9',  hex: '#3f51b5', soft: '#a3b2ff', name: 'ブルーベリー' },
  { id: '1',  hex: '#7986cb', soft: '#cfd3fa', name: 'ラベンダー' },
  { id: '3',  hex: '#8e24aa', soft: '#dba0ec', name: 'ブドウ' },
  { id: '8',  hex: '#616161', soft: '#c3c9cc', name: 'グラファイト' },
];

/* ---------- 小物 ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fmtT = t => t.replace(/^0(\d)/, '$1');
const yen = n => '¥' + Math.round(n).toLocaleString('ja-JP');
const hrs = min => { const h = Math.floor(min / 60), m = Math.round(min % 60); return m ? (h ? `${h}時間${m}分` : `${m}分`) : `${h}時間`; };
const hrsShort = min => `${(min / 60).toFixed(1).replace(/\.0$/, '')}h`;
const getWp = id => state.workplaces.find(w => w.id === id);
const colorOf = wp => GCOLORS.find(c => c.id === wp?.colorId) || GCOLORS[10];
const shiftColors = ({ hex, soft }) => `--shift-hex:${hex};--shift-soft:${soft}`;

/* ---------- 保存 ---------- */
function defaultState() {
  return {
    workplaces: [],
    shifts: [],          // {id, date, workplaceId, start, end, break, memo, dirty, gcalId, gcalCal, gcalNew, source}
    pendingDeletes: [],  // Googleカレンダー側でまだ消していない予定 {cal, id}
    ignoredEvents: [],   // 取り込み対象から外した予定 {cal, id, date}
    actualPay: {},       // 働いた月（YYYY-MM）ごとの実際の給料（円）
    settings: {
      clientId: '',
      relayUrl: '',
      calendarId: 'primary',
      calendarName: 'メインのカレンダー',
      autoSync: true,
      everConnected: false,
      lastSync: null,
      importEvents: false,
      lastImport: null,
    },
  };
}
function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      const d = defaultState();
      return { ...d, ...s, settings: { ...d.settings, ...(s.settings || {}) } };
    }
  } catch (e) { console.warn('保存データを読めませんでした', e); }
  // 初回はサンプルの勤務先を1件用意しておく
  const d = defaultState();
  d.workplaces.push({
    id: uid(), name: 'カフェ', colorId: '6', wage: 1150, nightPremium: 25, transport: 0,
    templates: [
      { id: uid(), label: '早番', start: '09:00', end: '15:00', break: 45 },
      { id: uid(), label: '遅番', start: '17:00', end: '22:00', break: 0 },
    ],
  });
  return d;
}
let state = load();
let stateRevision = 0;
function persist(next) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}
function save(next = state) {
  persist(next);
  stateRevision++;
  state = next;
}

function saveActualPay(month, raw) {
  const digits = raw.replace(/[０-９]/g, c => String(c.charCodeAt(0) - '０'.charCodeAt(0)))
    .replace(/[\s,，¥￥円]/g, '');
  if (!/^[0-9]{0,9}$/.test(digits)) return;

  const actualPay = { ...state.actualPay };
  if (digits) actualPay[month] = Number(digits);
  else delete actualPay[month];
  // 給料の記録は進行中の同期や取り込みに影響させない。
  persist({ ...state, actualPay });
  state.actualPay = actualPay;
}

function actualPayText(month) {
  return state.actualPay?.[month]?.toLocaleString('ja-JP') ?? '';
}

/* ---------- 計算 ---------- */
// 終了が開始以前なら日付をまたぐシフトとして扱う
function span(s) { const a = toMin(s.start); let b = toMin(s.end); if (b <= a) b += 1440; return [a, b]; }
const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));

function calc(s) {
  const wp = getWp(s.workplaceId);
  const [a, b] = span(s);
  const total = b - a;
  // 深夜帯 22:00〜翌5:00（0〜5時に始まるシフトも考慮）
  let night = overlap(a, b, 0, 300) + overlap(a, b, 1320, 1740) + overlap(a, b, 2760, 3180);
  const brk = Math.min(Math.max(0, +s.break || 0), total);
  // 休憩はまず通常時間から差し引く
  let normal = total - night;
  const fromNormal = Math.min(brk, normal);
  normal -= fromNormal;
  night -= brk - fromNormal;
  const wage = +wp?.wage || 0;
  const rate = 1 + (+wp?.nightPremium || 0) / 100;
  const pay = Math.round(normal / 60 * wage + night / 60 * wage * rate);
  const transport = +wp?.transport || 0;
  return { work: normal + night, night, pay, transport, total: pay + transport };
}

const shiftsOn = date => state.shifts.filter(s => s.date === date).sort((a, b) => a.start.localeCompare(b.start));
const shiftsInMonth = (y, m) => { const p = `${y}-${pad(m + 1)}-`; return state.shifts.filter(s => s.date.startsWith(p)); };

function summarize(list) {
  const blank = () => ({ days: new Set(), count: 0, work: 0, night: 0, pay: 0, transport: 0, total: 0 });
  const r = { ...blank(), byWp: new Map() };
  for (const s of list) {
    const c = calc(s);
    if (!r.byWp.has(s.workplaceId)) r.byWp.set(s.workplaceId, blank());
    for (const t of [r, r.byWp.get(s.workplaceId)]) {
      t.days.add(s.date); t.count++;
      t.work += c.work; t.night += c.night; t.pay += c.pay; t.transport += c.transport; t.total += c.total;
    }
  }
  return r;
}

/* ---------- シフトの追加・削除 ---------- */
function addShift(v) {
  state.shifts.push({ id: uid(), ...v, dirty: true, gcalId: null, gcalCal: null });
  save(); render(); maybeAutoSync();
}
function queueDelete(s) {
  if (s.source) return;
  const cal = s.gcalCal || state.settings.calendarId;
  if (s.gcalId && !state.pendingDeletes.some(d => d.cal === cal && d.id === s.gcalId)) {
    // 未確定の予定は、中継で Google が別の ID を付けていることがある。
    const shiftTechoId = (s.gcalNew || s.dirty) && s.id;
    state.pendingDeletes.push({ cal, id: s.gcalId, ...(shiftTechoId ? { shiftTechoId } : {}) });
  }
}
const shiftRevisions = new WeakMap();
function markDirty(s) {
  if (s.source) return;
  s.dirty = true;
  shiftRevisions.set(s, (shiftRevisions.get(s) || 0) + 1);
}
function detachEvent(s) {
  queueDelete(s);
  s.gcalId = null;
  s.gcalCal = null;
  delete s.gcalNew;
  markDirty(s);
}
function deleteShift(id) {
  const s = state.shifts.find(x => x.id === id);
  if (!s) return;
  if (s.source) {
    const { cal, id, date } = s.source;
    state.ignoredEvents.push({ cal, id, date });
  } else queueDelete(s);
  state.shifts = state.shifts.filter(x => x.id !== id);
  save(); render(); maybeAutoSync();
}

/* =========================================================
   描画
   ========================================================= */
const view = { y: new Date().getFullYear(), m: new Date().getMonth(), tab: 'calendar' };

function render() {
  const tab = view.tab;
  if (tab !== renderedTab) {
    endMonthTouch();
    clearMonthSlide();
    renderedTab = tab;
    swipeArea.classList.toggle('month-swipe', tab !== 'settings');
  }
  for (const t of ['calendar', 'pay', 'settings']) $(`#view-${t}`).hidden = t !== tab;
  document.querySelectorAll('.tabbar button').forEach(b => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-current', active ? 'page' : 'false');
  });
  $('#monthNav').hidden = tab === 'settings';
  $('#pageTitle').hidden = tab !== 'settings';
  $('#todayBtn').hidden = tab === 'settings';
  $('#monthLabel').textContent = `${view.y}年${view.m + 1}月`;
  if (tab === 'calendar') renderCalendar();
  if (tab === 'pay') renderPay();
  if (tab === 'settings') renderSettings();
  if (monthSlide) {
    for (const neighbor of monthSlide.neighbors.values()) renderMonthNeighbor(neighbor);
  }
  renderSyncBanner();
}

function chip(s) {
  const c = colorOf(getWp(s.workplaceId));
  return `<span class="chip" style="--shift-soft:${c.soft}">${fmtT(s.start)}</span>`;
}

function calendarGridHTML(y, m) {
  const first = new Date(y, m, 1);
  const lastDate = new Date(y, m + 1, 0).getDate();
  const cells = Math.ceil((first.getDay() + lastDate) / 7) * 7;
  const today = ymd(new Date());
  let html = '';
  for (let i = 0; i < cells; i++) {
    const d = new Date(y, m, 1 - first.getDay() + i);
    const key = ymd(d);
    const list = shiftsOn(key);
    const cls = ['cell', `dow${d.getDay()}`];
    if (d.getMonth() !== m) cls.push('out');
    if (key === today) cls.push('today');
    const label = `${d.getMonth() + 1}月${d.getDate()}日 シフト${list.length}件`;
    html += `<button class="${cls.join(' ')}" data-date="${key}" aria-label="${label}"${key === today ? ' aria-current="date"' : ''}>
      <span class="dnum">${d.getDate()}</span>
      ${list.slice(0, 3).map(chip).join('')}
      ${list.length > 3 ? `<span class="more">+${list.length - 3}</span>` : ''}
    </button>`;
  }
  return html;
}

function calendarSummaryHTML(y, m) {
  const sum = summarize(shiftsInMonth(y, m));
  return `
    <div class="stat estimate"><div class="label">見込み給料</div><div class="value">${yen(sum.total)}</div></div>
    <div class="stat-details">
      <div class="stat"><div class="label">出勤</div><div class="value">${sum.days.size}日</div></div>
      <div class="stat"><div class="label">勤務時間</div><div class="value">${hrsShort(sum.work)}</div></div>
    </div>`;
}

function renderCalendar() {
  $('#calendarGrid').innerHTML = calendarGridHTML(view.y, view.m);
  $('#calSummary').innerHTML = calendarSummaryHTML(view.y, view.m);
}

const actualPayMonth = (y, m) => `${y}-${pad(m + 1)}`;
const payHintHTML = '<p class="hint center">※ 見込み給料は、税金・社会保険料を引く前の概算です。深夜（22時〜翌5時）は勤務先ごとの割増率で計算しています。</p>';

function actualPayCardHTML(y, m, interactive) {
  return `<section class="card">
    <h2${interactive ? ' id="actualPayHeading"' : ''}>給料実績</h2>
    <div class="field actual-pay-field">
      <span aria-hidden="true">¥</span>
      ${interactive
        ? '<input id="actualPay" type="text" inputmode="numeric" aria-labelledby="actualPayHeading">'
        : `<input type="text" value="${esc(actualPayText(actualPayMonth(y, m)))}" readonly tabindex="-1">`}
    </div>
  </section>`;
}

function renderPay() {
  const payTrack = $('#payMonth');
  if (!payTrack.firstElementChild) {
    payTrack.innerHTML = `<div id="payEstimate"></div>${actualPayCardHTML(view.y, view.m, true)}${payHintHTML}`;

    const input = $('#actualPay');
    input.addEventListener('input', () => saveActualPay(input.dataset.month, input.value));
    input.addEventListener('blur', () => { input.value = actualPayText(input.dataset.month); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        input.blur();
      }
    });
  }

  // 同じ月の再描画では入力欄をそのまま使い、編集中の文字やカーソルを保つ。
  const month = actualPayMonth(view.y, view.m);
  const input = $('#actualPay');
  if (input.dataset.month !== month) {
    if (document.activeElement === input) input.blur();
    input.dataset.month = month;
  }
  if (document.activeElement !== input) input.value = actualPayText(month);
  $('#payEstimate').innerHTML = payEstimateHTML(view.y, view.m);
}

function payEstimateHTML(y, m) {
  const sum = summarize(shiftsInMonth(y, m));
  const wpCards = [...sum.byWp.entries()].map(([id, w]) => {
    const wp = getWp(id);
    return `<section class="card">
      <div class="wp-pay-head"><span class="dot" style="${shiftColors(colorOf(wp))}"></span>
        <h2>${esc(wp?.name ?? '削除された勤務先')}</h2><span class="muted small">時給 ${yen(wp?.wage || 0)}</span></div>
      <dl class="kv">
        <dt>出勤</dt><dd>${w.days.size}日（${w.count}回）</dd>
        <dt>勤務時間</dt><dd>${hrs(w.work)}</dd>
        ${w.night ? `<dt>うち深夜（22〜5時）</dt><dd>${hrs(w.night)}</dd>` : ''}
        <dt>給与</dt><dd>${yen(w.pay)}</dd>
        ${w.transport ? `<dt>交通費</dt><dd>${yen(w.transport)}</dd>` : ''}
        <dt class="total">合計</dt><dd class="total">${yen(w.total)}</dd>
      </dl></section>`;
  }).join('');

  return `
    <section class="card pay-hero">
      <div class="label">${m + 1}月に働いた分の見込み給料</div>
      <div class="big">${yen(sum.total)}</div>
      <div class="meta"><span>出勤 ${sum.days.size}日</span><span>勤務 ${hrs(sum.work)}</span>${sum.night ? `<span>深夜 ${hrs(sum.night)}</span>` : ''}</div>
    </section>
    ${wpCards || '<p class="empty">この月のシフトはまだありません</p>'}`;
}

/* ---------- 設定 ---------- */
let calendars = null, calendarsLoading = false;

function renderSettings() {
  const st = state.settings;
  const connected = canSync();
  const isFile = location.protocol === 'file:';
  const relayDetails = $('.relay-details');
  const relayDraft = $('#relayUrl')?.value ?? st.relayUrl;

  if (connected && !calendars && !calendarsLoading) {
    loadCalendars()
      .catch(e => {
        toast(e.message);
        // 取得に失敗しても再取得を繰り返さないよう、今の同期先だけの一覧にしておく
        if (canSync()) calendars = [{ id: state.settings.calendarId, name: state.settings.calendarName }];
      })
      .finally(() => { if (view.tab === 'settings') renderSettings(); });
  }
  const calOpts = calendars
    ? calendars.map(c => `<option value="${esc(c.id)}" ${c.id === st.calendarId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')
    : `<option>${esc(st.calendarName)}</option>`;

  const installCard = isStandalone() ? '' : `
  <section class="card">
    <h2>ホーム画面に追加</h2>
    ${installPrompt
      ? '<button class="btn primary wide" data-act="install">アプリとしてインストール</button>'
      : isIOS()
        ? '<p class="hint">Safari 下部の <b>共有ボタン</b>（□に↑）→ <b>「ホーム画面に追加」</b> を選ぶと、アプリのように全画面で使えます。</p>'
        : '<p class="hint">ブラウザのメニュー（︙）→ <b>「ホーム画面に追加」</b> または <b>「アプリをインストール」</b> を選ぶと、アプリのように使えます。</p>'}
    <p class="hint warn">データはブラウザごとに別々に保存されます（iPhone では Safari とホーム画面のアプリも別扱い）。先にホーム画面に追加してから使い始めてください。</p>
  </section>`;

  $('#view-settings').innerHTML = `${installCard}
  <section class="card">
    <h2 id="themeLabel">テーマ</h2>
    <div class="theme-options" role="radiogroup" aria-labelledby="themeLabel">
      ${themes.map(({ id, name }) => `<label class="theme-option">
        <input type="radio" name="theme" value="${id}" ${id === document.documentElement.dataset.theme ? 'checked' : ''}>
        <span class="theme-choice">
          <span class="theme-sample" data-theme="${id}" aria-hidden="true"></span>
          <span>${name}</span>
          <span class="theme-check" aria-hidden="true">✓</span>
        </span>
      </label>`).join('')}
    </div>
  </section>
  <section class="card">
    <div class="card-head"><h2>勤務先</h2><button class="btn small" data-act="addWp">＋ 追加</button></div>
    <ul class="wp-list">${state.workplaces.map(wp => `
      <li><button data-act="editWp" data-id="${wp.id}">
        <span class="dot" style="${shiftColors(colorOf(wp))}"></span>
        <span class="wp-name">${esc(wp.name)}</span>
        <span class="muted small">時給 ${yen(wp.wage)}</span><span class="chev">›</span>
      </button></li>`).join('') || '<li class="empty">まだ登録されていません</li>'}
    </ul>
  </section>

  <section class="card">
    <h2>Googleカレンダー連携</h2>
    ${isFile ? '<p class="hint warn">ファイルを直接開いた状態（file://）では Google 連携が使えません。README の手順でローカルサーバーから開いてください。</p>' : ''}
    <div class="stack">
      <label class="field">OAuth クライアント ID
        <input id="clientId" value="${esc(st.clientId)}" placeholder="xxxxxxxx.apps.googleusercontent.com" autocomplete="off" spellcheck="false">
      </label>
    </div>
    <p class="hint">取得方法は README.md を参照。Google Cloud の「承認済みのリダイレクト URI」に次の URL を登録します。</p>
    <div class="copy-row"><code>${esc(redirectUri())}</code>
      <button class="btn small" data-act="copy" data-text="${esc(redirectUri())}">コピー</button></div>

    <div class="g-status">
      ${connected ? '<span class="ok">● 接続中</span>' : '<span class="muted">○ 未接続</span>'}
      ${connected ? '<button class="link danger small" data-act="gDisconnect">接続を解除</button>' : ''}
    </div>
    ${connected ? `
      <label class="field">同期先のカレンダー
        <select id="calSelect" ${calendars ? '' : 'disabled'}>${calOpts}</select>
      </label>
      <p class="hint">Googleカレンダーで「シフト」用のカレンダーを作っておくと、予定と分けて表示/非表示できます。</p>`
    : `<button class="btn primary wide" data-act="gConnect" ${isFile ? 'disabled' : ''}>Googleアカウントで接続</button>`}

    <label class="switch"><input type="checkbox" id="autoSync" ${st.autoSync ? 'checked' : ''}>シフトを保存したら自動で同期する</label>
    ${relay ? `<div class="g-status relay-status">
      <span class="ok">● ずっと自動で同期: オン</span>
      <button class="link danger small" data-act="relayOff">オフにする</button>
    </div>` : `<details class="relay-details" ${(relayDetails?.open ?? !!st.relayUrl) ? 'open' : ''}>
      <summary>ずっと自動で同期する</summary>
      <p class="hint">今は、接続してから約1時間たつと自動の同期が止まります。中継の URL を登録すると、止まらずに自動で同期できます。</p>
      <label class="field">中継の URL
        <input id="relayUrl" type="url" value="${esc(relayDraft)}" autocomplete="off" spellcheck="false" ${pairing ? 'disabled' : ''}>
      </label>
      <button class="btn small" data-act="relayOn" ${isFile || syncing || pairing ? 'disabled' : ''}>${pairing ? '接続中…' : 'オンにする'}</button>
    </details>`}
    <div class="btn-row">
      <button class="btn" data-act="syncMonth" ${(connected || st.clientId) && !isFile && !syncing && !pairing ? '' : 'disabled'}>${view.y}年${view.m + 1}月を同期</button>
      <button class="btn ghost" data-act="syncAll" ${(connected || st.clientId) && !isFile && !syncing && !pairing ? '' : 'disabled'}>全シフトを同期</button>
    </div>
    <p class="hint">${syncing ? '同期中…' : st.lastSync ? `最終同期: ${new Date(st.lastSync).toLocaleString('ja-JP')}` : 'まだ同期していません'}
      ・アプリで作ったシフトを Googleカレンダーに同期します。</p>
    <label class="switch"><input type="checkbox" id="importEvents" ${st.importEvents ? 'checked' : ''}>Googleカレンダーの予定を取り込む</label>
    <p class="hint">タイトルに勤務先の名前が入った予定を、シフトとして自動で追加します。Googleカレンダーの予定は変わりません。</p>
    ${st.importEvents ? `<div id="importStatus">${importStatusHtml()}</div>` : ''}
  </section>

  <section class="card">
    <h2>書き出し・バックアップ</h2>
    <div class="btn-col">
      <button class="btn ghost" data-act="icsMonth">${view.m + 1}月のシフトを .ics で書き出す</button>
      <button class="btn ghost" data-act="icsAll">全シフトを .ics で書き出す</button>
      <button class="btn ghost" data-act="backup">バックアップ（JSON）を保存</button>
      <label class="btn ghost">バックアップから復元<input type="file" accept="application/json,.json" id="restoreFile" hidden></label>
    </div>
    <p class="hint">.ics は Googleカレンダーの「設定 → インポート」から取り込めます。連携設定なしで使える手軽な方法です。</p>
  </section>

  <p class="hint center"><button class="link danger small" data-act="reset">すべてのデータを消去</button></p>`;
}

function renderSyncBanner() {
  const el = $('#syncBanner');
  const n = pendingCount();
  const show = state.settings.everConnected && n > 0 && view.tab !== 'settings';
  el.hidden = !show;
  if (show) {
    el.innerHTML = `<span>Googleカレンダーに未反映の変更が <b>${n}</b> 件</span>
      <button class="btn small primary" ${syncing ? 'disabled' : ''}>${syncing ? '同期中…' : '同期する'}</button>`;
  }
}

/* =========================================================
   ボトムシート（日別一覧・シフト編集・勤務先編集）
   ========================================================= */
let sheetHandler = null;
function openSheet(html, handler) {
  $('#sheet').innerHTML = html;
  $('#sheet').scrollTop = 0;
  sheetHandler = handler;
  $('#sheetWrap').hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeSheet() {
  $('#sheetWrap').hidden = true;
  $('#sheet').innerHTML = '';
  sheetHandler = null;
  document.body.style.overflow = '';
}

function shiftRow(s) {
  const wp = getWp(s.workplaceId);
  const c = calc(s);
  const [, b] = span(s);
  const sync = s.source ? '<span class="badge ok">取り込み</span>' : state.settings.everConnected
    ? (s.dirty ? '<span class="badge">未同期</span>' : '<span class="badge ok">同期済</span>') : '';
  return `<li><button class="shift-row" data-act="edit" data-id="${s.id}">
    <span class="bar" style="${shiftColors(colorOf(wp))}"></span>
    <span class="main">
      <span class="line1"><span class="time">${fmtT(s.start)} – ${b >= 1440 ? '翌' : ''}${fmtT(s.end)}</span>${sync}</span>
      <span class="meta">${esc(wp?.name || '—')} · ${hrs(c.work)}${s.break ? `（休憩${s.break}分）` : ''}${s.memo ? ' · ' + esc(s.memo) : ''}</span>
    </span>
    <span class="pay">${yen(c.total)}</span>
  </button></li>`;
}

function openDay(date) {
  const d = parseYmd(date);
  const list = shiftsOn(date);
  const addHtml = state.workplaces.length
    ? state.workplaces.map(wp => {
        const colors = shiftColors(colorOf(wp));
        return `<div class="tpl-group">
          <div class="wp-label"><span class="dot" style="${colors}"></span>${esc(wp.name)}</div>
          <div class="tpl-btns">
            ${wp.templates.map(t => `<button class="tpl tpl-colored" style="${colors}" data-act="tpl" data-wp="${wp.id}" data-tpl="${t.id}">${esc(t.label)}<small>${fmtT(t.start)}–${fmtT(t.end)}</small></button>`).join('')}
            <button class="tpl ghost" data-act="custom" data-wp="${wp.id}">＋ 時間を指定</button>
          </div></div>`;
      }).join('')
    : `<p class="empty">勤務先がまだ登録されていません</p><button class="btn primary wide" data-act="goSettings">勤務先を登録する</button>`;

  openSheet(`
    <div class="sheet-head"><span></span>
      <h2>${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）</h2>
      <button class="icon-btn" data-act="close" aria-label="閉じる">✕</button></div>
    ${list.length ? `<ul class="shift-list">${list.map(shiftRow).join('')}</ul>` : '<p class="empty">この日のシフトはありません</p>'}
    <h3 class="sub">シフトを追加</h3>
    ${addHtml}`,
  e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'close') closeSheet();
    else if (act === 'edit') {
      const shift = state.shifts.find(s => s.id === el.dataset.id);
      if (shift) openShiftForm(shift);
      else openDay(date);
    }
    else if (act === 'custom') openShiftForm(null, date, el.dataset.wp);
    else if (act === 'tpl') {
      const wp = getWp(el.dataset.wp);
      const t = wp.templates.find(x => x.id === el.dataset.tpl);
      addShift({ date, workplaceId: wp.id, start: t.start, end: t.end, break: t.break, memo: '' });
      openDay(date);
      toast(`${wp.name}「${t.label}」を追加しました`);
    } else if (act === 'goSettings') { closeSheet(); view.tab = 'settings'; render(); }
  });
}

function openShiftForm(shift, date, wpId) {
  const isNew = !shift;
  const backDate = shift ? shift.date : date;
  const wp0 = getWp(wpId) || state.workplaces[0];
  const s = shift ? { ...shift } : { date, workplaceId: wp0?.id, start: '09:00', end: '17:00', break: 60, memo: '' };

  openSheet(`
    <div class="sheet-head"><button class="link" data-act="back">‹ 戻る</button>
      <h2>${isNew ? 'シフトを追加' : 'シフトを編集'}</h2><span></span></div>
    ${s.source ? '<p class="hint">Googleカレンダーから取り込んだシフトです。ここで変えても、Google の予定は変わりません。</p>' : ''}
    <form class="form" id="shiftForm" novalidate>
      <label class="field">勤務先
        <select name="workplaceId" required>${state.workplaces.map(w => `<option value="${w.id}" ${w.id === s.workplaceId ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
      </label>
      <label class="field">日付<input type="date" name="date" value="${s.date}" required></label>
      <div class="row2">
        <label class="field">開始<input type="time" name="start" value="${s.start}" required></label>
        <label class="field">終了<input type="time" name="end" value="${s.end}" required></label>
      </div>
      <label class="field">休憩（分）<input type="number" name="break" value="${s.break}" min="0" step="5" inputmode="numeric"></label>
      <label class="field">メモ<textarea name="memo" rows="2" maxlength="200" placeholder="任意">${esc(s.memo)}</textarea></label>
      <div class="preview" id="shiftPreview"></div>
      <div class="actions">
        ${isNew ? '' : '<button type="button" class="btn danger" data-act="delete">削除</button>'}
        <button type="submit" class="btn primary">保存</button>
      </div>
    </form>`,
  e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'back') openDay(backDate);
    if (act === 'delete' && confirm('このシフトを削除しますか？' +
        (s.source ? ' Googleカレンダーの予定は残ります。' : ''))) {
      deleteShift(shift.id);
      openDay(shift.date);
      toast('削除しました');
    }
  });

  const f = $('#shiftForm');
  const read = () => {
    const fd = new FormData(f);
    return {
      workplaceId: fd.get('workplaceId'), date: fd.get('date'),
      start: fd.get('start'), end: fd.get('end'),
      break: Math.max(0, parseInt(fd.get('break'), 10) || 0),
      memo: String(fd.get('memo') || '').trim(),
    };
  };
  const update = () => {
    const v = read();
    if (!v.start || !v.end) { $('#shiftPreview').textContent = '開始と終了の時刻を入力してください'; return; }
    const c = calc(v);
    const [, b] = span(v);
    $('#shiftPreview').innerHTML = `勤務 <b>${hrs(c.work)}</b>${c.night ? `（うち深夜 ${hrs(c.night)}）` : ''} · 見込み <b>${yen(c.total)}</b>`
      + (b >= 1440 ? '<br><span class="muted small">終了時刻は翌日として扱います</span>' : '');
  };
  f.addEventListener('input', update);
  update();
  f.addEventListener('submit', e => {
    e.preventDefault();
    const v = read();
    if (!v.workplaceId || !v.date || !v.start || !v.end) { toast('未入力の項目があります'); return; }
    if (v.start === v.end) { toast('開始と終了が同じ時刻です'); return; }
    if (isNew) addShift(v);
    else {
      const edited = state.shifts.find(x => x.id === shift.id);
      if (!edited) { openDay(backDate); return; }
      Object.assign(edited, v);
      markDirty(edited);
      save(); render(); maybeAutoSync();
    }
    toast('保存しました');
    openDay(v.date);
  });
}

function openWpForm(id) {
  const orig = id ? getWp(id) : null;
  const w = orig ? JSON.parse(JSON.stringify(orig)) : {
    id: uid(), name: '', colorId: GCOLORS[(state.workplaces.length * 4 + 6) % GCOLORS.length].id,
    wage: 1100, nightPremium: 25, transport: 0,
    templates: [{ id: uid(), label: '日勤', start: '09:00', end: '17:00', break: 60 }],
  };

  const draw = () => {
    openSheet(`
      <div class="sheet-head"><button class="link" data-act="close">キャンセル</button>
        <h2>${orig ? '勤務先を編集' : '勤務先を追加'}</h2><span></span></div>
      <form class="form" id="wpForm" novalidate>
        <label class="field">名前<input name="name" value="${esc(w.name)}" placeholder="例: 駅前カフェ" maxlength="40" required></label>
        <div class="field">色（Googleカレンダーの予定色と同じ）
          <div class="swatches">${GCOLORS.map(c => `<label class="swatch" title="${c.name}">
            <input type="radio" name="colorId" value="${c.id}" ${c.id === w.colorId ? 'checked' : ''} aria-label="${c.name}">
            <span style="${shiftColors(c)}"></span></label>`).join('')}</div>
        </div>
        <div class="row2">
          <label class="field">時給（円）<input type="number" name="wage" min="0" step="1" inputmode="numeric" value="${w.wage}"></label>
          <label class="field">深夜割増（%）<input type="number" name="nightPremium" min="0" step="1" inputmode="numeric" value="${w.nightPremium}"></label>
        </div>
        <label class="field">交通費（1回あたり・円）<input type="number" name="transport" min="0" step="1" inputmode="numeric" value="${w.transport}"></label>
        <div class="field">よく使うシフト（カレンダーからワンタップで登録できます）
          <div class="tpl-edits">${w.templates.map((t, i) => `
            <div class="tpl-edit">
              <input class="t-label" name="t_label" value="${esc(t.label)}" placeholder="名前（例: 早番）" aria-label="名前">
              <button type="button" class="icon-btn" data-act="rmTpl" data-i="${i}" aria-label="この型を削除">✕</button>
              <label class="mini">開始<input type="time" name="t_start" value="${t.start}"></label>
              <label class="mini">終了<input type="time" name="t_end" value="${t.end}"></label>
              <label class="mini">休憩（分）<input type="number" name="t_break" value="${t.break}" min="0" step="5" inputmode="numeric"></label>
            </div>`).join('')}
          </div>
          <div><button type="button" class="btn small" data-act="addTpl">＋ シフトの型を追加</button></div>
        </div>
        <div class="actions">
          ${orig ? '<button type="button" class="btn danger" data-act="delWp">削除</button>' : ''}
          <button class="btn primary" type="submit">保存</button>
        </div>
      </form>`, onClick);
    $('#wpForm').addEventListener('submit', onSubmit);
  };

  const read = () => {
    const fd = new FormData($('#wpForm'));
    w.name = String(fd.get('name') || '').trim();
    w.colorId = fd.get('colorId') || w.colorId;
    w.wage = Math.max(0, +fd.get('wage') || 0);
    w.nightPremium = Math.max(0, +fd.get('nightPremium') || 0);
    w.transport = Math.max(0, +fd.get('transport') || 0);
    const L = fd.getAll('t_label'), S = fd.getAll('t_start'), E = fd.getAll('t_end'), B = fd.getAll('t_break');
    w.templates = L.map((l, i) => ({
      id: w.templates[i]?.id || uid(),
      label: String(l).trim(),
      start: S[i] || '09:00', end: E[i] || '17:00',
      break: Math.max(0, parseInt(B[i], 10) || 0),
    }));
  };

  function onClick(e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'close') closeSheet();
    else if (act === 'addTpl') { read(); w.templates.push({ id: uid(), label: '', start: '10:00', end: '18:00', break: 60 }); draw(); }
    else if (act === 'rmTpl') { read(); w.templates.splice(+el.dataset.i, 1); draw(); }
    else if (act === 'delWp') {
      const n = state.shifts.filter(s => s.workplaceId === orig.id).length;
      const msg = n ? `「${orig.name}」と、そのシフト ${n} 件を削除します。よろしいですか？` : `「${orig.name}」を削除します。よろしいですか？`;
      if (!confirm(msg)) return;
      state.shifts = state.shifts.filter(s => { if (s.workplaceId !== orig.id) return true; queueDelete(s); return false; });
      state.workplaces = state.workplaces.filter(x => x.id !== orig.id);
      save(); closeSheet(); render(); maybeAutoSync();
      toast('削除しました');
    }
  }

  function onSubmit(e) {
    e.preventDefault();
    read();
    if (!w.name) { toast('名前を入力してください'); return; }
    w.templates = w.templates.map((t, i) => ({ ...t, label: t.label || `シフト${i + 1}` }));
    if (orig) {
      const changed = orig.name !== w.name || orig.colorId !== w.colorId;
      Object.assign(orig, w);
      if (changed) state.shifts.forEach(s => { if (s.workplaceId === orig.id) markDirty(s); });
    } else {
      state.workplaces.push(w);
    }
    save(); closeSheet(); render(); maybeAutoSync();
    toast('保存しました');
  }

  draw();
}

/* =========================================================
   Googleカレンダー連携（OAuth 2.0 リダイレクト方式 + Calendar API v3）
   スマホのホーム画面アプリではポップアップが使えないことがあるため、
   Google のログイン画面へ移動して戻ってくる方式にしている
   ========================================================= */
const TOKEN_KEY = 'shift-techo-token';
const AUTH_KEY = 'shift-techo-auth';
const RELAY_KEY = 'shift-techo-relay';
let relay = null;
try {
  const stored = JSON.parse(localStorage.getItem(RELAY_KEY) || 'null');
  if (validRelayUrl(stored?.url) && /^[a-f0-9]{64}$/.test(stored.key)) relay = stored;
} catch { /* 保存された中継の情報を読み取れない */ }
let token = null;
try { token = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); } catch { token = null; }
let syncing = false;
let pairing = null;

const tokenValid = () => !!token?.v && Date.now() < token.exp - 60_000;
const canSync = () => !!relay || tokenValid();
const pendingCount = () => state.shifts.filter(s => !s.source && s.dirty).length + state.pendingDeletes.length;
function clearToken() { token = null; localStorage.removeItem(TOKEN_KEY); }
// Google Cloud に「承認済みのリダイレクト URI」として登録する URL
const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

// Google のログイン画面へ移動する。after は戻ってきたあとにやること（connect / pair / dirty / month / all）
function beginAuth(after) {
  const st = state.settings;
  if (!st.clientId) { toast('先に設定タブでクライアント ID を入力してください'); return; }
  if (location.protocol === 'file:') { toast('file:// では使えません。サーバー経由で開いてください'); return; }
  if (!navigator.onLine) { toast('オフラインのため接続できません'); return; }
  const nonce = newEventId();
  localStorage.setItem(AUTH_KEY, JSON.stringify({
    nonce, after, y: view.y, m: view.m, tab: view.tab,
    ...(after === 'pair' ? { relayUrl: st.relayUrl } : {}),
  }));
  const p = new URLSearchParams({
    client_id: st.clientId,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: SCOPES.join(' '),
    include_granted_scopes: 'true',
    state: nonce,
  });
  if (!st.everConnected) p.set('prompt', 'consent');
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${p}`);
}

// Google から戻ってきたとき（URL の # にトークンが付いている）の処理。戻り値は after
function handleAuthRedirect() {
  if (!/[#&]state=/.test(location.hash)) return null;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);  // トークンを URL から消す
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(AUTH_KEY) || 'null'); } catch { saved = null; }
  localStorage.removeItem(AUTH_KEY);
  if (!saved || p.get('state') !== saved.nonce) { toast('ログイン結果を確認できませんでした。もう一度お試しください'); return null; }
  Object.assign(view, { y: saved.y, m: saved.m, tab: saved.tab });
  if (p.get('error')) {
    toast(p.get('error') === 'access_denied' ? 'ログインがキャンセルされました' : `ログインできませんでした: ${p.get('error')}`);
    return null;
  }
  const granted = (p.get('scope') || '').split(' ');
  if (p.get('scope') && !SCOPES.every(s => granted.includes(s))) {
    toast('カレンダーへのアクセスがすべて許可されませんでした。もう一度接続して、すべてにチェックを入れてください');
    return null;
  }
  if (saved.after === 'pair' && saved.relayUrl !== state.settings.relayUrl) {
    toast('中継の URL が変わりました。設定タブでもう一度オンにしてください');
    return null;
  }
  token = { v: p.get('access_token'), exp: Date.now() + Number(p.get('expires_in') || 3600) * 1000 };
  localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
  state.settings.everConnected = true;
  save();
  return saved.after;
}

// 同期ボタンから呼ぶ。ログインが切れていれば Google へ移動し、戻ってきてから同期する
function requestSync(kind) {
  if (syncing) { toast('同期中です…'); return; }
  if (pairing) return;
  if (!canSync()) { beginAuth(kind); return; }
  const list = kind === 'month' ? shiftsInMonth(view.y, view.m)
    : kind === 'all' ? state.shifts
    : state.shifts.filter(s => s.dirty);
  syncShifts(list, { force: kind !== 'dirty' });
}

function syncError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function fetchSync(url, options) {
  try { return await fetch(url, options); }
  catch { throw syncError(0, '通信できませんでした。接続を確認してください'); }
}

async function gapi(method, path, body, { clearExpired = true } = {}) {
  if (!tokenValid()) throw syncError(401, 'Google へのログインが切れました。もう一度同期してください');
  const credential = token;
  const res = await fetchSync(API + path, {
    method,
    headers: { Authorization: `Bearer ${token.v}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (clearExpired && res.status === 401 && token === credential) clearToken();
    throw syncError(res.status, res.status === 401
      ? '認証の期限が切れました。もう一度同期してください'
      : data?.error?.message || `HTTP ${res.status}`);
  }
  if (!data) throw syncError(0, 'Googleカレンダーの応答を読み取れませんでした');
  return data;
}
const isGone = e => e.status === 404 || e.status === 410;

function validRelayUrl(url) {
  if (typeof url !== 'string' || url !== url.trim()) return false;
  if (/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) return true;
  const local = /^http:\/\/localhost:([0-9]+)\/$/.exec(url);
  return location.hostname === 'localhost' && !!local && Number(local[1]) > 0 && Number(local[1]) <= 65535;
}

function clearRelay() {
  pairing = null;
  relay = null;
  calendars = null;
  localStorage.removeItem(RELAY_KEY);
}

function relayError(result, connection, { clearExpired = true } = {}) {
  if (result.status === 401 && connection.key) {
    if (clearExpired && relay === connection) clearRelay();
    return syncError(401, '中継の接続が切れました。設定タブで「ずっと自動で同期する」をもう一度オンにしてください');
  }
  return syncError(result.status, result.message || '中継でエラーが発生しました');
}

async function relayRequest(connection, request, { clearExpired = true } = {}) {
  const body = JSON.stringify({ ...request, key: connection.key });
  // 文字列の既定の Content-Type を使い、プリフライトを発生させない。
  const res = await fetchSync(connection.url, { method: 'POST', body });
  const result = await res.json().catch(() => null);
  if (res.status === 401 || (result?.ok === false && Number.isInteger(result.status))) {
    const error = res.status === 401 ? { status: 401 } : result;
    throw relayError(error, connection, { clearExpired });
  }
  if (request.action === 'find' && res.status === 400) {
    throw syncError(400, result?.message || '中継が要求を受け付けませんでした');
  }
  if (!res.ok || result?.ok !== true) throw syncError(0, '中継の応答を読み取れませんでした');
  return result.data;
}

function enableRelay() {
  const url = $('#relayUrl')?.value.trim();
  if (!validRelayUrl(url)) {
    toast('ウェブアプリの URL（https://script.google.com/macros/s/…/exec）を入力してください');
    return;
  }
  state.settings.relayUrl = url;
  save();
  if (tokenValid()) pairRelay();
  else beginAuth('pair');
}

async function pairRelay() {
  const url = state.settings.relayUrl;
  if (pairing || relay || syncing || !tokenValid() || !validRelayUrl(url)) return;
  const attempt = { url };
  const pairingState = state;
  pairing = attempt;
  render();
  let connected = false;
  try {
    const { key } = await relayRequest(attempt, { action: 'pair', token: token.v });
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw new Error('中継の合鍵を読み取れませんでした');
    const connection = { url, key };
    if (pairing !== attempt || state !== pairingState) {
      relayRequest(connection, { action: 'unpair' }).catch(() => {});
      return;
    }
    localStorage.setItem(RELAY_KEY, JSON.stringify(connection));
    relay = connection;
    calendars = null;
    state.settings.everConnected = true;
    save();
    connected = true;
    toast('ずっと自動で同期する設定をオンにしました');
  } catch (e) {
    if (pairing === attempt) toast(`中継に接続できませんでした: ${e.message}`);
  } finally {
    if (pairing === attempt) { pairing = null; render(); }
  }
  if (connected && pendingCount()) syncShifts(state.shifts.filter(s => s.dirty));
  else runPendingImport();
}

function disableRelay() {
  const connection = relay;
  if (connection) relayRequest(connection, { action: 'unpair' }).catch(() => {});
  clearRelay();
}

async function loadCalendars() {
  const connection = relay;
  const credential = token;
  calendarsLoading = true;
  try {
    const items = connection
      ? await relayRequest(connection, { action: 'calendars' })
      : (await gapi('GET', '/users/me/calendarList?minAccessRole=writer&maxResults=250')).items || [];
    if (relay !== connection || (!connection && token !== credential)) return;
    calendars = items.map(c => ({
      id: c.primary ? 'primary' : c.id,
      name: c.primary ? `${c.summaryOverride || c.summary}（メイン）` : (c.summaryOverride || c.summary),
    }));
  } finally { calendarsLoading = false; }
}

function localDate(date, min) { const d = parseYmd(date); d.setMinutes(min); return d; }
function localISO(date, min) { const d = localDate(date, min); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`; }
function eventDescription(s) {
  return [s.break ? `休憩 ${s.break}分` : '', s.memo].filter(Boolean).join('\n');
}
function toEvent(s) {
  const wp = getWp(s.workplaceId);
  const [a, b] = span(s);
  const desc = eventDescription(s);
  return {
    summary: wp ? wp.name : 'シフト',
    description: (desc ? desc + '\n\n' : '') + '— シフト手帳から同期',
    start: { dateTime: localISO(s.date, a), timeZone: TZ },
    end: { dateTime: localISO(s.date, b), timeZone: TZ },
    colorId: wp?.colorId,
    status: 'confirmed',
    extendedProperties: { private: { shiftTechoId: s.id } },
  };
}

function newEventId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(20)), byte => (byte & 31).toString(32)).join('');
}

async function sendDirect(op, replaceId) {
  const path = `/calendars/${encodeURIComponent(op.cal)}/events`;
  const eventPath = `${path}/${encodeURIComponent(op.id)}`;
  if (op.op === 'delete') {
    try { await gapi('DELETE', eventPath); }
    catch (e) { if (!isGone(e)) throw e; }
    return { ok: true, id: op.id };
  }
  if (op.isNew) {
    try {
      const created = await gapi('POST', path, { ...op.event, id: op.id });
      return { ok: true, id: created.id };
    } catch (e) { if (e.status !== 409) throw e; }
  }
  try {
    const updated = await gapi('PUT', eventPath, op.event);
    return { ok: true, id: updated.id };
  } catch (e) {
    if (!isGone(e)) throw e;
    const id = replaceId();
    if (!id) return { ok: true, id: op.id };
    op.id = id;
    const created = await gapi('POST', path, { ...op.event, id });
    return { ok: true, id: created.id };
  }
}

function prepareOperation(task, cal) {
  if (task.deletion) {
    const { id, cal, shiftTechoId } = task.deletion;
    return { op: 'delete', id, cal, shiftTechoId };
  }
  const s = task.shift;
  if (s.source || !state.shifts.includes(s)) return null;
  if (!s.gcalId) {
    s.gcalId = newEventId();
    s.gcalNew = true;
  }
  s.gcalCal = cal;
  s.dirty = true;
  task.revision = shiftRevisions.get(s);
  return { op: 'upsert', id: s.gcalId, cal, isNew: !!s.gcalNew, event: toEvent(s) };
}

function applySyncResult(task, op, result) {
  if (task.deletion) {
    state.pendingDeletes = state.pendingDeletes.filter(d => d !== task.deletion);
    return;
  }
  const s = task.shift;
  if (!state.shifts.includes(s) || s.gcalId !== op.id || s.gcalCal !== op.cal) {
    queueDelete({ gcalCal: op.cal, gcalId: result.id });
    return;
  }
  s.gcalId = result.id;
  delete s.gcalNew;
  s.dirty = shiftRevisions.get(s) !== task.revision || state.settings.calendarId !== op.cal;
}

async function syncShifts(list, { force = false } = {}) {
  if (syncing || pairing) return;
  syncing = true;
  const activeState = state;
  const connection = relay;
  const credential = token;
  const cal = state.settings.calendarId;
  const sameConnection = () => state === activeState && relay === connection && (!!connection || token === credential);
  let done = 0;
  let failed = 0;
  let firstError;
  let completed = false;
  render();
  try {
    const selected = list.filter(s => !s.source && (force || s.dirty || !s.gcalId || s.gcalCal !== cal));
    for (const s of selected) {
      if (s.gcalId && s.gcalCal && s.gcalCal !== cal) detachEvent(s);
    }
    save();
    const tasks = [
      ...state.pendingDeletes.map(deletion => ({ deletion })),
      ...selected.map(shift => ({ shift })),
    ];
    const batchSize = connection ? 10 : 1;
    for (let i = 0; i < tasks.length; i += batchSize) {
      if (!sameConnection() || state.settings.calendarId !== cal) break;
      const batch = tasks.slice(i, i + batchSize)
        .map(task => ({ task, op: prepareOperation(task, cal) }))
        .filter(item => item.op);
      if (!batch.length) continue;
      save(); // Google へ送る前に、再試行で使う予定 ID を保存する
      let results;
      if (connection) {
        results = await relayRequest(connection, { action: 'ops', ops: batch.map(item => item.op) });
        if (!Array.isArray(results) || results.length !== batch.length) {
          throw syncError(0, '中継の同期結果を読み取れませんでした');
        }
      } else {
        const [{ task, op }] = batch;
        try {
          results = [await sendDirect(op, () => {
            if (!sameConnection() || state.settings.calendarId !== cal || !state.shifts.includes(task.shift)) return null;
            task.shift.gcalId = newEventId();
            task.shift.gcalNew = true;
            save();
            return task.shift.gcalId;
          })];
        } catch (e) {
          if (e.status === 0 || e.status === 401 || !e.status) throw e;
          results = [{ ok: false, status: e.status, message: e.message }];
        }
      }
      if (state !== activeState) return;
      let authError;
      for (let j = 0; j < batch.length; j++) {
        const result = results[j];
        if (result?.ok === true && (batch[j].task.deletion || (typeof result.id === 'string' && result.id))) {
          applySyncResult(batch[j].task, batch[j].op, result);
          done++;
        } else {
          failed++;
          firstError ??= result?.message || '同期結果を読み取れませんでした';
          if (connection && result?.status === 401) authError = relayError(result, connection);
        }
      }
      save();
      if (authError) throw authError;
    }
    if (!sameConnection()) return;
    if (failed) {
      toast(`同期できなかった変更が ${failed} 件あります: ${firstError}`);
    } else {
      if (state.settings.calendarId === cal) state.settings.lastSync = new Date().toISOString();
      save();
      completed = true;
      if (state.settings.calendarId === cal) {
        toast(done ? `Googleカレンダーに反映しました（${done}件）` : 'すべて同期済みです');
      }
    }
  } catch (e) {
    if (state === activeState) toast(`同期できませんでした: ${e.message}`);
  } finally {
    syncing = false;
    render();
    if (completed) maybeAutoSync();
    runPendingImport();
  }
}

function maybeAutoSync() {
  if (state.settings.autoSync && canSync() && navigator.onLine && pendingCount() > 0 && !syncing && !pairing) {
    syncShifts(state.shifts.filter(s => s.dirty));
  } else {
    renderSyncBanner();
  }
}

function connectGoogle() {
  const input = $('#clientId');
  if (input) setClientId(input.value);
  beginAuth('connect');
}
function disconnectGoogle() {
  disableRelay();
  localStorage.removeItem(AUTH_KEY);
  if (token) {
    fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST', mode: 'no-cors',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: token.v }),
    }).catch(() => {});
  }
  clearToken();
  calendars = null;
  state.settings.everConnected = false; save();
  render();
  toast('接続を解除しました');
}
function setClientId(v) {
  v = v.trim();
  if (v === state.settings.clientId) return;
  state.settings.clientId = v;
  state.settings.everConnected = !!relay;
  clearToken(); calendars = null;
  save();
}

/* ---------- Googleカレンダーから取り込む ---------- */
const IMPORT_UPDATE_MESSAGE = '中継のプログラムの更新が必要です。README の手順で更新してください';
const IMPORT_FIELDS = 'nextPageToken,items(id,summary,start/dateTime,end/dateTime,status,eventType,iCalUID,extendedProperties/private,attendees(self,responseStatus))';
const DAY_MS = 86_400_000;
const normalizeName = name => name.normalize('NFKC').toLowerCase().replace(/\s/g, '');
const eventKey = ({ cal, id }) => JSON.stringify([cal, id]);
const localTime = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
let importing = false;
let lastImportAttempt = -Infinity;
let importUpdateNeeded = null;
let pendingImport = null;

function importStatusHtml() {
  const last = state.settings.lastImport;
  return `<button class="btn small" data-act="importNow" ${importing || syncing || pairing ? 'disabled' : ''}>今すぐ取り込む</button>
    <p class="hint">${last ? `最終取り込み: ${new Date(last).toLocaleString('ja-JP')}` : 'まだ取り込んでいません'}${importing ? ' ・ 取り込み中…' : ''}</p>
    ${relay && importUpdateNeeded === relay ? `<p class="hint warn">${IMPORT_UPDATE_MESSAGE}</p>` : ''}`;
}

function renderImportStatus() {
  const box = $('#importStatus');
  if (box) box.innerHTML = importStatusHtml();
}

function importRange(now) {
  const y = now.getFullYear(), m = now.getMonth();
  return {
    from: new Date(y, m - 1, 1),
    to: new Date(y, m + 7, 1),
    firstInterior: ymd(new Date(y, m - 1, 2)),
    lastDay: ymd(new Date(y, m + 7, 0)),
  };
}

async function readDirectImport(read, { from, to, names, known }) {
  async function* pages(path, params) {
    const query = new URLSearchParams(params);
    let pageToken;
    do {
      if (pageToken) query.set('pageToken', pageToken);
      const page = await read(`${path}?${query}`);
      yield* page.items || [];
      pageToken = page.nextPageToken;
    } while (pageToken);
  }
  const normalized = names.map(normalizeName);
  const knownKeys = new Set(known.map(eventKey));
  const lower = Date.parse(from), upper = Date.parse(to);
  const calendars = [];
  const events = [];
  for await (const c of pages('/users/me/calendarList', {
    minAccessRole: 'writer', maxResults: '250', fields: 'nextPageToken,items(id,primary)',
  })) calendars.push(c.primary ? 'primary' : c.id);

  for (const cal of calendars) {
    for await (const event of pages(`/calendars/${encodeURIComponent(cal)}/events`, {
      timeMin: from, timeMax: to, singleEvents: 'true', fields: IMPORT_FIELDS,
    })) {
      const start = event.start?.dateTime;
      const end = event.end?.dateTime;
      const begins = Date.parse(start);
      const duration = Date.parse(end) - begins;
      if (typeof start !== 'string' || typeof end !== 'string' || !(duration > 0 && duration < DAY_MS) ||
          begins < lower || begins >= upper ||
          event.status === 'cancelled' || (event.eventType ?? 'default') !== 'default' ||
          Object.prototype.hasOwnProperty.call(event.extendedProperties?.private || {}, 'shiftTechoId') ||
          event.iCalUID?.endsWith('@shift-techo') ||
          event.attendees?.some(a => a.self && a.responseStatus === 'declined')) continue;
      const title = event.summary || '';
      const name = normalizeName(title);
      const result = { cal, id: event.id, title, start, end };
      if (knownKeys.has(eventKey(result)) || normalized.some(n => name.includes(n))) events.push(result);
    }
  }
  return { calendars, events };
}

function validateImport(result) {
  if (!Array.isArray(result?.calendars) || !result.calendars.every(c => typeof c === 'string' && c) ||
      !Array.isArray(result.events)) throw new Error('取り込み結果を読み取れませんでした');
  const calendars = new Set(result.calendars);
  if (result.events.some(event => {
    if (!calendars.has(event?.cal) || typeof event.id !== 'string' || !event.id ||
        typeof event.title !== 'string' || typeof event.start !== 'string' || typeof event.end !== 'string') return true;
    const duration = Date.parse(event.end) - Date.parse(event.start);
    return !(duration > 0 && duration < DAY_MS);
  })) {
    throw new Error('取り込み結果を読み取れませんでした');
  }
  return result;
}

async function readRelayImport(read, { from, to, names, known }) {
  // 上限を超える場合は分けて取得し、すべての応答がそろってから使う。
  const batches = Math.max(Math.ceil(names.length / 50), Math.ceil(known.length / 1000));
  const events = new Map();
  let calendars;
  for (let i = 0; i < batches; i++) {
    const batchNames = names.slice(i * 50, (i + 1) * 50);
    const result = validateImport(await read({
      action: 'find', from, to, names: batchNames.length ? batchNames : [names[0]],
      known: known.slice(i * 1000, (i + 1) * 1000),
    }));
    calendars = calendars ? calendars.filter(cal => result.calendars.includes(cal)) : result.calendars;
    for (const event of result.events) events.set(eventKey(event), event);
  }
  return { calendars, events: [...events.values()] };
}

function applyImport({ calendars, events }, range, workplaces, now) {
  const incoming = new Map(events.map(event => [eventKey(event), event]));
  const checked = new Set(calendars);
  const firstDay = ymd(range.from);
  const ignoredEvents = state.ignoredEvents.filter(event => event.date >= firstDay);
  const ignored = new Set(ignoredEvents.map(eventKey));
  const matchedWorkplace = title => {
    const normalized = normalizeName(title);
    return workplaces.find(wp => normalized.includes(wp.name))?.id;
  };
  const sourceOf = ({ cal, id, title, start, end }, workplaceId) => {
    const begins = new Date(start), ends = new Date(end);
    return { cal, id, title, workplaceId, date: ymd(begins), start: localTime(begins), end: localTime(ends) };
  };
  const times = ['date', 'start', 'end'];
  const counts = { added: 0, updated: 0, removed: 0 };
  const shifts = [];

  for (const shift of state.shifts) {
    const old = shift.source;
    if (!old) { shifts.push(shift); continue; }
    const key = eventKey(old);
    const event = incoming.get(key);
    incoming.delete(key);
    const wpId = event && matchedWorkplace(event.title);
    if (!event || (!wpId && event.title !== old.title)) {
      if (checked.has(old.cal) && old.date >= range.firstInterior && old.date < range.lastDay &&
          localDate(shift.date, toMin(shift.start)) > now) counts.removed++;
      else shifts.push(shift);
      continue;
    }
    const source = sourceOf(event, wpId ?? old.workplaceId);
    const next = { ...shift, source };
    if (times.every(field => shift[field] === old[field])) {
      for (const field of times) next[field] = source[field];
    }
    if (shift.workplaceId === old.workplaceId) next.workplaceId = source.workplaceId;
    if ([...times, 'title', 'workplaceId'].some(field => old[field] !== source[field])) counts.updated++;
    shifts.push(next);
  }

  for (const [key, event] of incoming) {
    const wpId = matchedWorkplace(event.title);
    if (ignored.has(key) || !wpId) continue;
    const source = sourceOf(event, wpId);
    const start = Date.parse(event.start), end = Date.parse(event.end);
    const overlaps = shifts.some(shift => {
      if (shift.workplaceId !== wpId) return false;
      const [a, b] = span(shift);
      return overlap(start, end, +localDate(shift.date, a), +localDate(shift.date, b)) > 0;
    });
    if (overlaps) {
      ignoredEvents.push({ cal: source.cal, id: source.id, date: source.date });
      continue;
    }
    const template = getWp(wpId)?.templates?.find(t => t.start === source.start && t.end === source.end);
    const { date, start: startsAt, end: endsAt } = source;
    shifts.push({ id: uid(), workplaceId: wpId, date, start: startsAt, end: endsAt, break: template?.break ?? 0,
      memo: '', dirty: false, gcalId: null, gcalCal: null, source });
    counts.added++;
  }
  save({ ...state, shifts, ignoredEvents, settings: { ...state.settings, lastImport: now.toISOString() } });
  return counts;
}

async function importEvents({ manual = false } = {}) {
  if (!state.settings.importEvents || importing || syncing || pairing) return;
  if (!canSync() || !navigator.onLine) {
    if (manual) toast(canSync() ? 'オフラインのため取り込めません' : 'Googleカレンダーに接続すると予定を取り込めます');
    return;
  }
  const lastSuccess = Date.parse(state.settings.lastImport) || -Infinity;
  if (!manual && Date.now() - Math.max(lastImportAttempt, lastSuccess) < 5 * 60_000) return;
  const workplaces = state.workplaces.map(wp => ({ id: wp.id, name: normalizeName(wp.name), original: wp.name }))
    .filter(wp => wp.name).sort((a, b) => b.name.length - a.name.length);
  if (!workplaces.length) {
    if (manual) toast('新しい予定はありませんでした');
    return;
  }
  const activeState = state;
  const revision = stateRevision;
  const connection = relay;
  const credential = token;
  const current = () => state === activeState && stateRevision === revision && state.settings.importEvents &&
    relay === connection && (connection || (token === credential && tokenValid())) && !syncing && !pairing;
  const range = importRange(new Date());
  const request = {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    names: [...new Set(workplaces.map(wp => wp.original))],
    known: state.shifts.flatMap(s => s.source ? [{ cal: s.source.cal, id: s.source.id }] : []),
  };
  const read = value => {
    if (!current()) throw new Error('取り込み中に設定が変わりました');
    return connection ? relayRequest(connection, value, { clearExpired: false })
      : gapi('GET', value, undefined, { clearExpired: false });
  };
  importing = true;
  lastImportAttempt = Date.now();
  if (view.tab === 'settings') renderImportStatus();
  try {
    const result = connection ? await readRelayImport(read, request) : validateImport(await readDirectImport(read, request));
    if (!current()) return;
    importUpdateNeeded = null;
    const { added, updated, removed } = applyImport(result, range, workplaces, new Date());
    if (added || updated || removed) {
      toast([
        added && `Googleカレンダーから ${added}件取り込みました`,
        updated && `更新 ${updated}件`,
        removed && `取り消し ${removed}件`,
      ].filter(Boolean).join('・'));
    } else if (manual) toast('新しい予定はありませんでした');
  } catch (e) {
    if (!current()) return;
    if (connection && e.status === 400 && e.message === '不明な操作です') {
      importUpdateNeeded = connection;
      if (manual) toast(IMPORT_UPDATE_MESSAGE);
    } else if (manual) toast(`取り込めませんでした: ${e.message}`);
  } finally {
    importing = false;
    if (view.tab === 'settings') renderImportStatus();
    else render();
    if (pendingImport) runPendingImport();
  }
}

function runPendingImport() {
  if (importing || syncing || pairing) return;
  const manual = pendingImport === state;
  pendingImport = null;
  return importEvents({ manual });
}

function setImportEvents(enabled) {
  state.settings.importEvents = enabled;
  if (enabled) pendingImport = state;
  else {
    pendingImport = null;
    const count = state.shifts.filter(s => s.source).length;
    if (count && confirm(`取り込んだシフト ${count} 件をアプリから消しますか？（「キャンセル」で残ります。どちらでも Google の予定は消えません）`)) {
      state.shifts = state.shifts.filter(s => !s.source);
    }
  }
  save();
  render();
  if (enabled) return runPendingImport();
}

/* ---------- .ics 書き出し ---------- */
const icsStamp = d => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const icsText = t => String(t).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

function downloadICS(list, filename) {
  const now = icsStamp(new Date());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Shift Techo//JA', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const s of list) {
    const wp = getWp(s.workplaceId);
    const [a, b] = span(s);
    const desc = eventDescription(s);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${s.id}@shift-techo`,
      `DTSTAMP:${now}`,
      `DTSTART:${icsStamp(localDate(s.date, a))}`,
      `DTEND:${icsStamp(localDate(s.date, b))}`,
      `SUMMARY:${icsText(wp ? wp.name : 'シフト')}`,
      ...(desc ? [`DESCRIPTION:${icsText(desc)}`] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  download(filename, lines.join('\r\n'), 'text/calendar;charset=utf-8');
}
function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- トースト ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

/* =========================================================
   イベント
   ========================================================= */
const swipeArea = $('main');
const visibleMonth = () => view.y * 12 + view.m;
const monthTransform = offset => `translate3d(${offset}px, 0, 0)`;
const monthTouchVelocityWindow = 100;
let renderedTab, monthSlide, monthTouch, ignoreCalendarClickUntil = 0;

function monthParts(month) {
  const y = Math.floor(month / 12);
  return [y, month - y * 12];
}

function startMonthSlide() {
  const track = $(view.tab === 'calendar' ? '#calendarMonth' : '#payMonth');
  track.style.willChange = 'transform';
  // main の幅 = 表示中のページ幅 + 左右 8px ずつの間隔。
  return { track, width: swipeArea.clientWidth, offset: 0, neighbors: new Map() };
}

function placeMonthNeighbor(slide, page, neighbor) {
  const gap = page < 0 ? `- ${-page * 16}px` : `+ ${page * 16}px`;
  neighbor.panel.style.left = `calc(${page * 100}% ${gap})`;
  slide.neighbors.set(page, neighbor);
}

function addMonthNeighbor(slide, page, month) {
  const panel = document.createElement('div');
  panel.className = 'month-neighbor';
  panel.setAttribute('inert', '');
  panel.setAttribute('aria-hidden', 'true');
  slide.track.appendChild(panel);
  const neighbor = { month, panel };
  placeMonthNeighbor(slide, page, neighbor);
  return neighbor;
}

function renderMonthNeighbor({ month, panel }) {
  const [y, m] = monthParts(month);
  panel.innerHTML = view.tab === 'calendar'
    ? `<div class="grid">${calendarGridHTML(y, m)}</div><div class="cal-summary">${calendarSummaryHTML(y, m)}</div>`
    : `<div>${payEstimateHTML(y, m)}</div>${actualPayCardHTML(y, m, false)}${payHintHTML}`;
}

function setMonthOffset(slide, offset) {
  slide.offset = offset;
  slide.track.style.transform = monthTransform(offset);
}

function clearMonthSlide() {
  if (!monthSlide) return;
  const { track, animation, neighbors } = monthSlide;
  monthSlide = null;
  animation?.cancel();
  for (const { panel } of neighbors.values()) panel.remove();
  track.style.transform = '';
  track.style.willChange = '';
}

function settleMonthSlide() {
  const slide = monthSlide;
  if (!slide.offset || !slide.track.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    clearMonthSlide();
    return;
  }
  const animation = slide.track.animate(
    [{ transform: monthTransform(slide.offset) }, { transform: monthTransform(0) }],
    { duration: 250, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'forwards' },
  );
  slide.animation = animation;
  animation.onfinish = () => {
    if (monthSlide?.animation !== animation) return;
    clearMonthSlide();
  };
}

function commitMonth(month) {
  const slide = monthSlide;
  const previous = visibleMonth();
  const step = Math.sign(month - previous);
  const neighbors = slide.neighbors;
  slide.neighbors = new Map();
  // 連続スワイプでは、まだ見えている元の隣月も同じ位置に残す。
  for (const [page, neighbor] of neighbors) {
    if (page === step) neighbor.panel.remove();
    else placeMonthNeighbor(slide, page - step, neighbor);
  }
  addMonthNeighbor(slide, -step, previous);
  [view.y, view.m] = monthParts(month);
  // 本体と隣月を入れ替えた分だけ位置を補正し、見た目を保つ。
  setMonthOffset(slide, slide.offset + step * slide.width);
  render();
  settleMonthSlide();
}

function requestMonth(month) {
  if (view.tab === 'settings' || month === visibleMonth()) return;
  endMonthTouch();
  clearMonthSlide();
  monthSlide = startMonthSlide();
  commitMonth(month);
}

function shiftMonth(delta) {
  requestMonth(visibleMonth() + delta);
}

function pauseMonthSlide() {
  const slide = monthSlide;
  if (!slide?.animation) return false;
  const transform = getComputedStyle(slide.track).transform;
  setMonthOffset(slide, new DOMMatrixReadOnly(transform === 'none' ? undefined : transform).m41);
  slide.animation.cancel();
  slide.animation = null;
  return true;
}

function startMonthTouch(e) {
  if (view.tab === 'settings' || monthTouch || e.touches.length !== 1) return;
  ignoreCalendarClickUntil = 0;
  const input = $('#actualPay');
  if (view.tab === 'pay' && e.target === input && document.activeElement === input) return;
  const { clientX: x, clientY: y } = e.touches[0];
  monthTouch = { target: e.target, x, y, samples: [{ x, time: e.timeStamp }], paused: pauseMonthSlide() };
  // 再描画でマスが置き換わっても、指を置いた要素はタッチイベントを受け取る。
  e.target.addEventListener('touchmove', moveMonthTouch, { passive: false });
  e.target.addEventListener('touchend', releaseMonthTouch, { passive: false });
  e.target.addEventListener('touchcancel', cancelMonthTouch);
}

function endMonthTouch() {
  if (!monthTouch) return;
  const { target } = monthTouch;
  target.removeEventListener('touchmove', moveMonthTouch);
  target.removeEventListener('touchend', releaseMonthTouch);
  target.removeEventListener('touchcancel', cancelMonthTouch);
  if (monthTouch.axis === 'x') ignoreCalendarClickUntil = Date.now() + 400;
  monthTouch = null;
}

function updateMonthTouch(e, point) {
  const touch = monthTouch;
  if (touch.axis === 'y') return;
  const { samples } = touch;
  const time = e.timeStamp;
  samples.push({ x: point.clientX, time });
  // 速度を測る区間の始点を補間できるよう、区間の直前も1点残す。
  while (samples.length > 2 && samples[1].time <= time - monthTouchVelocityWindow) samples.shift();
  const dx = point.clientX - touch.x;
  const dy = point.clientY - touch.y;
  if (!touch.axis) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
    touch.axis = Math.abs(dx) > Math.abs(dy) * 1.5 ? 'x' : 'y';
    if (touch.axis === 'x') {
      pauseMonthSlide();
      const slide = monthSlide ??= startMonthSlide();
      touch.startOffset = slide.offset;
    } else if (touch.paused) {
      touch.paused = false;
      settleMonthSlide();
    }
  }
  if (touch.axis !== 'x') return;
  if (e.cancelable) e.preventDefault();
  const slide = monthSlide;
  const min = Math.min(0, touch.startOffset) - slide.width;
  const max = Math.max(0, touch.startOffset) + slide.width;
  const offset = Math.max(min, Math.min(max, touch.startOffset + dx));
  const side = -Math.sign(offset);
  const pages = slide.width ? Math.ceil(Math.abs(offset) / slide.width) : 0;
  for (const [page, { panel }] of slide.neighbors) {
    if (page * side > 0 && Math.abs(page) <= pages) continue;
    panel.remove();
    slide.neighbors.delete(page);
  }
  for (let i = 1; i <= pages; i++) {
    const page = i * side;
    if (!slide.neighbors.has(page)) {
      renderMonthNeighbor(addMonthNeighbor(slide, page, visibleMonth() + page));
    }
  }
  setMonthOffset(slide, offset);
}

function moveMonthTouch(e) {
  if (e.touches.length !== 1) { cancelMonthTouch(); return; }
  updateMonthTouch(e, e.touches[0]);
}

function monthTouchVelocity(samples) {
  const [first, second] = samples;
  const last = samples[samples.length - 1];
  const startTime = Math.max(first.time, last.time - monthTouchVelocityWindow);
  const startX = startTime === first.time ? first.x
    : first.x + (second.x - first.x) * (startTime - first.time) / (second.time - first.time);
  return (last.x - startX) / Math.max(1, last.time - startTime);
}

function releaseMonthTouch(e) {
  if (e.touches.length) { cancelMonthTouch(); return; }
  updateMonthTouch(e, e.changedTouches[0]);
  const touch = monthTouch;
  endMonthTouch();
  if (touch.axis !== 'x') {
    if (touch.paused) settleMonthSlide();
    return;
  }
  const dx = e.changedTouches[0].clientX - touch.x;
  const direction = Math.sign(dx);
  const velocity = monthTouchVelocity(touch.samples) * direction;
  const distance = Math.abs(dx);
  if (velocity > -.2 &&
      (distance >= 60 || (distance >= 16 && velocity >= .45))) {
    commitMonth(visibleMonth() - direction);
  } else {
    settleMonthSlide();
  }
}

function cancelMonthTouch() {
  const horizontal = monthTouch?.axis === 'x';
  const paused = monthTouch?.paused;
  endMonthTouch();
  if (horizontal || paused) settleMonthSlide();
}

// WebKit がジェスチャー開始前から非 passive のリスナーを認識できるようにする。
// 実際の処理は、再描画で外れることがある開始要素のリスナーが担当する。
swipeArea.addEventListener('touchmove', () => {}, { passive: false });
swipeArea.addEventListener('touchstart', startMonthTouch, { passive: true });
document.addEventListener('touchstart', e => {
  if (e.touches.length > 1) cancelMonthTouch();
}, { capture: true, passive: true });

$('#prevMonth').addEventListener('click', () => shiftMonth(-1));
$('#nextMonth').addEventListener('click', () => shiftMonth(1));
$('#todayBtn').addEventListener('click', () => {
  const t = new Date();
  requestMonth(t.getFullYear() * 12 + t.getMonth());
});

$('.tabbar').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  view.tab = b.dataset.tab;
  render();
  window.scrollTo(0, 0);
});

$('#calendarGrid').addEventListener('click', e => {
  if (e.detail && Date.now() < ignoreCalendarClickUntil) return;
  const c = e.target.closest('.cell');
  if (c) openDay(c.dataset.date);
});

$('#syncBanner').addEventListener('click', e => {
  if (e.target.closest('button')) requestSync('dirty');
});

$('#view-settings').addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  switch (el.dataset.act) {
    case 'addWp': openWpForm(); break;
    case 'editWp': openWpForm(el.dataset.id); break;
    case 'gConnect': connectGoogle(); break;
    case 'gDisconnect': disconnectGoogle(); break;
    case 'relayOn': enableRelay(); break;
    case 'relayOff':
      disableRelay(); render(); toast('ずっと自動で同期する設定をオフにしました'); break;
    case 'syncMonth': requestSync('month'); break;
    case 'syncAll': requestSync('all'); break;
    case 'importNow': return importEvents({ manual: true });
    case 'install':
      if (installPrompt) { installPrompt.prompt(); installPrompt.userChoice.finally(() => { installPrompt = null; renderSettings(); }); }
      break;
    case 'copy':
      navigator.clipboard?.writeText(el.dataset.text).then(() => toast('コピーしました'), () => toast('コピーできませんでした'));
      break;
    case 'icsMonth': {
      const l = shiftsInMonth(view.y, view.m);
      if (!l.length) { toast('この月のシフトがありません'); break; }
      downloadICS(l, `shifts-${view.y}-${pad(view.m + 1)}.ics`); break;
    }
    case 'icsAll':
      if (!state.shifts.length) { toast('シフトがありません'); break; }
      downloadICS(state.shifts, 'shifts-all.ics'); break;
    case 'backup':
      download(`shift-techo-backup-${ymd(new Date())}.json`, JSON.stringify(state, null, 2), 'application/json'); break;
    case 'reset':
      if (confirm('このアプリのデータをすべて消去します（Googleカレンダーの予定は残ります）。元に戻せません。よろしいですか？')) {
        disableRelay();
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(AUTH_KEY);
        clearToken();
        $('#view-settings').replaceChildren();
        state = load(); save(); render();
        toast('消去しました');
      }
      break;
  }
});

// 入力途中にテーマをタップしても、クライアント ID の変更確定で設定画面を再描画しない。
$('#view-settings').addEventListener('pointerdown', e => {
  if (e.target.name === 'theme' && document.activeElement?.id === 'clientId') e.preventDefault();
});

$('#view-settings').addEventListener('change', e => {
  const t = e.target;
  if (t.name === 'theme') {
    const theme = applyTheme(t.value);
    try { localStorage.setItem(themeKey, theme); } catch {}
    return;
  }
  if (t.id === 'clientId') {
    setClientId(t.value);
    renderSettings();
  }
  else if (t.id === 'autoSync') { state.settings.autoSync = t.checked; save(); maybeAutoSync(); }
  else if (t.id === 'importEvents') return setImportEvents(t.checked);
  else if (t.id === 'calSelect') {
    const st = state.settings;
    if (t.value === st.calendarId) return;
    if (state.shifts.some(s => !s.source && s.gcalId) &&
        !confirm('同期先を変えると、同期済みの予定は元のカレンダーから削除され、新しいカレンダーに作り直されます。よろしいですか？')) {
      t.value = st.calendarId; return;
    }
    state.shifts.forEach(s => { if (!s.source && s.gcalId) detachEvent(s); });
    st.calendarId = t.value;
    st.calendarName = calendars?.find(c => c.id === t.value)?.name || t.value;
    save(); maybeAutoSync(); renderSettings();
  } else if (t.id === 'restoreFile') {
    const file = t.files[0];
    if (!file) return;
    file.text().then(txt => {
      const s = JSON.parse(txt);
      if (!Array.isArray(s.workplaces) || !Array.isArray(s.shifts)) throw new Error('形式が正しくありません');
      if (!confirm(`勤務先 ${s.workplaces.length} 件・シフト ${s.shifts.length} 件で今のデータを上書きします。よろしいですか？`)) return;
      const d = defaultState();
      state = { ...d, ...s, settings: { ...d.settings, ...(s.settings || {}), clientId: s.settings?.clientId || state.settings.clientId } };
      if (relay) Object.assign(state.settings, { relayUrl: relay.url, everConnected: true });
      $('#view-settings').replaceChildren();
      save(); render(); toast('復元しました');
    }).catch(err => toast(`復元できませんでした: ${err.message}`))
      .finally(() => { t.value = ''; });
  }
});

$('#sheet').addEventListener('click', e => sheetHandler && sheetHandler(e));
$('#sheetWrap .backdrop').addEventListener('click', closeSheet);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#sheetWrap').hidden) { closeSheet(); return; }
  if (!$('#sheetWrap').hidden || view.tab === 'settings') return;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  if (e.key === 'ArrowLeft') shiftMonth(-1);
  if (e.key === 'ArrowRight') shiftMonth(1);
});

/* ---------- ホーム画面アプリ（PWA） ---------- */
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installPrompt = null;   // Android Chrome の「インストール」ダイアログ
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  if (view.tab === 'settings') renderSettings();
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service Worker を登録できませんでした', e));
}
// アプリに戻ってきたとき：日付が変わっていたら「今日」を更新、未同期があれば同期
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { render(); maybeAutoSync(); runPendingImport(); }
});
window.addEventListener('online', () => { maybeAutoSync(); runPendingImport(); });

/* ---------- 起動 ---------- */
const afterAuth = handleAuthRedirect();
render();
if (afterAuth === 'connect') { toast('Googleカレンダーに接続しました'); maybeAutoSync(); }
else if (afterAuth === 'pair') pairRelay();
else if (afterAuth) requestSync(afterAuth);
else maybeAutoSync();
runPendingImport();
