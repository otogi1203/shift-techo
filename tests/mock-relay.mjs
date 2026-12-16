import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(new URL('../relay/Code.gs', import.meta.url), 'utf8');

export function calendarError(code, message) {
  return Object.assign(new Error(message), { details: { code } });
}

export function createRelay({ pageSize = Infinity } = {}) {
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
  function page(items, pageToken) {
    const offset = Number(pageToken || 0);
    const next = offset + pageSize;
    return { items: items.slice(offset, next), ...(next < items.length ? { nextPageToken: String(next) } : {}) };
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
      CalendarList: { list: ({ minAccessRole, pageToken }) => page(
        calendarList.filter(c => minAccessRole !== 'writer' || ['owner', 'writer'].includes(c.accessRole)), pageToken,
      ) },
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
        list(cal, { privateExtendedProperty, timeMin, timeMax, pageToken }) {
          let items = [...events.entries()]
            .filter(([key, e]) => key === eventKey(cal, e.id))
            .map(([, e]) => structuredClone(e));
          if (privateExtendedProperty) {
            const shiftId = privateExtendedProperty.slice('shiftTechoId='.length);
            items = items.filter(e => e.status !== 'cancelled' && e.extendedProperties?.private?.shiftTechoId === shiftId);
          }
          if (timeMin && timeMax) {
            items = items.filter(e => Date.parse(e.end?.dateTime || e.end?.date) > Date.parse(timeMin) &&
              Date.parse(e.start?.dateTime || e.start?.date) < Date.parse(timeMax));
          }
          return page(items, pageToken);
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
    seedEvent: (cal, event) => writeEvent(event, cal, event.id || randomUUID().replaceAll('-', '')),
    events: () => [...events.entries()].map(([key, event]) => ({ cal: JSON.parse(key)[0], ...structuredClone(event) })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const relay = createRelay();
  createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS' && req.url === '/__events') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.writeHead(204).end();
    } else if (req.method === 'POST' && ['/', '/__events'].includes(req.url)) {
      req.setEncoding('utf8');
      let body = '';
      for await (const chunk of req) body += chunk;
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/') {
        res.end(relay.postText(body));
      } else {
        try {
          const { cal, event } = JSON.parse(body);
          if (typeof cal !== 'string' || !cal.trim() || !event || typeof event !== 'object' ||
              Array.isArray(event) || (event.id !== undefined && (typeof event.id !== 'string' || !event.id.trim()))) {
            throw new Error('形式が正しくありません');
          }
          res.writeHead(201).end(JSON.stringify(relay.seedEvent(cal, event)));
        } catch {
          res.writeHead(400).end(JSON.stringify({ message: 'カレンダーまたは予定が正しくありません' }));
        }
      }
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
