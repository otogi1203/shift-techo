import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp, shift } from './support/app.mjs';

const stateKey = 'shift-techo-v1';
const manual = { ...shift(), workplaceId: 'cafe', dirty: false, gcalId: 'synced', gcalCal: 'primary' };
const kept = ['first', 'second'].map(id => ({
  ...shift(id), workplaceId: 'cafe', memo: '編集済み', dirty: false, gcalId: null, gcalCal: null,
}));
const imported = kept.map(s => ({ ...s, source: { cal: 'primary', id: s.id, date: s.date } }));
const pendingDelete = { cal: 'primary', id: 'pending' };
const prompt = '取り込み機能はなくなりました。Googleカレンダーから取り込んだシフト 2 件をアプリから消しますか？（「キャンセル」で普通のシフトとして残ります。残したシフトは「全シフトを同期」で Google にも送られます。どちらでも Google の元の予定は消えません）';

function data({ autoSync = true, pendingDeletes = [], shifts = [manual], legacy = false } = {}) {
  const clean = {
    workplaces: [{ id: 'cafe', name: 'カフェ', colorId: '6', templates: [] }],
    shifts,
    pendingDeletes,
    settings: {
      clientId: 'test-client', relayUrl: '', calendarId: 'primary',
      calendarName: '仕事', autoSync, everConnected: true, lastSync: '2026-12-15T00:00:00.000Z',
    },
  };
  if (!legacy) return clean;
  return {
    ...clean,
    ignoredEvents: [{ cal: 'primary', id: 'ignored', date: manual.date }],
    settings: { ...clean.settings, importEvents: false, lastImport: null },
  };
}

function start(saved, accept) {
  const storage = new Map([[stateKey, JSON.stringify(saved, null, 2)]]);
  const prompts = [];
  const requests = [];
  const options = {
    storage, direct: true,
    confirm: message => { prompts.push(message); return accept(message); },
    fetch: async url => { requests.push(url); throw new Error('予期しない通信'); },
  };
  return { app: createApp(options), options, prompts, requests };
}

for (const remove of [true, false]) {
  const choice = remove ? 'OK' : 'キャンセル';
  const remaining = remove ? [manual] : [manual, ...kept];

  test(`起動時に ${choice} を選ぶと後始末を保存し、次の起動では確認しない`, () => {
    const settings = remove ? { autoSync: false, pendingDeletes: [pendingDelete] } : {};
    const input = data({ ...settings, shifts: [manual, ...imported], legacy: true });
    const { app, options, prompts, requests } = start(input, () => remove);

    assert.deepEqual(prompts, [prompt]);
    assert.deepEqual(app.saved(), data({ ...settings, shifts: remaining }));
    const saved = options.storage.get(stateKey);
    createApp(options);
    assert.deepEqual(prompts, [prompt]);
    assert.equal(options.storage.get(stateKey), saved);
    assert.deepEqual(requests, []);
  });

  test(`バックアップ復元時に ${choice} を選ぶと後始末を保存する`, async () => {
    const { app, prompts, requests } = start(data(), message => message !== prompt || remove);
    const backup = data({ shifts: [manual, ...imported], pendingDeletes: [pendingDelete], legacy: true });
    const target = { id: 'restoreFile', files: [{ text: async () => JSON.stringify(backup) }], value: 'backup.json' };
    app.element('#view-settings').emit('change', { target });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(prompts, ['勤務先 1 件・シフト 3 件で今のデータを上書きします。よろしいですか？', prompt]);
    assert.deepEqual(app.saved(), data({ shifts: remaining, pendingDeletes: [pendingDelete] }));
    assert.equal(target.value, '');
    assert.deepEqual(requests, []);
  });
}

test('取り込んだシフトがない場合は確認せず、取り込み用の設定と履歴だけを消す', () => {
  const { app, prompts, requests } = start(data({ legacy: true }), () => false);
  assert.deepEqual(prompts, []);
  assert.deepEqual(app.saved(), data());
  assert.deepEqual(requests, []);
});

test('取り込み関連のデータがない場合は確認せず、保存し直さない', () => {
  const input = data();
  const { app, options, prompts, requests } = start(input, () => false);
  assert.deepEqual(prompts, []);
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(state)')), input);
  assert.equal(options.storage.get(stateKey), JSON.stringify(input, null, 2));
  assert.deepEqual(requests, []);
});
