import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const source = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1];
export const relayUrl = 'http://localhost:8798/';
export const shift = (id = 'local1') => ({
  id, date: '2026-12-16', start: '09:00', end: '15:00', break: 45, memo: '', dirty: true,
});

export function createApp({ fetch, shifts = [shift()], key, direct = false,
  storage = new Map(), themeReadFails = false, standalone = true,
  Date: Clock = Date, confirm = () => true, FormData: Form = FormData,
} = {}) {
  const values = storage;
  if (!values.has('shift-techo-v1')) values.set('shift-techo-v1', JSON.stringify({
    shifts,
    settings: { relayUrl, autoSync: false },
  }));
  if (key) values.set('shift-techo-relay', JSON.stringify({ url: relayUrl, key }));
  if (direct) values.set('shift-techo-token', JSON.stringify({ v: 'test-token', exp: Clock.now() + 3_600_000 }));
  const documentEvents = new Map();
  const windowEvents = new Map();
  const elements = new Map();
  const document = {
    addEventListener: (type, callback) => documentEvents.set(type, callback),
    querySelector, querySelectorAll: () => [],
    documentElement: { dataset: {} }, body: { style: {} },
  };
  function querySelector(selector) {
    if (!elements.has(selector)) {
      const listeners = new Map();
      let value = '';
      elements.set(selector, {
        addEventListener: (type, callback) => listeners.set(type, callback),
        emit: (type, event) => listeners.get(type)?.(event),
        replaceChildren() { this.innerHTML = ''; },
        get firstElementChild() { return this.innerHTML ? {} : null; },
        dataset: {},
        get value() { return value; },
        set value(next) {
          if (next !== value) this.selectionStart = this.selectionEnd = next.length;
          value = next;
        },
        focus() { document.activeElement = this; },
        blur() {
          if (document.activeElement !== this) return;
          document.activeElement = document.body;
          this.emit('blur');
        },
        classList: { add() {}, remove() {} },
      });
    }
    return elements.get(selector);
  }
  const context = createContext({
    console, fetch, crypto: webcrypto, Date: Clock, FormData: Form, URLSearchParams,
    location: new URL('http://localhost:8797/'),
    navigator: { onLine: true },
    confirm,
    document,
    window: { addEventListener: (type, callback) => windowEvents.set(type, callback) },
    matchMedia: () => ({ matches: standalone }),
    localStorage: {
      getItem(key) {
        if (themeReadFails && key === 'shift-techo-theme') throw new Error('読み取り不可');
        return values.get(key) ?? null;
      },
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
    setTimeout() {}, clearTimeout() {},
  });
  const run = code => runInContext(code, context, { filename: 'app.js' });
  runInContext(bootstrap, context, { filename: 'index.html' });
  run(source);
  return {
    run,
    element: querySelector,
    emitDocument: type => documentEvents.get(type)?.(),
    emitWindow: type => windowEvents.get(type)?.(),
    saved: () => JSON.parse(values.get('shift-techo-v1')),
    savedRelay: () => JSON.parse(values.get('shift-techo-relay') || 'null'),
  };
}
