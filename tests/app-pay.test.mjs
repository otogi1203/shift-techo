import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp, relayUrl, shift } from './support/app.mjs';

const stateKey = 'shift-techo-v1';
const month = '2026-12';
const relayKey = 'a'.repeat(64);
const openPay = app => app.run("Object.assign(view, { y: 2026, m: 11, tab: 'pay' }); render()");

function enter(input, value) {
  input.focus();
  input.value = value;
  input.emit('input');
}

test('シフトがない月にも入力欄を表示し、保存した金額を月ごとに表示する', () => {
  const storage = new Map();
  const app = createApp({ storage, shifts: [] });
  openPay(app);
  const input = app.element('#actualPay');
  const payView = app.element('#payMonth');
  const heading = /<h2 id="actualPayHeading">給料実績<\/h2>/;
  assert.match(payView.innerHTML,
    /id="payEstimate"[\s\S]*id="actualPayHeading"[\s\S]*inputmode="numeric" aria-labelledby="actualPayHeading"[\s\S]*深夜（22時〜翌5時）/);
  assert.match(app.element('#payEstimate').innerHTML, /この月のシフトはまだありません/);
  assert.match(payView.innerHTML, heading);
  assert.equal(input.value, '');

  enter(input, '85000');
  assert.deepEqual(app.saved().actualPay, { [month]: 85000 });
  assert.equal(input.value, '85000');
  let enterHandled = false;
  input.emit('keydown', { key: 'Enter', preventDefault() { enterHandled = true; } });
  assert.equal(enterHandled, true);
  assert.equal(input.value, '85,000');

  app.element('#nextMonth').emit('click');
  assert.match(payView.innerHTML, heading);
  assert.equal(input.value, '');
  enter(input, '1000');
  app.element('#prevMonth').emit('click');
  assert.match(payView.innerHTML, heading);
  assert.equal(input.value, '85,000');
  app.element('#nextMonth').emit('click');
  assert.match(payView.innerHTML, heading);
  assert.equal(input.value, '1,000');
  assert.deepEqual(app.saved().actualPay, { [month]: 85000, '2027-01': 1000 });

  const reloaded = createApp({ storage });
  openPay(reloaded);
  assert.equal(reloaded.element('#actualPay').value, '85,000');
});

test('全角数字と通貨表記を読み取り、空欄と0円を区別する', () => {
  const app = createApp();
  openPay(app);
  const input = app.element('#actualPay');
  const raw = '　¥￥ ８５,０，００ 円 ';
  enter(input, raw);
  assert.equal(app.saved().actualPay[month], 85000);
  assert.equal(input.value, raw);
  input.blur();
  assert.equal(input.value, '85,000');

  enter(input, '０');
  input.blur();
  assert.deepEqual(app.saved().actualPay, { [month]: 0 });
  assert.equal(input.value, '0');
  enter(input, '');
  assert.deepEqual(app.saved().actualPay, {});
  input.blur();
  assert.equal(input.value, '');
});

test('不正な入力はそのまま編集中に表示し、離れると最後に保存した金額に戻る', () => {
  const app = createApp();
  openPay(app);
  const input = app.element('#actualPay');
  enter(input, '999999999');
  for (const raw of ['12a', '￥12.0', '１２．０', '-12', '－１２', '1e3', '+12', '１２３４５６７８９０']) {
    enter(input, raw);
    assert.equal(input.value, raw);
    assert.equal(app.saved().actualPay[month], 999999999);
    input.blur();
    assert.equal(input.value, '999,999,999');
  }
});

test('古い保存データとバックアップを読み込め、JSONに保存した金額を復元できる', async () => {
  const old = { workplaces: [], shifts: [] };
  const storage = new Map([[stateKey, JSON.stringify(old)]]);
  const app = createApp({ storage });
  openPay(app);
  const input = app.element('#actualPay');
  assert.equal(input.value, '');
  enter(input, '85000');
  input.blur();

  app.run('download = (_filename, data) => { globalThis.backup = data; }');
  const settings = app.element('#view-settings');
  settings.emit('click', { target: { closest: () => ({ dataset: { act: 'backup' } }) } });
  const backup = app.run('backup');
  assert.deepEqual(JSON.parse(backup).actualPay, { [month]: 85000 });

  for (const [data, expected, display] of [[JSON.stringify(old), {}, ''], [backup, { [month]: 85000 }, '85,000']]) {
    settings.emit('change', { target: { id: 'restoreFile', files: [{ text: async () => data }] } });
    await new Promise(setImmediate);
    assert.deepEqual(app.saved().actualPay, expected);
    assert.equal(input.value, display);
  }
});

test('給料の記録で同期を開始せず、見込みや同期状態を変えず、Google・中継・.icsに含めない', async () => {
  for (const connection of [{ direct: true }, { key: relayKey }]) {
    const requests = [];
    const synced = { ...shift(), dirty: false, gcalCal: 'primary', gcalId: 'event-1' };
    const storage = new Map([[stateKey, JSON.stringify({
      workplaces: [], shifts: [synced], settings: { autoSync: true, everConnected: true, relayUrl },
    })]]);
    const app = createApp({
      ...connection, storage,
      fetch(_url, { body }) {
        requests.push(body);
        return Response.json(connection.direct ? { id: synced.gcalId } : {
          ok: true, data: [{ ok: true, id: synced.gcalId }],
        });
      },
    });
    openPay(app);
    const estimate = app.element('#payEstimate').innerHTML;
    const input = app.element('#actualPay');
    enter(input, '987654321');
    input.blur();
    app.run('render()');
    assert.deepEqual(requests, []);
    assert.deepEqual(app.saved().shifts, [synced]);
    assert.equal(app.run('pendingCount()'), 0);
    assert.equal(app.element('#syncBanner').hidden, true);
    assert.equal(app.element('#payEstimate').innerHTML, estimate);

    await app.run('syncShifts(state.shifts, { force: true })');
    assert.equal(requests.length, 1);
    assert.doesNotMatch(requests[0], /actualPay|987654321/);
    assert.equal(app.run('pendingCount()'), 0);
    app.run('download = (_filename, data) => { globalThis.ics = data; }; downloadICS(state.shifts, "test.ics")');
    assert.match(app.run('ics'), /BEGIN:VEVENT/);
    assert.doesNotMatch(app.run('ics'), /actualPay|987654321/);
  }
});

test('取り込み完了の再描画でも入力中の文字とフォーカス、カーソルを保つ', async () => {
  let respond;
  const storage = new Map([[stateKey, JSON.stringify({
    workplaces: [{ id: 'cafe', name: 'カフェ' }], shifts: [], settings: { importEvents: false },
  })]]);
  const app = createApp({ storage, key: relayKey, fetch: () => new Promise(resolve => { respond = resolve; }) });
  openPay(app);
  const payView = app.element('#payMonth');
  Object.defineProperty(payView, 'innerHTML', { value: payView.innerHTML });
  const importing = app.run('state.settings.importEvents = true; importEvents({ manual: true })');
  const input = app.element('#actualPay');
  enter(input, '85000');
  enter(input, '85,0円00x');
  input.selectionStart = 3;
  input.selectionEnd = 5;
  respond(Response.json({ ok: true, data: { calendars: ['primary'], events: [] } }));
  await importing;

  assert.equal(app.run('document.activeElement === $("#actualPay")'), true);
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['85,0円00x', 3, 5]);
  assert.ok(app.saved().settings.lastImport);
  assert.equal(app.saved().actualPay[month], 85000);
  input.blur();
  assert.equal(input.value, '85,000');
});
