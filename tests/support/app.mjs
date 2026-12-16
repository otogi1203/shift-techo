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
  reducedMotion = true,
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
  const animations = [];
  const document = {
    addEventListener: (type, callback) => documentEvents.set(type, callback),
    querySelector, querySelectorAll: () => [], createElement: () => makeElement(),
    documentElement: { dataset: {} }, body: { style: {} },
  };
  function querySelector(selector) {
    if (!elements.has(selector)) {
      const element = makeElement();
      if (selector === '#sheetWrap') element.hidden = true;
      elements.set(selector, element);
    }
    return elements.get(selector);
  }
  function makeElement() {
    const listeners = new Map();
    let value = '';
    return {
      addEventListener: (type, callback) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(callback);
      },
      removeEventListener: (type, callback) => {
        listeners.get(type)?.delete(callback);
      },
      emit(type, event) {
        let result;
        for (const callback of listeners.get(type) ?? []) result = callback(event);
        return result;
      },
      replaceChildren() { this.innerHTML = ''; },
      get firstElementChild() { return this.innerHTML ? {} : this.children[0] ?? null; },
      attributes: new Map(),
      setAttribute(name, value) { this.attributes.set(name, value); },
      children: [],
      appendChild(child) { this.children.push(child); child.parent = this; },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
      dataset: {},
      style: {},
      clientWidth: 360,
      animate(keyframes, options) {
        const animation = {
          keyframes, options,
          transform: keyframes[0].transform,
          cancel() { this.cancelled = true; },
          finish() { if (!this.cancelled) this.onfinish(); },
        };
        this.animation = animation;
        animations.push(animation);
        return animation;
      },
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
      classList: { add() {}, remove() {}, toggle() {} },
    };
  }
  const context = createContext({
    console, fetch, crypto: webcrypto, Date: Clock, FormData: Form, URLSearchParams,
    location: new URL('http://localhost:8797/'),
    navigator: { onLine: true },
    confirm,
    document,
    window: { addEventListener: (type, callback) => windowEvents.set(type, callback), scrollTo() {} },
    matchMedia: query => ({ matches: query.includes('prefers-reduced-motion') ? reducedMotion : standalone }),
    getComputedStyle: element => ({ transform: element.animation.transform }),
    DOMMatrixReadOnly: class {
      constructor(transform) { this.m41 = Number(transform?.match(/translate3d\(([-\d.]+)px/)?.[1] ?? 0); }
    },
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
    animations,
    element: querySelector,
    emitDocument: (type, event) => documentEvents.get(type)?.(event),
    emitWindow: type => windowEvents.get(type)?.(),
    saved: () => JSON.parse(values.get('shift-techo-v1')),
    savedRelay: () => JSON.parse(values.get('shift-techo-relay') || 'null'),
  };
}
