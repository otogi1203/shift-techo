import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendarError, createRelay } from './mock-relay.mjs';
import { createApp, shift } from './support/app.mjs';

const stateKey = 'shift-techo-v1';
const day = '2026-12-20';
const tomorrow = '2026-12-21';
const past = '2026-12-10';
const local = (date, time) => new Date(`${date}T${time}:00`).toISOString();
const event = (id, { title = '駅前カフェ', date = day, start = '09:00', end = '15:00', endDate = date } = {}) => ({
  id, summary: title, eventType: 'default',
  start: { dateTime: local(date, start) }, end: { dateTime: local(endDate, end) },
});
const workplaces = [
  { id: 'cafe', name: 'カフェ', templates: [] },
  { id: 'station', name: '駅前カフェ', templates: [{ start: '09:00', end: '15:00', break: 45 }] },
];
const ids = app => app.saved().shifts.map(s => s.source?.id ?? s.id).sort();
const toggle = (app, checked) => app.element('#view-settings').emit('change', { target: { id: 'importEvents', checked } });
const click = (app, act) => app.element('#view-settings').emit('click', {
  target: { closest: () => ({ dataset: { act } }) },
});
const manual = app => click(app, 'importNow');
const settle = () => new Promise(setImmediate);

function fixture({ shifts = [], settings = {}, ignoredEvents, ...options } = {}) {
  const gas = createRelay();
  const key = gas.post({ action: 'pair', token: 'test-token' }).data.key;
  const requests = [];
  let time = +new Date(2026, 11, 16, 12);
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  const storage = new Map([[stateKey, JSON.stringify({
    shifts, workplaces, ignoredEvents, settings: { autoSync: false, ...settings },
  })]]);
  const app = createApp({
    storage, key, Date: Clock,
    fetch(_url, { body }) {
      const req = JSON.parse(body);
      requests.push(req);
      return Response.json(gas.post(req));
    },
    ...options,
  });
  return { gas, app, requests, storage, advance: ms => { time += ms; } };
}

test('勤務先名を正規化して最長の名前を選び、休憩と日またぎを反映する', async () => {
  const { gas, app, requests } = fixture();
  app.run(`state.workplaces.push({ id: 'night', name: 'Ｃａｆｅ 夜勤', templates: [] },
    { id: 'blank', name: '　 ', templates: [] }); save()`);
  gas.seedEvent('primary', event('morning', { title: '駅前　ｶﾌｪ　早番' }));
  gas.seedEvent('shifts', event('night', { title: 'cAFE 夜 勤', start: '22:00', end: '05:00', endDate: tomorrow }));
  await toggle(app, true);
  const [morning, night] = app.saved().shifts;
  assert.deepEqual(morning.source, {
    cal: 'primary', id: 'morning', title: '駅前　ｶﾌｪ　早番',
    workplaceId: 'station', date: day, start: '09:00', end: '15:00',
  });
  assert.deepEqual([morning.break, morning.dirty, morning.gcalId, morning.gcalCal], [45, false, null, null]);
  assert.deepEqual([night.workplaceId, night.date, night.start, night.end, night.break], ['night', day, '22:00', '05:00', 0]);
  assert.equal(app.run('calc(state.shifts[1]).night'), 420);
  assert.match(app.run('shiftRow(state.shifts[1])'), /翌5:00[\s\S]*取り込み/);
  assert.equal(requests[0].from, local('2026-11-01', '00:00'));
  assert.equal(requests[0].to, local('2027-07-01', '00:00'));
  assert.deepEqual(requests[0].names.sort(), ['カフェ', '駅前カフェ', 'Ｃａｆｅ 夜勤'].sort());
  const revision = app.run('stateRevision');
  await manual(app);
  assert.equal(app.run('stateRevision'), revision + 1);
  assert.deepEqual(ids(app), ['morning', 'night']);
  assert.equal(app.element('#toast').textContent, '新しい予定はありませんでした');
});

test('Google の変更を反映し、アプリで変更した日時一式・勤務先・休憩・メモは保持する', async () => {
  const { gas, app } = fixture();
  gas.seedEvent('primary', event('follow'));
  gas.seedEvent('primary', event('edited', { start: '16:00', end: '18:00' }));
  await toggle(app, true);
  app.run(`Object.assign(state.shifts[1], { workplaceId: 'cafe', start: '16:30', break: 20, memo: 'そのまま' });
    markDirty(state.shifts[1]); save()`);
  gas.seedEvent('primary', event('follow', { date: tomorrow, start: '10:00', end: '14:00' }));
  gas.seedEvent('primary', event('edited', { date: tomorrow, start: '17:00', end: '19:00' }));
  await manual(app);
  const [follow, edited] = app.saved().shifts;
  assert.deepEqual([follow.date, follow.start, follow.end, follow.break], [tomorrow, '10:00', '14:00', 45]);
  assert.deepEqual([edited.date, edited.start, edited.end, edited.workplaceId, edited.break, edited.memo, edited.dirty],
    [day, '16:30', '18:00', 'cafe', 20, 'そのまま', false]);
  assert.deepEqual([edited.source.date, edited.source.start, edited.source.end, edited.source.workplaceId],
    [tomorrow, '17:00', '19:00', 'station']);
  gas.seedEvent('primary', event('follow', { title: 'カフェ', date: tomorrow, start: '10:00', end: '14:00' }));
  await manual(app);
  assert.equal(app.saved().shifts[0].workplaceId, 'cafe');
});

test('手入力の日またぎシフトとの重複を記録し、手入力を消しても重複予定は戻らない', async () => {
  const { gas, app } = fixture({
    shifts: [{ ...shift(), workplaceId: 'station', date: day, start: '22:00', end: '05:00' }],
    ignoredEvents: [{ cal: 'primary', id: 'old', date: '2026-10-31' }],
  });
  gas.seedEvent('primary', event('overlap', { date: tomorrow, start: '02:00', end: '04:00' }));
  gas.seedEvent('primary', event('adjacent', { date: tomorrow, start: '05:00', end: '08:00' }));
  await toggle(app, true);
  assert.deepEqual(ids(app), ['adjacent', 'local1']);
  assert.deepEqual(app.saved().ignoredEvents, [{ cal: 'primary', id: 'overlap', date: tomorrow }]);
  app.run("deleteShift('local1')");
  await manual(app);
  assert.deepEqual(ids(app), ['adjacent']);
});

test('個別削除は Google の元の予定を残し、同じ予定の再取り込みを抑止する', async () => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ workplaceId: 'station', date: day, start: '09:00', end: '15:00', break: '45' })) {
    form.set(name, value);
  }
  const confirmations = [];
  const { gas, app, requests } = fixture({
    confirm: message => { confirmations.push(message); return true; },
    FormData: class { constructor() { return form; } },
  });
  gas.seedEvent('primary', event('deleted'));
  await toggle(app, true);
  app.run('openShiftForm(state.shifts[0])');
  assert.match(app.element('#sheet').innerHTML, /ここで変えても、Google の予定は変わりません/);
  app.element('#sheet').emit('click', { target: { closest: () => ({ dataset: { act: 'delete' } }) } });
  assert.match(confirmations[0], /Googleカレンダーの予定は残ります/);
  assert.deepEqual(app.saved().ignoredEvents, [{ cal: 'primary', id: 'deleted', date: day }]);
  await manual(app);
  assert.deepEqual(ids(app), []);
  assert.deepEqual(gas.calendar.Events.get('primary', 'deleted'), event('deleted'));
  assert.ok(requests.every(req => req.action === 'find'));
});

test('未来の未取得・改題予定だけを消し、過去・範囲の端・未調査カレンダー・名称変更は保持する', async () => {
  const { gas, app } = fixture();
  for (const [id, date, cal] of [
    ['gone', day, 'primary'], ['old', past, 'primary'], ['renamed', '2026-12-19', 'shifts'],
    ['new-title', tomorrow, 'primary'], ['edge', '2027-06-30', 'primary'],
    ['unchecked', '2026-12-22', 'shifts'], ['local-past', '2026-12-23', 'primary'],
  ]) gas.seedEvent(cal, event(id, { date }));
  await toggle(app, true);
  assert.equal(app.saved().shifts.length, 7);
  app.run(`getWp('station').name = 'ベーカリー'; getWp('cafe').name = '喫茶店';
    state.shifts.find(s => s.source.id === 'local-past').date = '${past}'; save()`);
  for (const id of ['gone', 'old', 'edge', 'local-past']) gas.calendar.Events.remove('primary', id);
  gas.calendar.Events.remove('shifts', 'unchecked');
  gas.seedEvent('primary', event('new-title', { date: tomorrow, title: '私用' }));
  await manual(app);
  assert.deepEqual(ids(app), ['edge', 'local-past', 'old', 'renamed']);
  assert.equal(app.saved().shifts.find(s => s.source.id === 'renamed').workplaceId, 'station');
  gas.seedEvent('shifts', event('unchecked', { date: '2026-12-22', title: 'ベーカリー' }));
  await manual(app);
  gas.calendar.CalendarList.list = () => ({ items: [{ id: 'mock-owner', primary: true }] });
  await manual(app);
  assert.ok(ids(app).includes('unchecked'));
});

test('取得の失敗は保存データを変更せず、エラーは手動の場合だけ表示する', async () => {
  const { gas, app, advance } = fixture();
  gas.seedEvent('primary', event('existing'));
  await toggle(app, true);
  const before = app.saved();
  gas.calendar.Events.remove('primary', 'existing');
  gas.calendar.Events.list = () => { throw calendarError(503, '読み取れません'); };
  const toast = app.element('#toast').textContent;
  advance(5 * 60_000);
  await app.run('importEvents()');
  assert.deepEqual(app.saved(), before);
  assert.equal(app.element('#toast').textContent, toast);
  await manual(app);
  assert.deepEqual(app.saved(), before);
  assert.match(app.element('#toast').textContent, /読み取れません/);
});

test('取得中に編集・接続変更・取り込み設定変更・データ復元があれば結果を反映しない', async () => {
  for (const change of [
    'getWp("station").name = "別の名前"; save()',
    'clearRelay()',
    'setImportEvents(false)',
    'state = { ...state }',
  ]) {
    let respond;
    const key = 'a'.repeat(64);
    const { app } = fixture({ key, fetch: () => new Promise(resolve => { respond = resolve; }) });
    const importing = toggle(app, true);
    app.run(change);
    const entry = event('match');
    const before = app.saved();
    respond(Response.json({ ok: true, data: { calendars: ['primary'], events: [{
      cal: 'primary', id: entry.id, title: entry.summary, start: entry.start.dateTime, end: entry.end.dateTime,
    }] } }));
    await importing;
    assert.deepEqual(app.saved(), before, change);
    assert.deepEqual(ids(app), [], change);
  }
});

test('スイッチをオフにすると確認結果に応じて残し、一括削除した予定は再取り込みできる', async () => {
  let remove = false;
  const { gas, app } = fixture({ confirm: message => {
    assert.match(message, /取り込んだシフト 1 件/);
    return remove;
  } });
  gas.seedEvent('primary', event('match'));
  await toggle(app, true);
  toggle(app, false);
  assert.deepEqual(ids(app), ['match']);
  await toggle(app, true);
  remove = true;
  toggle(app, false);
  assert.deepEqual(ids(app), []);
  assert.deepEqual(app.saved().ignoredEvents, []);
  await toggle(app, true);
  assert.deepEqual(ids(app), ['match']);
});

test('取り込んだシフトは自動、全シフト、勤務先変更、同期先変更のどの経路からも送らない', async () => {
  const wpForm = new FormData();
  wpForm.set('name', '駅前コーヒー');
  wpForm.set('colorId', '6');
  const { app, gas, requests } = fixture({
    shifts: [{ ...shift(), workplaceId: 'station' }],
    FormData: class { constructor() { return wpForm; } },
  });
  gas.seedEvent('primary', event('match'));
  await toggle(app, true);
  app.run('state.settings.autoSync = true; maybeAutoSync()');
  await settle();
  click(app, 'syncAll');
  await settle();
  app.run('openWpForm("station")');
  app.element('#wpForm').emit('submit', { preventDefault() {} });
  await settle();
  app.element('#view-settings').emit('change', { target: { id: 'calSelect', value: 'shifts' } });
  await settle();
  const batches = requests.filter(req => req.action === 'ops');
  assert.equal(batches.length, 4);
  const sent = batches.flatMap(req => req.ops);
  assert.equal(sent.length, 5);
  assert.ok(sent.filter(op => op.op === 'upsert').every(op => op.event.extendedProperties.private.shiftTechoId === 'local1'));
  assert.ok(sent.every(op => op.id !== 'match'));
  assert.equal(app.saved().shifts.find(s => s.source).dirty, false);
  assert.deepEqual(gas.calendar.Events.get('primary', 'match'), event('match'));
});

test('古い中継の更新案内を表示しても、既存の同期や合鍵は使える', async () => {
  const { gas, app } = fixture({ fetch(_url, { body }) {
    const req = JSON.parse(body);
    return Response.json(req.action === 'find'
      ? { ok: false, status: 400, message: '不明な操作です' }
      : gas.post(req));
  }, shifts: [shift()] });
  await toggle(app, true);
  app.run('view.tab = "settings"; render()');
  await settle();
  assert.match(app.element('#view-settings').innerHTML, /中継のプログラムの更新が必要です。README の手順で更新してください/);
  click(app, 'syncAll');
  await settle();
  assert.ok(app.savedRelay());
  assert.equal(app.saved().shifts[0].dirty, false);
  assert.equal(gas.events().length, 1);
});

test('直接接続は全ページを読み、既知の予定の改題と除外条件を中継と同じように扱う', async () => {
  let title = '駅前カフェ';
  const checked = [];
  const { app } = fixture({ key: undefined, direct: true, fetch(url, { method }) {
    assert.equal(method, 'GET');
    const { pathname, searchParams: p } = new URL(url);
    checked.push([pathname, p.get('pageToken')]);
    if (pathname.endsWith('/calendarList')) {
      assert.equal(p.get('minAccessRole'), 'writer');
      return Response.json(p.has('pageToken') ? { items: [{ id: 'shifts' }] }
        : { items: [{ id: 'mock-owner', primary: true }], nextPageToken: '2' });
    }
    assert.equal(p.get('singleEvents'), 'true');
    assert.equal(p.get('timeMin'), local('2026-11-01', '00:00'));
    assert.match(p.get('fields'), /attendees\(self,responseStatus\)/);
    if (pathname.endsWith('/shifts/events')) return Response.json({ items: [
      { ...event('declined'), attendees: [{ self: true, responseStatus: 'declined' }] },
      { ...event('own'), extendedProperties: { private: { shiftTechoId: 'local' } } },
      event('private', { title: '私用' }),
    ] });
    return Response.json(p.has('pageToken')
      ? { items: [event('match', { title })] }
      : { nextPageToken: '2', items: [event('unmatched', { title: '運動' })] });
  } });
  await toggle(app, true);
  assert.deepEqual(ids(app), ['match']);
  assert.deepEqual(checked.map(([, page]) => page), [null, '2', null, '2', null]);
  title = '私用';
  await manual(app);
  assert.deepEqual(ids(app), []);
});

test('起動・復帰・オンライン・同期完了で取り込み、自動は5分おきで手動はすぐ実行する', async () => {
  const { app, requests, advance } = fixture({ settings: { importEvents: true } });
  const count = () => requests.filter(req => req.action === 'find').length;
  await settle();
  assert.equal(count(), 1);
  app.run('document.visibilityState = "visible"');
  app.emitDocument('visibilitychange');
  app.emitWindow('online');
  assert.equal(count(), 1);
  await manual(app);
  assert.equal(count(), 2);
  advance(5 * 60_000);
  app.emitDocument('visibilitychange');
  await settle();
  assert.equal(count(), 3);
  advance(5 * 60_000);
  app.emitWindow('online');
  await settle();
  assert.equal(count(), 4);
  advance(5 * 60_000);
  await app.run('syncShifts([])');
  await settle();
  assert.equal(count(), 5);
});

test('未接続とペアリング中には取得せず、接続が必要なことを伝える', async () => {
  const { app, requests } = fixture({ key: undefined });
  await toggle(app, true);
  assert.match(app.element('#toast').textContent, /接続すると/);
  assert.equal(requests.length, 0);
  app.run('pairing = {}');
  await manual(app);
  assert.equal(requests.length, 0);
});

test('古い保存データとバックアップに取り込み設定の初期値を補う', async () => {
  const { app } = fixture({ shifts: [shift()] });
  const defaults = () => JSON.parse(app.run('JSON.stringify([state.ignoredEvents, state.settings.importEvents, state.settings.lastImport])'));
  assert.deepEqual(defaults(), [[], false, null]);
  const backup = { workplaces, shifts: [shift('restored')], settings: { autoSync: false } };
  app.element('#view-settings').emit('change', { target: {
    id: 'restoreFile', files: [{ text: async () => JSON.stringify(backup) }],
  } });
  await settle();
  assert.deepEqual(ids(app), ['restored']);
  assert.deepEqual(defaults(), [[], false, null]);
});

test('後始末で取り込み設定と履歴が消えた保存データから起動し、予定の日時を取り込める', async () => {
  const { app, gas, requests } = fixture({
    shifts: [shift()],
    confirm: message => assert.fail(`予期しない確認: ${message}`),
  });
  assert.equal(Object.hasOwn(app.saved(), 'ignoredEvents'), false);
  assert.equal(Object.hasOwn(app.saved().settings, 'importEvents'), false);
  assert.equal(Object.hasOwn(app.saved().settings, 'lastImport'), false);
  assert.deepEqual(ids(app), ['local1']);
  assert.deepEqual(requests, []);

  gas.seedEvent('primary', event('after-cleanup', {
    title: '駅前カフェ 遅番', date: tomorrow, start: '13:30', end: '18:45',
  }));
  await toggle(app, true);

  assert.deepEqual(ids(app), ['after-cleanup', 'local1']);
  const imported = app.saved().shifts.find(s => s.source?.id === 'after-cleanup');
  assert.deepEqual([imported.date, imported.start, imported.end], [tomorrow, '13:30', '18:45']);
});
