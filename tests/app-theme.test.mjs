import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createApp, shift } from './support/app.mjs';

const themeKey = 'shift-techo-theme';
const stateKey = 'shift-techo-v1';
const themeRadio = value => ({ target: { name: 'theme', value } });
const metaColor = app => app.element('meta[name="theme-color"]').content;
const activeTheme = app => app.run('document.documentElement.dataset.theme');
const openSettings = app => app.run('view.tab = "settings"; render()');

test('テーマを保存し、再起動時に画面とテーマカラーを復元する', () => {
  const storage = new Map();
  const app = createApp({ storage, standalone: false });
  assert.equal(activeTheme(app), 'kirishima-night');
  assert.equal(metaColor(app), '#0d2229');
  openSettings(app);
  assert.match(app.element('#view-settings').innerHTML, /ホーム画面に追加[\s\S]*テーマ[\s\S]*勤務先/);

  app.element('#view-settings').emit('change', themeRadio('night'));
  assert.equal(activeTheme(app), 'night');
  assert.equal(metaColor(app), '#141b33');
  assert.equal(storage.get(themeKey), 'night');

  const reloaded = createApp({ storage });
  assert.equal(activeTheme(reloaded), 'night');
  assert.equal(metaColor(reloaded), '#141b33');
  openSettings(reloaded);
  assert.match(reloaded.element('#view-settings').innerHTML, /value="night" checked/);
});

test('テーマが不正または読み取れないときは霧島ナイトで起動する', () => {
  for (const options of [
    { storage: new Map([[themeKey, 'constructor']]) },
    { storage: new Map([[themeKey, 'kirishima']]), themeReadFails: true },
  ]) {
    const app = createApp(options);
    assert.equal(activeTheme(app), 'kirishima-night');
    assert.equal(metaColor(app), '#0d2229');
  }
});

test('テーマの切り替えは画面の描き直し、シフトの変更、保存データの書き換えを行わない', () => {
  const storage = new Map();
  const app = createApp({ storage, shifts: [shift(), { ...shift('synced'), dirty: false }] });
  openSettings(app);
  const settings = app.element('#view-settings');
  const html = settings.innerHTML;
  const before = app.run('JSON.stringify(state)');
  const beforeSaved = storage.get(stateKey);
  Object.defineProperty(settings, 'innerHTML', { value: html });
  settings.emit('change', themeRadio('kirishima'));
  assert.equal(activeTheme(app), 'kirishima');
  assert.equal(metaColor(app), '#f7f7fa');
  assert.equal(app.run('JSON.stringify(state)'), before);
  assert.equal(storage.get(stateKey), beforeSaved);
});

test('テーマは JSON バックアップに含まれず、データを消去しても残る', () => {
  const storage = new Map();
  const app = createApp({ storage });
  openSettings(app);
  const settings = app.element('#view-settings');
  settings.emit('change', themeRadio('kirishima'));
  app.run('download = (_filename, data) => { globalThis.backup = data; }');
  settings.emit('click', { target: { closest: () => ({ dataset: { act: 'backup' } }) } });
  const backup = app.run('backup');
  assert.deepEqual(JSON.parse(backup), JSON.parse(app.run('JSON.stringify(state)')));
  assert.doesNotMatch(backup, /theme|kirishima/);

  settings.emit('click', { target: { closest: () => ({ dataset: { act: 'reset' } }) } });
  assert.equal(app.saved().shifts.length, 0);
  assert.equal(storage.get(themeKey), 'kirishima');
  assert.equal(activeTheme(app), 'kirishima');
  assert.match(settings.innerHTML, /value="kirishima" checked/);
});

function luminance(color) {
  assert.match(color ?? '', /^#[0-9a-f]{6}$/i);
  const [r, g, b] = color.slice(1).match(/../g).map(hex => {
    const c = parseInt(hex, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('3テーマの背景色は CSS と一致し、文字色とのコントラストは 4.5:1 以上', () => {
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  const app = createApp();
  const themeList = JSON.parse(app.run('JSON.stringify(themes)'));
  assert.deepEqual(themeList.map(({ id }) => id).sort(), ['kirishima', 'kirishima-night', 'night']);
  for (const { id, background } of themeList) {
    const block = css.match(new RegExp('\\[data-theme="' + id + '"\\] \\{([^}]+)\\}'))[1];
    const colors = new Map([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/gi)]
      .map(match => [match[1], match[2]]));
    assert.equal(colors.get('bg'), background, id);
    const pairs = [
      ...['ink', 'muted', 'accent-ink', 'sun', 'sat'].flatMap(ink =>
        ['bg', 'surface', 'hover', 'pressed'].map(bg => [ink, bg])),
      ...['accent', 'accent-hover', 'accent-pressed'].map(bg => ['on-accent', bg]),
      ['ink', 'input'], ['muted', 'input'], ['danger', 'surface'], ['danger', 'bg'],
      ['warn', 'surface'], ['warn', 'warn-bg'], ['accent-ink', 'accent-soft'],
      ['toast-ink', 'toast-bg'],
    ];
    for (const [ink, bg] of pairs) {
      const [low, high] = [luminance(colors.get(ink)), luminance(colors.get(bg))].sort((a, b) => a - b);
      const contrast = (high + 0.05) / (low + 0.05);
      assert.ok(contrast >= 4.5, `${id} ${ink} / ${bg}: ${contrast.toFixed(2)}:1`);
    }
  }
  const shiftInk = css.match(/--shift-ink: (#[0-9a-f]{6});/)[1];
  for (const soft of app.run('GCOLORS.map(c => c.soft)')) {
    assert.ok((luminance(soft) + 0.05) / (luminance(shiftInk) + 0.05) >= 4.5, soft);
  }
});
