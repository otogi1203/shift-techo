import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp, shift } from './support/app.mjs';

function openMonth(app, tab = 'calendar', y = 2026, m = 11) {
  app.run(`Object.assign(view, ${JSON.stringify({ tab, y, m })}); render()`);
}

const monthLabel = app => app.element('#monthLabel').textContent;
const translate = x => `translate3d(${x}px, 0, 0)`;

function touch(app, target = app.element('main')) {
  const main = app.element('main');
  function event(type, x, y, timeStamp, touches, cancelable = true) {
    const point = { clientX: x, clientY: y };
    const e = {
      target, timeStamp, cancelable,
      touches: Array(touches).fill(point), changedTouches: [point],
      preventDefault() {
        assert.equal(this.cancelable, true);
        this.defaultPrevented = true;
      },
    };
    if (type === 'touchstart') {
      app.emitDocument(type, e);
      main.emit(type, e);
    } else {
      target.emit(type, e);
    }
    return e.defaultPrevented ?? false;
  }
  event('touchstart', 180, 90, 0, 1);
  return {
    move: (dx, dy = 0, time = 100, cancelable = true) => event('touchmove', 180 + dx, 90 + dy, time, 1, cancelable),
    release: (dx, dy = 0, time = 200) => event('touchend', 180 + dx, 90 + dy, time, 0),
    cancel: () => event('touchcancel', 180, 90, 120, 0),
    secondFinger: () => event('touchstart', 180, 90, 120, 2),
  };
}

const storage = () => new Map([['shift-techo-v1', JSON.stringify({
  shifts: [{ ...shift(), date: '2027-01-15', workplaceId: 'cafe' }],
  workplaces: [{ id: 'cafe', name: 'カフェ', wage: 1200 }],
  actualPay: { '2027-01': 68000 },
})]]);

for (const [tab, trackSelector] of [['calendar', '#calendarMonth'], ['pay', '#payMonth']]) {
  test(`${tab}で実データを表示しながら左右にスワイプし、年をまたぐ`, () => {
    const app = createApp({ reducedMotion: false, storage: storage() });
    openMonth(app, tab);
    const track = app.element(trackSelector);
    const left = touch(app);
    assert.equal(left.move(-60), true);
    assert.equal(track.style.transform, translate(-60));
    assert.equal(monthLabel(app), '2026年12月');
    const [panel] = track.children;
    assert.equal(panel.style.left, 'calc(100% + 16px)');
    assert.equal(panel.attributes.get('aria-hidden'), 'true');
    assert.ok(panel.attributes.has('inert'));
    assert.doesNotMatch(panel.innerHTML, /\sid\s*=/i);
    assert.match(panel.innerHTML, /¥6,300/);
    if (tab === 'calendar') assert.match(panel.innerHTML, /2027-01-15.*シフト1件/);
    else assert.match(panel.innerHTML, /1月に働いた分[\s\S]*カフェ[\s\S]*68,000/);

    Object.defineProperty(panel, 'innerHTML', { writable: false, configurable: true });
    left.move(-61, 0, 130); // 向きが変わらなければ DOM を作り直さない。
    Object.defineProperty(panel, 'innerHTML', { writable: true });
    left.release(-61);
    assert.equal(monthLabel(app), '2027年1月');
    assert.equal(track.children[0].style.left, 'calc(-100% - 16px)');
    assert.equal(app.animations[0].keyframes[0].transform, translate(299));
    assert.equal(app.animations[0].keyframes[1].transform, translate(0));
    app.animations[0].finish();
    assert.equal(track.style.transform, '');
    assert.equal(track.style.willChange, '');
    assert.deepEqual(track.children, []);

    const right = touch(app);
    right.move(60);
    right.release(60);
    assert.equal(monthLabel(app), '2026年12月');
    assert.equal(app.animations[1].keyframes[0].transform, translate(-300));
    app.animations[1].finish();
  });

  test(`${tab}で取り消せない touchmove でも横にスワイプできる`, () => {
    const app = createApp();
    openMonth(app, tab);
    const drag = touch(app);
    assert.equal(drag.move(-8, 0, 20, false), false);
    assert.equal(app.element(trackSelector).style.transform, undefined);
    assert.equal(drag.move(-80, 0, 100, false), false);
    assert.equal(app.element(trackSelector).style.transform, translate(-80));
    drag.release(-80);
    assert.equal(monthLabel(app), '2027年1月');
  });

  test(`${tab}で大きく動かして最後に1px戻っても月を切り替える`, () => {
    const app = createApp();
    openMonth(app, tab);
    const drag = touch(app);
    drag.move(-150);
    drag.move(-150, 0, 199);
    drag.move(-149, 0, 200);
    drag.release(-149, 0, 201);
    assert.equal(monthLabel(app), '2027年1月');
  });

  for (const [label, dx, expectedMonth, endOffset] of [
    ['同じ向き', -80, '2027年2月', 530],
    ['反対向き', 80, '2026年12月', -30],
    ['小さな動き', -25, '2027年1月', 225],
  ]) {
    test(`${tab}でスライド途中の${label}の操作を表示位置から引き継ぐ`, () => {
      const app = createApp({ reducedMotion: false });
      openMonth(app, tab);
      const track = app.element(trackSelector);
      const first = touch(app);
      first.move(-80);
      first.release(-80);
      assert.equal(monthLabel(app), '2027年1月');
      const [initial] = app.animations;
      const [outgoing] = track.children;
      initial.transform = translate(250);

      const second = touch(app);
      assert.equal(initial.cancelled, true);
      assert.equal(track.style.transform, translate(250));
      second.move(dx);
      assert.equal(track.style.transform, translate(250 + dx));
      second.release(dx);
      assert.equal(monthLabel(app), expectedMonth);
      const animation = app.animations[1];
      assert.equal(animation.keyframes[0].transform, translate(endOffset));
      if (expectedMonth === '2027年2月') {
        const [december, january] = track.children;
        assert.equal(december, outgoing);
        assert.equal(december.style.left, 'calc(-200% - 32px)');
        assert.equal(january.style.left, 'calc(-100% - 16px)');
        assert.match(january.innerHTML, tab === 'calendar' ? /2027-01-15/ : /1月に働いた分/);
      }
      animation.finish();
      assert.deepEqual(track.children, []);
    });
  }

  test(`${tab}で短い・縦の・逆向き・取り消し・2本指の操作は月を変えず、短く速く払うと切り替わる`, () => {
    const app = createApp();
    openMonth(app, tab);
    const short = touch(app);
    short.move(-32);
    assert.equal(app.element(trackSelector).style.transform, translate(-32));
    short.release(-32, 0, 300);
    assert.equal(app.element(trackSelector).style.transform, '');

    const vertical = touch(app);
    assert.equal(vertical.move(-2, 16), false);
    assert.equal(vertical.move(-90, 20, 150), false);
    vertical.release(-90, 20);

    const reverse = touch(app);
    reverse.move(-110);
    reverse.move(-80, 0, 180);
    reverse.release(-80);
    assert.equal(monthLabel(app), '2026年12月');

    const cancelled = touch(app);
    cancelled.move(-90);
    cancelled.cancel();
    cancelled.release(-90);

    const twoFingers = touch(app);
    twoFingers.move(-90);
    twoFingers.secondFinger();
    twoFingers.release(-90);

    assert.equal(monthLabel(app), '2026年12月');
    const flick = touch(app);
    flick.move(-26, 0, 25);
    flick.release(-26, 0, 35);
    assert.equal(monthLabel(app), '2027年1月');
    assert.equal(app.animations.length, 0);
    assert.equal(app.element(trackSelector).style.transform, '');
  });
}

test('給料実績の編集中は欄上のスワイプを無視し、月を移ると元の月に保存した値が隣に出る', () => {
  const app = createApp({ reducedMotion: false });
  openMonth(app, 'pay');
  const input = app.element('#actualPay');
  input.focus();
  input.value = '８５０００';
  input.emit('input');

  const selection = touch(app, input);
  assert.equal(selection.move(-80), false);
  selection.release(-80);
  assert.equal(input.value, '８５０００');
  assert.equal(monthLabel(app), '2026年12月');

  app.element('#nextMonth').emit('click');
  assert.equal(monthLabel(app), '2027年1月');
  assert.equal(input.value, '');
  assert.deepEqual(app.saved().actualPay, { '2026-12': 85000 });
  const [panel] = app.element('#payMonth').children;
  assert.match(panel.innerHTML, /value="85,000"/);
  assert.doesNotMatch(panel.innerHTML, /\sid\s*=/i);
  app.animations[0].finish();

  const unfocused = touch(app, input);
  assert.equal(unfocused.move(80), true);
  unfocused.release(80);
  assert.equal(monthLabel(app), '2026年12月');
  assert.equal(input.value, '85,000');
});

test('隣月を反対側へ切り替え、再描画後も同じ位置とタッチ操作を保つ', () => {
  const app = createApp({ reducedMotion: false, storage: storage() });
  openMonth(app);
  const track = app.element('#calendarMonth');
  const drag = touch(app, app.element('#calendarGrid'));
  drag.move(-45);
  drag.move(72, 0, 120);
  const [panel] = track.children;
  assert.equal(panel.style.left, 'calc(-100% - 16px)');
  assert.match(panel.innerHTML, /2026-11-15/);
  app.run('render()');
  assert.equal(track.style.transform, translate(72));
  drag.release(72);
  assert.equal(monthLabel(app), '2026年11月');
  assert.match(track.children[0].innerHTML, /2026-12-15/);
  assert.equal(app.animations[0].keyframes[0].transform, translate(-288));
});

test('スライド中に触れると表示位置を引き継ぎ、引き戻すとその位置から戻る', () => {
  const app = createApp({ reducedMotion: false });
  openMonth(app);
  const track = app.element('#calendarMonth');
  app.element('#nextMonth').emit('click');
  const [animation] = app.animations;
  animation.transform = translate(115);
  const drag = touch(app);
  assert.equal(animation.cancelled, true);
  assert.equal(track.style.transform, translate(115));
  drag.move(-30);
  assert.equal(track.style.transform, translate(85));
  drag.release(-30, 0, 120);
  assert.equal(monthLabel(app), '2027年1月');
  assert.equal(app.animations[1].keyframes[0].transform, translate(85));
  app.animations[1].finish();
});

test('touchcancel と2本指は指を離した位置から元の月に戻る', () => {
  const app = createApp({ reducedMotion: false });
  openMonth(app);
  for (const [i, cancel] of ['cancel', 'secondFinger'].entries()) {
    const drag = touch(app);
    drag.move(-80);
    drag[cancel]();
    const animation = app.animations[i];
    assert.equal(animation.keyframes[0].transform, translate(-80));
    assert.equal(animation.keyframes[1].transform, translate(0));
    assert.equal(animation.options.duration, 250);
    assert.equal(monthLabel(app), '2026年12月');
    animation.finish();
    assert.deepEqual(app.element('#calendarMonth').children, []);
  }
});

test('ボタンとキーを押すたびに月名がすぐ変わり、「今日」は1回で移動する', () => {
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 17])); }
  }
  const app = createApp({ reducedMotion: false, Date: Clock });
  openMonth(app);
  app.element('#todayBtn').emit('click');
  assert.equal(app.animations.length, 0);
  app.element('#prevMonth').emit('click');
  assert.equal(monthLabel(app), '2026年11月');
  app.emitDocument('keydown', { key: 'ArrowLeft' });
  assert.equal(monthLabel(app), '2026年10月');
  assert.equal(app.animations[0].cancelled, true);
  app.element('#prevMonth').emit('click');
  assert.equal(monthLabel(app), '2026年9月');
  assert.equal(app.animations[1].cancelled, true);
  app.element('#todayBtn').emit('click');
  assert.equal(monthLabel(app), '2026年12月');
  assert.equal(app.animations[2].cancelled, true);
  assert.equal(app.animations[3].keyframes[0].transform, translate(360));
  app.element('#todayBtn').emit('click');
  assert.equal(app.animations[3].cancelled, undefined);
  app.animations[3].finish();
  assert.equal(app.animations.length, 4);
  openMonth(app, 'calendar', 2027, 4);
  app.element('#todayBtn').emit('click');
  assert.equal(monthLabel(app), '2026年12月');
  assert.equal(app.animations[4].keyframes[0].transform, translate(-360));
});

test('タブ切り替えでスライドを片付け、設定タブでスワイプを無視する', () => {
  const app = createApp({ reducedMotion: false });
  openMonth(app);
  app.element('#nextMonth').emit('click');
  const track = app.element('#calendarMonth');
  assert.equal(track.children.length, 1);
  app.element('.tabbar').emit('click', { target: { closest: () => ({ dataset: { tab: 'settings' } }) } });
  assert.equal(app.animations[0].cancelled, true);
  assert.equal(track.style.transform, '');
  assert.equal(track.style.willChange, '');
  assert.deepEqual(track.children, []);
  const drag = touch(app);
  assert.equal(drag.move(-90), false);
  drag.release(-90);
  assert.equal(monthLabel(app), '2027年1月');
});

test('横スワイプ直後のクリックを無視し、通常のタップで日付を開く', () => {
  const app = createApp();
  openMonth(app);
  app.run('openDay = date => { globalThis.openedDate = date; }');
  const grid = app.element('#calendarGrid');
  const click = { detail: 1, target: { closest: () => ({ dataset: { date: '2026-12-17' } }) } };
  const drag = touch(app, grid);
  drag.move(-90);
  drag.release(-90);
  grid.emit('click', click);
  assert.equal(app.run('globalThis.openedDate'), undefined);
  const tap = touch(app, grid);
  tap.release(0);
  grid.emit('click', click);
  assert.equal(app.run('globalThis.openedDate'), '2026-12-17');
});
