import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { calendarError, createRelay } from './mock-relay.mjs';

test('Code.gs に数値の区切り文字や論理代入演算子がない', () => {
  const source = readFileSync(new URL('../relay/Code.gs', import.meta.url), 'utf8');
  const numericSeparator = /\b(?:\d+_\d|0x[\da-f]+_[\da-f]|0b[01]+_[01]|0o[0-7]+_[0-7])|\d\.?e[+-]?\d+_\d/i;
  assert.equal(source.match(numericSeparator)?.[0], undefined, '数値の区切り文字が見つかりました');
  assert.equal(source.match(/\?\?=|\|\|=|&&=/)?.[0], undefined, '論理代入演算子が見つかりました');
});

const request = {
  action: 'find', names: ['駅前 Cafe'], known: [],
  from: '2026-11-01T00:00:00Z', to: '2027-07-01T00:00:00Z',
};
const pair = relay => relay.post({ action: 'pair', token: 'test-token' }).data.key;
const event = (id, overrides = {}) => ({
  id, summary: '駅前　ＣＡＦＥ 遅番', eventType: 'default', status: 'confirmed',
  start: { dateTime: '2026-12-20T13:00:00Z' },
  end: { dateTime: '2026-12-20T20:00:00Z' },
  ...overrides,
});

test('find は合鍵を要求し、一致した予定と既知の予定だけを5項目で返す', () => {
  const relay = createRelay();
  assert.equal(relay.post(request).status, 401);
  const key = pair(relay);
  const match = event('match', { description: '個人情報', location: '場所', attendees: [{ displayName: '参加者' }] });
  relay.seedEvent('primary', match);
  relay.seedEvent('shifts', event('known', { summary: 'タイトル変更' }));
  relay.seedEvent('primary', event('private', { summary: '私用' }));
  relay.seedEvent('readonly', event('readonly'));
  const before = relay.events();
  const result = relay.post({ ...request, key, known: [{ cal: 'shifts', id: 'known' }, { cal: 'shifts', id: 'private' }] });
  assert.deepEqual(result, { ok: true, data: {
    calendars: ['primary', 'shifts'],
    events: [
      { cal: 'primary', id: 'match', title: match.summary, start: match.start.dateTime, end: match.end.dateTime },
      { cal: 'shifts', id: 'known', title: 'タイトル変更', start: match.start.dateTime, end: match.end.dateTime },
    ],
  } });
  assert.deepEqual(relay.events(), before);
});

test('find は終日・0分・24時間以上・取消・辞退・同期済・.ics・通常以外を除外する', () => {
  const relay = createRelay();
  const key = pair(relay);
  const rejected = [
    event('all-day', { start: { date: '2026-12-20' }, end: { date: '2026-12-21' } }),
    event('zero', { end: event('x').start }),
    event('24h', { end: { dateTime: '2026-12-21T13:00:00Z' } }),
    event('over-24h', { end: { dateTime: '2026-12-21T13:01:00Z' } }),
    event('cancelled', { status: 'cancelled' }),
    event('declined', { attendees: [{ self: true, responseStatus: 'declined' }] }),
    event('synced', { extendedProperties: { private: { shiftTechoId: '' } } }),
    event('ics', { iCalUID: 'local@shift-techo' }),
    event('type', { eventType: 'focusTime' }),
    event('outside', { start: { dateTime: '2026-10-20T13:00:00Z' }, end: { dateTime: '2026-10-20T20:00:00Z' } }),
    event('straddles-start', { start: { dateTime: '2026-10-31T22:00:00Z' }, end: { dateTime: '2026-11-01T05:00:00Z' } }),
  ];
  for (const entry of rejected) relay.seedEvent('primary', entry);
  relay.seedEvent('primary', event('accepted', { attendees: [{ responseStatus: 'declined' }] }));
  const known = rejected.map(({ id }) => ({ cal: 'primary', id }));
  assert.deepEqual(relay.post({ ...request, key, known }).data.events.map(e => e.id), ['accepted']);
});

test('find はカレンダーと繰り返し予定のページをすべて読み、必要な項目だけを取得する', () => {
  const relay = createRelay({ pageSize: 1 });
  const key = pair(relay);
  relay.seedEvent('primary', event('recurring-1'));
  relay.seedEvent('primary', event('recurring-2'));
  relay.seedEvent('shifts', event('secondary'));
  const queries = [];
  const list = relay.calendar.Events.list;
  relay.calendar.Events.list = (cal, options) => {
    queries.push([cal, options]);
    return list(cal, options);
  };
  const { data } = relay.post({ ...request, key });
  assert.deepEqual(data.calendars, ['primary', 'shifts']);
  assert.deepEqual(data.events.map(e => e.id), ['recurring-1', 'recurring-2', 'secondary']);
  assert.deepEqual(queries.map(([cal, p]) => [cal, p.pageToken]), [
    ['primary', undefined], ['primary', '1'], ['shifts', undefined],
  ]);
  for (const [, params] of queries) {
    assert.equal(params.singleEvents, true);
    assert.equal(params.timeMin, request.from);
    assert.equal(params.timeMax, request.to);
    assert.match(params.fields, /attendees\(self,responseStatus\)/);
    assert.match(params.fields, /nextPageToken/);
    assert.doesNotMatch(params.fields, /description|location|displayName/);
  }
});

test('find は入力上限・空の名前・形式の違う日時や期間を API 呼び出し前に拒否する', () => {
  const relay = createRelay();
  const key = pair(relay);
  relay.calendar.CalendarList.list = () => assert.fail('カレンダーにアクセスしました');
  for (const invalid of [
    { names: undefined }, { names: [] }, { names: Array(51).fill('x') },
    { names: ['　 \n'] }, { names: ['x'.repeat(101)] }, { names: [1] },
    { known: undefined }, { known: Array(1001).fill({ cal: 'primary', id: 'x' }) },
    { known: [{ cal: 'primary' }] }, { known: [null] }, { known: [{ cal: ' ', id: 'x' }] },
    { from: '2026-11-01' }, { from: '2026-11-01T00:00:00' }, { from: '2026-11-31T00:00:00Z' },
    { to: request.from }, { to: '2026-10-01T00:00:00Z' }, { to: '2027-12-07T00:00:00Z' },
  ]) {
    assert.equal(relay.post({ ...request, key, ...invalid }).status, 400, JSON.stringify(invalid));
  }
});

test('find は一部のカレンダーで読めなければ取得済みの予定も返さない', () => {
  const relay = createRelay();
  const key = pair(relay);
  relay.seedEvent('primary', event('match'));
  const list = relay.calendar.Events.list;
  relay.calendar.Events.list = (cal, options) => {
    if (cal === 'shifts') throw calendarError(403, '読み取れません');
    return list(cal, options);
  };
  assert.deepEqual(relay.post({ ...request, key }), { ok: false, status: 403, message: '読み取れません' });
});
