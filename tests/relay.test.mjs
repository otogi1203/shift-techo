import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { calendarError, createRelay } from './mock-relay.mjs';

const pair = relay => relay.post({ action: 'pair', token: 'test-token' }).data.key;
const ops = (relay, key, ...items) => relay.post({ action: 'ops', key, ops: items }).data;
const upsert = (id = 'shift0001') => ({
  op: 'upsert', cal: 'primary', id, isNew: true,
  event: {
    summary: '早番',
    description: '休憩45分',
    start: { dateTime: '2026-12-16T09:00:00', timeZone: 'Asia/Tokyo' },
    end: { dateTime: '2026-12-16T15:00:00', timeZone: 'Asia/Tokyo' },
    extendedProperties: { private: { shiftTechoId: id } },
  },
});

test('別アプリ・別アカウント・無効なトークンを拒否する', () => {
  const relay = createRelay();
  for (const token of ['other-app-token', 'other-owner-token', 'invalid', undefined]) {
    const result = relay.post({ action: 'pair', token });
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
  }
  assert.equal(relay.properties.size, 0);
});

test('合鍵が必要で、解除済みの合鍵は使えない', () => {
  const relay = createRelay();
  for (const action of ['calendars', 'ops', 'unpair']) {
    assert.equal(relay.post({ action }).status, 401);
  }
  const key = pair(relay);
  assert.equal(relay.post({ action: 'calendars', key }).ok, true);
  assert.deepEqual(relay.post({ action: 'unpair', key }), { ok: true, data: null });
  assert.equal(relay.post({ action: 'calendars', key }).status, 401);
});

test('SHA-256 のハッシュだけを保存し、11台目で最も古い合鍵を失効させる', () => {
  const relay = createRelay();
  const keys = Array.from({ length: 11 }, () => pair(relay));
  assert.ok(keys.every(key => /^[a-f0-9]{64}$/.test(key)));
  const hashes = keys.slice(1).map(key => createHash('sha256').update(key).digest('base64'));
  assert.deepEqual([...relay.properties.values()].map(JSON.parse), [hashes]);
  assert.equal(relay.post({ action: 'calendars', key: keys[0] }).status, 401);
  assert.equal(relay.post({ action: 'calendars', key: keys[1] }).ok, true);
});

test('書き込めるカレンダーを返し、不正な JSON と21件のバッチを拒否する', () => {
  const relay = createRelay();
  const key = pair(relay);
  const result = relay.post({ action: 'calendars', key });
  assert.deepEqual(result.data.map(c => [c.primary, c.summaryOverride]), [[true, null], [false, '勤務']]);
  assert.equal(JSON.parse(relay.postText('{')).status, 400);
  assert.equal(relay.post({ action: 'ops', key, ops: Array(21).fill(upsert()) }).status, 400);
});

test('同じ ID を再送しても1件で、許可リスト以外の項目を取り除く', () => {
  const relay = createRelay();
  const key = pair(relay);
  const op = upsert();
  op.event.attendees = [{ displayName: '招待対象' }];
  op.event.start.date = '2026-12-16';
  op.event.extendedProperties.private.other = 'extra';
  op.event.extendedProperties.public = { extra: 'extra' };
  op.event.status = 'tentative';
  assert.deepEqual(ops(relay, key, op), [{ ok: true, id: op.id }]);
  op.event.summary = '遅番';
  assert.deepEqual(ops(relay, key, op), [{ ok: true, id: op.id }]);
  const expected = upsert().event;
  assert.deepEqual(relay.events(), [{ cal: 'mock-owner', id: op.id, ...expected, summary: '遅番', status: 'confirmed' }]);
});

test('無関係な予定を守り、個別の失敗後も入力順で処理する', () => {
  const relay = createRelay();
  const key = pair(relay);
  const unrelated = { id: 'unrelated', summary: '別の予定', status: 'confirmed' };
  relay.seedEvent('primary', unrelated);
  const remove = { op: 'delete', cal: 'primary', id: unrelated.id };
  const invalid = upsert('invalid00');
  delete invalid.event.extendedProperties;
  const results = ops(relay, key, upsert(unrelated.id), remove, invalid, upsert());
  assert.deepEqual(results.map(r => r.ok ? r.id : r.status), [403, 403, 400, 'shift0001']);
  assert.deepEqual(relay.calendar.Events.get('primary', unrelated.id), unrelated);
  const cancellation = { op: 'delete', cal: 'primary', id: 'cancelled' };
  relay.seedEvent('primary', { id: cancellation.id, status: 'cancelled' });
  assert.deepEqual(ops(relay, key, cancellation, { ...cancellation, id: 'missing' }),
    [{ ok: true, id: 'cancelled' }, { ok: true, id: 'missing' }]);
});

test('ID の衝突や更新時の 404/410 から復旧し、API のエラーコードを返す', () => {
  for (const code of [409, 404, 410]) {
    const relay = createRelay();
    const key = pair(relay);
    const op = upsert();
    const calendar = relay.calendar.Events;
    const insert = calendar.insert;
    const write = calendar.update;
    if (code === 409) {
      calendar.insert = (event, cal) => {
        if (event.id) throw calendarError(code, 'ID が使用できません');
        return insert(event, cal);
      };
    } else {
      ops(relay, key, op);
      calendar.update = (event, cal, id) => {
        if (id === op.id) {
          calendar.remove(cal, id);
          throw calendarError(code, '更新前に削除されました');
        }
        return write(event, cal, id);
      };
    }
    const [result] = ops(relay, key, op);
    assert.equal(result.ok, true);
    assert.notEqual(result.id, op.id);
    assert.deepEqual(ops(relay, key, op), [result]);
    assert.equal(relay.events().length, 1);
    calendar.get = () => { throw calendarError(429, '回数上限'); };
    assert.deepEqual(ops(relay, key, op), [{ ok: false, status: 429, message: '回数上限' }]);
    calendar.get = () => { throw new Error('不明なエラー'); };
    assert.equal(ops(relay, key, op)[0].status, 500);
  }
});

test('Code.gs に数値の区切り文字や論理代入演算子がない', () => {
  const source = readFileSync(new URL('../relay/Code.gs', import.meta.url), 'utf8');
  const numericSeparator = /\b(?:\d+_\d|0x[\da-f]+_[\da-f]|0b[01]+_[01]|0o[0-7]+_[0-7])|\d\.?e[+-]?\d+_\d/i;
  assert.equal(source.match(numericSeparator)?.[0], undefined, '数値の区切り文字が見つかりました');
  assert.equal(source.match(/\?\?=|\|\|=|&&=/)?.[0], undefined, '論理代入演算子が見つかりました');
});
