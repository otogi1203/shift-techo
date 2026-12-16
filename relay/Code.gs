/**
 * シフト手帳の中継プログラム（Google Apps Script）
 *
 * 自分の Google アカウントの中で動き、アプリから届いたシフトをカレンダーに書き込む。
 * ブラウザだけのログインは約1時間で切れるが、この中継は切れないので、ずっと自動で同期できる。
 *
 * 安全のためのしくみ
 * - URL を知っているだけでは使えない。端末ごとの「合鍵」が必要
 * - 合鍵は、この中継の持ち主と同じ Google アカウントでログインした端末にだけ渡す
 * - できるのは、カレンダー名の一覧取得と、シフト手帳が作った予定の作成・変更・削除だけ
 */

// アプリで使っている OAuth クライアント ID（別のアプリ向けのログインで合鍵を取られないように照合する）
const CLIENT_ID = 'ここにクライアントIDを貼る';

const MAX_OPS = 20;
const MAX_DEVICES = 10;

function doGet() {
  return ContentService.createTextOutput('シフト手帳の中継は動いています');
}

function doPost(e) {
  let result;
  try {
    result = { ok: true, data: handle(readRequest(e)) };
  } catch (err) {
    result = errorResult(err);
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function readRequest(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); }
  catch (_) { throw fail(400, 'JSON を読み取れません'); }
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw fail(400, '操作の形式が正しくありません');
  return req;
}

function handle(req) {
  if (req.action === 'pair') return { key: pair(req.token) };
  requireKey(req.key);
  switch (req.action) {
    case 'unpair': removeKey(req.key); return null;
    case 'calendars': return listCalendars();
    case 'ops':
      if (!Array.isArray(req.ops) || req.ops.length > MAX_OPS) throw fail(400, '件数が正しくありません');
      return req.ops.map(runOp);
    default: throw fail(400, '不明な操作です');
  }
}

/* ---------- 合鍵 ---------- */
function pair(token) {
  if (!token || typeof token !== 'string') throw fail(403, 'ログイン情報がありません');
  const info = fetchJson('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(token));
  if (!info || info.aud !== CLIENT_ID) throw fail(403, 'このアプリのログインではありません');
  // メインのカレンダーの ID はメールアドレスなので、これで持ち主本人かどうかを確かめる
  const theirs = fetchJson('https://www.googleapis.com/calendar/v3/calendars/primary', token);
  if (!theirs || !theirs.id || theirs.id !== Calendar.Calendars.get('primary').id) {
    throw fail(403, '中継を作ったアカウントと違うアカウントです');
  }

  const key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  editKeys(function (keys) { return keys.concat(hash(key)).slice(-MAX_DEVICES); });
  return key;
}

// 合鍵そのものは保存せず、ハッシュだけを保存する
function hash(s) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s));
}
function readKeys() {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty('keys') || '[]');
}
function editKeys(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    PropertiesService.getScriptProperties().setProperty('keys', JSON.stringify(fn(readKeys())));
  } finally { lock.releaseLock(); }
}
function requireKey(key, keys) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !(keys || readKeys()).includes(hash(key))) {
    throw fail(401, '合鍵が正しくありません');
  }
}
function removeKey(key) {
  editKeys(function (keys) {
    requireKey(key, keys);
    const h = hash(key);
    return keys.filter(k => k !== h);
  });
}

/* ---------- カレンダー ---------- */
function listCalendars() {
  const calendars = [];
  let pageToken;
  do {
    const page = Calendar.CalendarList.list({ minAccessRole: 'writer', maxResults: 250, pageToken });
    for (const c of page.items || []) {
      calendars.push({ id: c.id, primary: !!c.primary, summary: c.summary, summaryOverride: c.summaryOverride || null });
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return calendars;
}

// 1件の失敗でほかを止めないよう、結果は1件ずつ返す
function runOp(op) {
  try {
    if (!op || typeof op.cal !== 'string' || !op.cal || typeof op.id !== 'string' || !op.id) {
      throw fail(400, 'カレンダーまたは予定の ID が正しくありません');
    }
    if (op.op === 'delete') { removeEvent(op); return { ok: true, id: op.id }; }
    if (op.op === 'upsert') return { ok: true, id: upsertEvent(op) };
    throw fail(400, '不明な操作です');
  } catch (err) {
    return errorResult(err);
  }
}

function removeEvent({ cal, id, shiftTechoId }) {
  const ev = getOwnEvent(cal, id);
  if (!ev || ev.status === 'cancelled') {
    // 作成結果を受け取れずに削除されたシフトは、採番し直した予定を探す。
    if (typeof shiftTechoId !== 'string' || !shiftTechoId) return;
    const replacement = findReplacement(shiftTechoId, cal, id);
    if (!replacement) return;
    id = replacement.id;
  }
  try { Calendar.Events.remove(cal, id); }
  catch (err) { if (!isGone(err)) throw err; }
}

function upsertEvent({ cal, id, event: input }) {
  const event = cleanEvent(input);
  const shiftId = event.extendedProperties.private.shiftTechoId;
  const current = getOwnEvent(cal, id);
  if (current && current.status !== 'cancelled') return updateEvent(event, cal, id);
  // 以前の応答が届かなかった場合、Google が採番した予定も探す。
  const replacement = findReplacement(shiftId, cal, id);
  if (replacement) return updateEvent(event, cal, replacement.id);
  try { return Calendar.Events.insert({ ...event, id }, cal).id; }
  catch (err) {
    if (statusOf(err) !== 409) throw err;
    // 同じ予定の再送が作成と重なった場合は、作成済みの予定を使う。
    const existing = getOwnEvent(cal, id);
    if (existing && existing.status !== 'cancelled' &&
        existing.extendedProperties.private.shiftTechoId === event.extendedProperties.private.shiftTechoId) {
      return updateEvent(event, cal, id);
    }
    return insertReplacement(event, cal, id);
  }
}

function updateEvent(event, cal, id) {
  try { return Calendar.Events.update(event, cal, id).id; }
  catch (err) {
    if (!isGone(err)) throw err;
    return insertReplacement(event, cal, id);
  }
}

function findReplacement(shiftId, cal, oldId) {
  let pageToken;
  do {
    const page = Calendar.Events.list(cal, { privateExtendedProperty: 'shiftTechoId=' + shiftId, pageToken });
    const match = (page.items || []).find(ev => ev.id !== oldId && ev.status !== 'cancelled' &&
      ev.extendedProperties?.private?.shiftTechoId === shiftId);
    if (match) {
      const current = getOwnEvent(cal, match.id);
      if (current && current.status !== 'cancelled' &&
          current.extendedProperties.private.shiftTechoId === shiftId) return current;
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return null;
}

function insertReplacement(event, cal, oldId) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const match = findReplacement(event.extendedProperties.private.shiftTechoId, cal, oldId);
    return match ? Calendar.Events.update(event, cal, match.id).id : Calendar.Events.insert(event, cal).id;
  } finally { lock.releaseLock(); }
}

// 予定を取得する。なければ null。シフト手帳が作った予定でなければ触らせない
function getOwnEvent(cal, id) {
  let ev;
  try { ev = Calendar.Events.get(cal, id); }
  catch (err) {
    if (isGone(err)) return null;
    throw err;
  }
  const p = ev.extendedProperties && ev.extendedProperties.private;
  if (ev.status !== 'cancelled' && !(p && p.shiftTechoId)) throw fail(403, 'シフト手帳の予定ではありません');
  return ev;
}

// 決まった項目だけを通す（招待などは送れない）
function cleanEvent(v) {
  const shiftId = v?.extendedProperties?.private?.shiftTechoId;
  if (typeof shiftId !== 'string' || !shiftId.trim()) throw fail(400, 'シフトの ID がありません');
  const dateTime = value => {
    if (typeof value?.dateTime !== 'string' || !value.dateTime ||
        (value.timeZone !== undefined && typeof value.timeZone !== 'string')) {
      throw fail(400, '予定の日時が正しくありません');
    }
    return { dateTime: value.dateTime, timeZone: value.timeZone };
  };
  return {
    summary: typeof v.summary === 'string' ? v.summary : undefined,
    description: typeof v.description === 'string' ? v.description : undefined,
    start: dateTime(v.start),
    end: dateTime(v.end),
    colorId: typeof v.colorId === 'string' ? v.colorId : undefined,
    status: 'confirmed',
    extendedProperties: { private: { shiftTechoId: shiftId } },
  };
}

/* ---------- 小物 ---------- */
function fetchJson(url, token) {
  try {
    const res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    return res.getResponseCode() === 200 ? JSON.parse(res.getContentText()) : null;
  } catch (_) { return null; }
}
function fail(status, message) {
  return { relayStatus: status, message };
}
function statusOf(err) {
  const code = Number(err?.relayStatus ?? err?.details?.code);
  return Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500;
}
function isGone(err) { return [404, 410].includes(statusOf(err)); }
function errorResult(err) {
  return { ok: false, status: statusOf(err), message: String(err?.message || '中継でエラーが発生しました') };
}
