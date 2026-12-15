import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { calendarError, createRelay } from './mock-relay.mjs';

const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const relayUrl = 'http://localhost:8798/';
const shift = (id = 'local1') => ({
  id, date: '2026-12-16', start: '09:00', end: '15:00', break: 45, memo: '', dirty: true,
});

function createApp({ fetch, shifts = [shift()], key, direct = false }) {
  const values = new Map([['shift-techo-v1', JSON.stringify({
    shifts,
    settings: { relayUrl, autoSync: false },
  })]]);
  if (key) values.set('shift-techo-relay', JSON.stringify({ url: relayUrl, key }));
  if (direct) values.set('shift-techo-token', JSON.stringify({ v: 'test-token', exp: Date.now() + 3_600_000 }));
  const elements = new Map();
  function querySelector(selector) {
    if (!elements.has(selector)) {
      const listeners = new Map();
      elements.set(selector, {
        addEventListener: (type, callback) => listeners.set(type, callback),
        emit: (type, event) => listeners.get(type)?.(event),
        classList: { add() {}, remove() {} },
      });
    }
    return elements.get(selector);
  }
  const context = createContext({
    console, fetch, crypto: webcrypto,
    location: new URL('http://localhost:8797/'),
    navigator: { onLine: true },
    confirm: () => true,
    document: { addEventListener() {}, querySelector, querySelectorAll: () => [] },
    window: { addEventListener() {} },
    matchMedia: () => ({ matches: true }),
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
    setTimeout() {}, clearTimeout() {},
  });
  const run = code => runInContext(code, context, { filename: 'app.js' });
  run(source);
  return {
    run,
    element: querySelector,
    saved: () => JSON.parse(values.get('shift-techo-v1')),
    savedRelay: () => JSON.parse(values.get('shift-techo-relay') || 'null'),
  };
}

test('アプリのペアリング直後に同期し、トークンなしでも10件単位で送る', async () => {
  const gas = createRelay();
  const batches = [];
  const app = createApp({
    shifts: Array.from({ length: 11 }, (_, i) => shift(`local${i}`)),
    direct: true,
    fetch(url, options) {
      assert.equal(url, relayUrl);
      assert.deepEqual(Object.keys(options).sort(), ['body', 'method']);
      const request = JSON.parse(options.body);
      if (request.action === 'ops') {
        batches.push(request.ops.length);
        for (const op of request.ops) {
          assert.match(op.id, /^[a-v0-9]+$/);
          assert.ok(app.saved().shifts.some(s => s.gcalId === op.id && s.gcalNew));
        }
      }
      return Response.json(gas.post(request));
    },
  });
  await app.run('pairRelay()');
  await waitForSync(app);
  assert.deepEqual(batches, [10, 1]);
  assert.equal(gas.events().length, 11);
  assert.equal(app.saved().shifts.filter(s => s.dirty).length, 0);
  assert.ok(!JSON.stringify(app.saved()).includes(app.savedRelay().key));

  app.run('clearToken(); view.tab = "settings"; render()');
  await new Promise(setImmediate);
  const html = app.element('#view-settings').innerHTML;
  assert.match(html, /● ずっと自動で同期: オン/);
  assert.doesNotMatch(html, /約1時間|data-act="syncAll" disabled/);
  const { key } = app.savedRelay();
  app.run('disableRelay()');
  assert.equal(app.savedRelay(), null);
  assert.equal(gas.post({ action: 'calendars', key }).status, 401);
});

test('同期中の編集と削除を追いかけて反映する', async () => {
  const gas = createRelay();
  const key = gas.post({ action: 'pair', token: 'test-token' }).data.key;
  const batches = [];
  const app = createApp({
    key,
    shifts: [shift('edited'), shift('deleted')],
    fetch(_url, { body }) {
      const request = JSON.parse(body);
      batches.push(request.ops);
      const result = gas.post(request);
      if (batches.length === 1) {
        app.run(`
          const edited = state.shifts[0];
          edited.memo = '変更後';
          markDirty(edited);
          deleteShift('deleted');
        `);
        assert.ok(app.saved().shifts[0].dirty);
      }
      return Response.json(result);
    },
  });
  await app.run('state.settings.autoSync = true; syncShifts(state.shifts)');
  await waitForSync(app);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[1].map(op => op.op), ['delete', 'upsert']);
  assert.equal(gas.events().length, 1);
  assert.match(gas.events()[0].description, /変更後/);
  assert.equal(app.saved().pendingDeletes.length, 0);
  assert.equal(app.saved().shifts[0].dirty, false);
});

test('採番し直した作成結果を失っても、送信中に削除された予定を消せる', async () => {
  const gas = createRelay();
  const key = gas.post({ action: 'pair', token: 'test-token' }).data.key;
  const insert = gas.calendar.Events.insert;
  gas.calendar.Events.insert = (event, cal) => {
    if (event.id) throw calendarError(409, 'ID が使用できません');
    return insert(event, cal);
  };
  const app = createApp({
    key,
    fetch(_url, { body }) {
      const request = JSON.parse(body);
      const result = gas.post(request);
      if (request.ops[0].op === 'upsert') {
        assert.notEqual(result.data[0].id, request.ops[0].id);
        app.run("deleteShift('local1')");
        throw new TypeError('応答を失った');
      }
      return Response.json(result);
    },
  });
  await app.run('syncShifts(state.shifts)');
  assert.equal(gas.events().length, 1);
  assert.ok(app.savedRelay());
  await app.run('syncShifts(state.shifts)');
  assert.equal(gas.events().length, 0);
  assert.equal(app.saved().pendingDeletes.length, 0);
});

test('直接同期は応答を失った後も同じ ID で再送し、409 の後に PUT する', async () => {
  const calls = [];
  let eventId;
  const app = createApp({
    direct: true,
    fetch(url, { method, body }) {
      calls.push(method);
      if (!eventId) {
        eventId = JSON.parse(body).id;
        assert.equal(app.saved().shifts[0].gcalId, eventId);
        assert.equal(app.saved().shifts[0].gcalNew, true);
        throw new TypeError('応答を失った');
      }
      if (method === 'POST') {
        assert.equal(JSON.parse(body).id, eventId);
        return Response.json({ error: { message: 'Conflict' } }, { status: 409 });
      }
      assert.ok(url.endsWith('/' + eventId));
      return Response.json({ id: eventId });
    },
  });
  await app.run('syncShifts(state.shifts)');
  assert.equal(app.saved().shifts[0].dirty, true);
  await app.run('syncShifts(state.shifts)');
  assert.deepEqual(calls, ['POST', 'POST', 'PUT']);
  assert.equal(app.saved().shifts[0].gcalId, eventId);
  assert.equal(app.saved().shifts[0].dirty, false);
  assert.equal(app.saved().shifts[0].gcalNew, undefined);
});

test('同期先を変えると古い予定を削除待ちに積み、元のカレンダーを指定する', async () => {
  const gas = createRelay();
  const key = gas.post({ action: 'pair', token: 'test-token' }).data.key;
  const batches = [];
  const app = createApp({
    key,
    fetch(_url, { body }) {
      const request = JSON.parse(body);
      if (request.action === 'ops') batches.push(request.ops);
      return Response.json(gas.post(request));
    },
  });
  await app.run('syncShifts(state.shifts)');
  const { gcalId } = app.saved().shifts[0];
  app.element('#view-settings').emit('change', { target: { id: 'calSelect', value: 'shifts' } });
  assert.deepEqual(app.saved().pendingDeletes, [{ cal: 'primary', id: gcalId }]);
  await app.run('syncShifts(state.shifts)');
  assert.deepEqual(batches[1].map(op => [op.cal, op.op]), [['primary', 'delete'], ['shifts', 'upsert']]);
  assert.equal(gas.events().length, 1);
  assert.equal(gas.events()[0].cal, 'shifts');
});

test('中継の個別失敗は残りを止めず、401 では後続のバッチを送らない', async () => {
  const gas = createRelay();
  const key = gas.post({ action: 'pair', token: 'test-token' }).data.key;
  const shifts = Array.from({ length: 21 }, (_, i) => shift(`local${i}`));
  let sent = 0;
  const app = createApp({
    key, shifts,
    fetch(_url, { body }) {
      sent++;
      if (sent === 2) return Response.json({ ok: false, status: 401 });
      const result = gas.post(JSON.parse(body));
      result.data[0] = { ok: false, status: 403, message: 'この予定は変更できません' };
      return Response.json(result);
    },
  });
  await app.run('state.settings.autoSync = true; syncShifts(state.shifts)');
  assert.equal(sent, 2);
  assert.equal(app.savedRelay(), null);
  assert.match(app.element('#toast').textContent, /もう一度オン/);
  assert.equal(app.saved().shifts.filter(s => !s.dirty).length, 9);
});

async function waitForSync(app) {
  for (let i = 0; i < 10 && app.run('syncing'); i++) await new Promise(setImmediate);
  assert.equal(app.run('syncing'), false);
}
