import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(new URL('../relay/Code.gs', import.meta.url), 'utf8');

export function calendarError(code, message) {
  return Object.assign(new Error(message), { details: { code } });
}

export function createRelay() {
  const properties = new Map();
  const events = new Map();
  const ownerId = 'mock-owner';
  const calendarList = [
    { id: ownerId, primary: true, summary: 'メイン', accessRole: 'owner' },
    { id: 'shifts', summary: 'シフト', summaryOverride: '勤務', accessRole: 'writer' },
    { id: 'readonly', summary: '閲覧用', accessRole: 'reader' },
  ];
  const eventKey = (cal, id) => JSON.stringify([cal === 'primary' ? ownerId : cal, id]);
  const readEvent = (cal, id) => {
    const event = events.get(eventKey(cal, id));
    if (!event) throw calendarError(404, '予定がありません');
    return structuredClone(event);
  };
  function writeEvent(event, cal, id) {
    events.set(eventKey(cal, id), JSON.parse(JSON.stringify({ ...event, id })));
    return readEvent(cal, id);
  }

  const postText = contents => context.doPost({ postData: { contents } }).body;
  const context = createContext({
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: body => ({
        body,
        mimeType: 'text/plain',
        setMimeType(mimeType) { this.mimeType = mimeType; return this; },
      }),
    },
    UrlFetchApp: {
      fetch(url, options) {
        const request = new URL(url);
        const json = data => ({ getResponseCode: () => data ? 200 : 401, getContentText: () => JSON.stringify(data) });
        if (url.startsWith('https://oauth2.googleapis.com/tokeninfo?')) {
          const token = request.searchParams.get('access_token');
          if (token === 'test-token' || token === 'other-owner-token') return json({ aud: runInContext('CLIENT_ID', context) });
          return json(token === 'other-app-token' ? { aud: 'other-app' } : null);
        }
        if (url !== 'https://www.googleapis.com/calendar/v3/calendars/primary') throw new Error('予期しないリクエスト先');
        const token = options.headers.Authorization;
        return json(token === 'Bearer test-token' ? { id: ownerId }
          : token === 'Bearer other-owner-token' ? { id: 'mock-other-owner' } : null);
      },
    },
    Calendar: {
      Calendars: { get: id => ({ id: id === 'primary' ? ownerId : id }) },
      CalendarList: { list: ({ minAccessRole }) => ({
        items: calendarList.filter(c => minAccessRole !== 'writer' || ['owner', 'writer'].includes(c.accessRole)),
      }) },
      Events: {
        get: readEvent,
        insert(event, cal) {
          const id = event.id || randomUUID().replaceAll('-', '');
          if (events.has(eventKey(cal, id))) throw calendarError(409, '予定 ID は使用済みです');
          return writeEvent(event, cal, id);
        },
        update(event, cal, id) {
          readEvent(cal, id);
          return writeEvent(event, cal, id);
        },
        remove(cal, id) {
          readEvent(cal, id);
          events.delete(eventKey(cal, id));
        },
        list(cal, { privateExtendedProperty }) {
          const shiftId = privateExtendedProperty.slice('shiftTechoId='.length);
          const items = [...events.entries()]
            .filter(([key, e]) => key === eventKey(cal, e.id) && e.status !== 'cancelled' &&
              e.extendedProperties?.private?.shiftTechoId === shiftId)
            .map(([, e]) => structuredClone(e));
          return { items };
        },
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => properties.get(key) ?? null,
        setProperty: (key, value) => properties.set(key, value),
      }),
    },
    LockService: {
      getScriptLock: () => {
        let held = false;
        return {
          waitLock() { if (held) throw new Error('ロックを取得済みです'); held = true; },
          releaseLock() { if (!held) throw new Error('ロックを取得していません'); held = false; },
        };
      },
    },
    Utilities: {
      getUuid: randomUUID,
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (algorithm, value) => createHash(algorithm).update(value).digest(),
      base64Encode: value => Buffer.from(value).toString('base64'),
    },
  });
  runInContext(source, context, { filename: 'relay/Code.gs' });

  return {
    get: () => context.doGet().body,
    postText,
    post: request => JSON.parse(postText(JSON.stringify(request))),
    properties,
    calendar: context.Calendar,
    seedEvent: (cal, event) => writeEvent(event, cal, event.id),
    events: () => [...events.entries()].map(([key, event]) => ({ cal: JSON.parse(key)[0], ...structuredClone(event) })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const relay = createRelay();
  createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'POST' && req.url === '/') {
      req.setEncoding('utf8');
      let body = '';
      for await (const chunk of req) body += chunk;
      res.setHeader('Content-Type', 'application/json');
      res.end(relay.postText(body));
    } else if (req.method === 'GET' && req.url === '/__events') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(relay.events()));
    } else if (req.method === 'GET' && req.url === '/') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(relay.get());
    } else {
      res.writeHead(404).end();
    }
  }).listen(8798, 'localhost', () => {
    console.log('模擬中継は http://localhost:8798/ で動いています');
  });
}
