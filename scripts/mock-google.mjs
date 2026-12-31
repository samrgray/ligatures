// A tiny stand-in for Google OAuth + the People API, for local testing only.
// Run with `npm run dev:mock`. Not deployed (lives outside public/ and functions/).
import http from 'node:http';

const PORT = 8790;
const SCOPE = 'openid https://www.googleapis.com/auth/contacts';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
// Whoever signs in next: POST /_mock/account { sub } (each has their own contacts and lists).
let signingIn = 'mock-sub-1';
const idToken = () => `${b64({ alg: 'none' })}.${b64({ iss: 'https://accounts.google.com', aud: 'mock-client', sub: signingIn })}.`;
// Scopes granted so far (Google keeps earlier grants with include_granted_scopes=true).
const granted = new Set(SCOPE.split(' '));
const sent = [];
let version = 1;
let nextId = 100;
let geoCalls = 0;
let busy = { after: 0, times: 0 };
let people = new Map();

function put(p) {
  p.etag = `e${version}-${Math.random().toString(36).slice(2, 7)}`;
  p._v = version++;
  people.set(p.resourceName, p);
  return p;
}

const seed = [
  ['Ava', 'Chen', 'Northwind Studio', 'Design Lead', '(503) 555-0142', 'ava.chen@example.com', ['contactGroups/work', 'contactGroups/starred']],
  ['Aaron', 'Diaz', 'Diaz & Co.', 'Owner', '(503) 555-0110', 'aaron@example.com', []],
  ['Ben', 'Lowell', '', '', '(971) 555-0181', 'ben.lowell@example.net', ['contactGroups/family']],
  ['Beatriz', 'Okafor', 'Harbor Health', 'Physician', '(503) 555-0123', 'beatriz.okafor@example.org', []],
  ['Chris', 'Park', 'Northwind Studio', 'Engineer', '(503) 555-0164', 'chris.park@example.com', ['contactGroups/work']],
  ['Carmen', 'Ruiz', '', '', '(503) 555-0137', 'carmen.ruiz@example.com', ['contactGroups/neighbors']],
];
for (const [g, f, org, title, phone, email, groups] of seed) {
  put({
    resourceName: `people/c${nextId++}`,
    names: [{ givenName: g, familyName: f, displayName: `${g} ${f}`, metadata: { primary: true } }],
    organizations: org ? [{ name: org, title }] : [],
    phoneNumbers: [{ value: phone, type: 'mobile', formattedType: 'Mobile' }],
    emailAddresses: [{ value: email, type: 'work', formattedType: 'Work' }],
    memberships: groups.map((id) => ({ contactGroupMembership: { contactGroupResourceName: id } })),
    clientData: [],
  });
}

// MOCK_CSV=test-contacts.csv loads the 50 test contacts instead of the six above.
if (process.env.MOCK_CSV) {
  const { readFileSync } = await import('node:fs');
  const rows = parseCsv(readFileSync(process.env.MOCK_CSV, 'utf8'));
  const head = rows.shift();
  const col = (r, name) => r[head.indexOf(name)] ?? '';
  people.clear();
  const labelIds = { Work: 'contactGroups/work', Family: 'contactGroups/family', Neighbors: 'contactGroups/neighbors', Friends: 'contactGroups/friends' };
  for (const r of rows) {
    if (r.length < 2) continue;
    const [y, m, d] = col(r, 'Birthday').split('-').map(Number);
    put({
      resourceName: `people/c${nextId++}`,
      names: col(r, 'First Name') || col(r, 'Last Name') ? [{ givenName: col(r, 'First Name'), familyName: col(r, 'Last Name') }] : [],
      organizations: col(r, 'Organization Name') ? [{ name: col(r, 'Organization Name'), title: col(r, 'Organization Title') }] : [],
      phoneNumbers: ['Phone 1', 'Phone 2'].filter((k) => col(r, `${k} - Value`)).map((k) => ({ value: col(r, `${k} - Value`), type: col(r, `${k} - Label`).toLowerCase(), formattedType: col(r, `${k} - Label`) })),
      emailAddresses: ['E-mail 1', 'E-mail 2'].filter((k) => col(r, `${k} - Value`)).map((k) => ({ value: col(r, `${k} - Value`), type: col(r, `${k} - Label`).toLowerCase(), formattedType: col(r, `${k} - Label`) })),
      addresses: col(r, 'Address 1 - Street') ? [{
        formattedValue: `${col(r, 'Address 1 - Street')}\n${col(r, 'Address 1 - City')}, ${col(r, 'Address 1 - Region')} ${col(r, 'Address 1 - Postal Code')}`,
        streetAddress: col(r, 'Address 1 - Street'), city: col(r, 'Address 1 - City'), region: col(r, 'Address 1 - Region'),
        postalCode: col(r, 'Address 1 - Postal Code'), country: 'United States', countryCode: 'US', type: 'home', formattedType: 'Home',
      }] : [],
      birthdays: y ? [{ date: { year: y, month: m, day: d } }] : [],
      biographies: col(r, 'Notes') ? [{ value: col(r, 'Notes') }] : [],
      memberships: col(r, 'Labels').split(' ::: ').map((l) => labelIds[l.trim()]).filter(Boolean).map((id) => ({ contactGroupMembership: { contactGroupResourceName: id } })),
      clientData: [],
    });
  }
}

function parseCsv(text) {
  const out = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); out.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

let groups = [
  { resourceName: 'contactGroups/myContacts', groupType: 'SYSTEM_CONTACT_GROUP', name: 'myContacts' },
  { resourceName: 'contactGroups/starred', groupType: 'SYSTEM_CONTACT_GROUP', name: 'starred' },
  { resourceName: 'contactGroups/work', groupType: 'USER_CONTACT_GROUP', name: 'Work', formattedName: 'Work' },
  { resourceName: 'contactGroups/family', groupType: 'SYSTEM_CONTACT_GROUP', name: 'family', formattedName: 'Family', memberCount: 1 },
  { resourceName: 'contactGroups/coworkers', groupType: 'SYSTEM_CONTACT_GROUP', name: 'coworkers', formattedName: 'Coworkers', memberCount: 0 },
  { resourceName: 'contactGroups/neighbors', groupType: 'USER_CONTACT_GROUP', name: 'Neighbors', formattedName: 'Neighbors' },
  { resourceName: 'contactGroups/friends', groupType: 'SYSTEM_CONTACT_GROUP', name: 'friends', formattedName: 'Friends', memberCount: 8 },
];

// Like Google, answer with only the fields asked for.
const only = (p, url) => {
  const want = url.searchParams.get('personFields')?.split(',');
  return want ? Object.fromEntries(Object.entries(p).filter(([k]) => ['resourceName', 'etag', ...want].includes(k))) : p;
};
// Each account’s contacts and lists. One that isn’t here yet starts with some of the same people
// as the first (with their own IDs and fewer details), someone new, and its own lists.
const worlds = new Map([['mock-sub-1', { people, groups }]]);
function use(sub) {
  if (!worlds.has(sub)) {
    const from = [...worlds.get('mock-sub-1').people.values()].filter((p) => !p.metadata?.deleted);
    const system = worlds.get('mock-sub-1').groups.filter((g) => g.groupType === 'SYSTEM_CONTACT_GROUP').map((g) => ({ ...g }));
    people = new Map();
    groups = [...system, { resourceName: 'contactGroups/work2', groupType: 'USER_CONTACT_GROUP', name: 'Work', formattedName: 'Work' }];
    for (const p of from.slice(0, -2)) {
      put({ resourceName: `people/c${nextId++}`, names: structuredClone(p.names), organizations: [], phoneNumbers: structuredClone(p.phoneNumbers ?? []), emailAddresses: [], memberships: [], clientData: [] });
    }
    put({ resourceName: `people/c${nextId++}`, names: [{ givenName: 'Zoe', familyName: 'Quinn' }], phoneNumbers: [{ value: '(971) 555-0190', type: 'mobile', formattedType: 'Mobile' }], emailAddresses: [], memberships: [], clientData: [] });
    worlds.set(sub, { people, groups });
  }
  ({ people, groups } = worlds.get(sub));
}
const pub = (p) => {
  const { _v, ...rest } = p;
  void _v;
  const n = rest.names?.[0];
  if (n) n.displayName = [n.givenName, n.familyName].filter(Boolean).join(' ');
  return rest;
};
const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((r) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => r(s));
  });
// A stand-in for the AI that reads Log Updates notes. It only knows first names and a few phrases:
// “works at X”, “likes X”, “add to Work”, “remind”, and “met Dana Fox” for someone new.
function readNote(prompt) {
  const part = (tag) => new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(prompt)?.[1] ?? '';
  const rows = (tag) => part(tag).split('\n').map((l) => l.split(' | '));
  const note = part('note');
  const today = /(\d{4}-\d\d-\d\d)\.\n/.exec(prompt)[1];
  const day = (n) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const change = (kind, value, more) => ({ kind, value, target: '', date: '', time: '', add: false, ...more });
  const event = /\bat the ([^.,;]+?)(?: yesterday|[.,;]|$)/.exec(note)?.[1] ?? '';
  const seen = change('seen', event, { date: day(/yesterday/.test(note) ? -1 : 0) });
  const people = [];
  for (const [ref, name] of rows('contacts')) {
    const first = name.split(' ')[0];
    const said = note.split(/(?<=\.)\s+/).filter((x) => new RegExp(`\\b${first}\\b`).test(x)).join(' ');
    if (!said || people.some((p) => p.heard === first)) continue;
    const same = rows('contacts').filter((r) => r[1].split(' ')[0] === first).map((r) => r[0]);
    const changes = [seen];
    const works = /works at ([^.,;]+)/.exec(said);
    if (works) changes.push(change('company', works[1]));
    const likes = /likes ([^.,;]+)/.exec(said);
    const interests = rows('fields').find((f) => f[1] === 'Interests');
    if (likes && interests) changes.push(change('field', likes[1], { target: interests[0], add: true }));
    const list = rows('lists').find((l) => said.includes(`to ${l[1]}`));
    if (list) changes.push(change('list', '', { target: list[0] }));
    if (/remind/i.test(said)) changes.push(change('reminder', 'Follow up', { date: day(1) }));
    if (/note:/.test(said)) changes.push(change('note', /note: ([^.]+)/.exec(said)[1]));
    people.push({ heard: first, contact: same.length > 1 ? '' : ref, others: same.length > 1 ? same : [], is_new: false, given_name: first, family_name: '', changes });
  }
  for (const m of note.matchAll(/\bmet ([A-Z]\w+) ([A-Z]\w+)/g)) {
    people.push({ heard: `${m[1]} ${m[2]}`, contact: '', others: [], is_new: true, given_name: m[1], family_name: m[2], changes: [seen] });
  }
  return { people, unclear: /mumble/.test(note) ? ['mumble'] : [] };
}
const authed = (req) => /^Bearer at-/.test(req.headers.authorization ?? '');

// ---- mail: 20 with Ava (two pages), including HTML-only, quoted, and look-alike addresses
const mail = [];
const files = new Map(); // attachment ID → base64url
/** An email in several parts. Like Gmail, files come as an ID to fetch. */
function addParts(id, threadId, labelIds, headers, type, chunks, at) {
  let snippet = '';
  const parts = chunks.map((chunk, n) => {
    const [h, ...rest] = chunk.replace(/^\r\n/, '').replace(/\r\n$/, '').split('\r\n\r\n');
    const own = h.replace(/\r\n[ \t]+/g, ' ').split('\r\n').map((l) => ({ name: l.slice(0, l.indexOf(':')), value: l.slice(l.indexOf(':') + 1).trim() }));
    const get = (k) => own.find((x) => x.name.toLowerCase() === k)?.value ?? '';
    const text = rest.join('\r\n\r\n');
    const bytes = get('content-transfer-encoding') === 'base64' ? Buffer.from(text, 'base64') : Buffer.from(text, 'utf8');
    const star = /filename\*=UTF-8''([^;\s]+)/.exec(get('content-disposition'))?.[1];
    const filename = star ? decodeURIComponent(star) : /filename="([^"]*)"/.exec(get('content-disposition'))?.[1] ?? '';
    const part = { partId: String(n), mimeType: get('content-type').split(';')[0], filename, headers: own };
    if (!filename && !get('content-id')) {
      if (/^text\//.test(part.mimeType)) snippet ||= bytes.toString('utf8').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 150);
      return { ...part, body: { size: bytes.length, data: bytes.toString('base64url') } };
    }
    files.set(`${id}-a${n}`, bytes.toString('base64url'));
    return { ...part, body: { size: bytes.length, attachmentId: `${id}-a${n}` } };
  });
  mail.push({ id, threadId, labelIds, snippet, internalDate: String(at), payload: { mimeType: type.split(';')[0], headers, body: { size: 0 }, parts } });
}
function addMail(id, threadId, labelIds, raw, at) {
  const [head, ...rest] = raw.split('\r\n\r\n');
  const headers = head.replace(/\r\n[ \t]+/g, ' ').split('\r\n').map((l) => ({ name: l.slice(0, l.indexOf(':')), value: l.slice(l.indexOf(':') + 1).trim() }));
  const type = headers.find((x) => x.name === 'Content-Type')?.value ?? 'text/plain';
  let bytes = Buffer.from(rest.join('\r\n\r\n'), 'utf8');
  if (headers.some((x) => x.name === 'Content-Transfer-Encoding' && x.value === 'base64')) bytes = Buffer.from(rest.join(''), 'base64');
  const multi = /^multipart\/\w+; boundary="([^"]+)"/.exec(type);
  if (multi) return addParts(id, threadId, labelIds, headers, type, rest.join('\r\n\r\n').split(`--${multi[1]}`).slice(1, -1), at);
  const snippet = bytes.toString('utf8').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 150).replace(/&(?!\w+;)/g, '&amp;').replace(/'/g, '&#39;');
  mail.push({ id, threadId, labelIds, snippet, internalDate: String(at), payload: { mimeType: type.split(';')[0], headers, body: { data: bytes.toString('base64url'), size: bytes.length } } });
}
{
  const HOUR = 3600_000;
  const ME = 'Sam Test <ligature.test@gmail.com>';
  const AVA = '"Chen, Ava" <ava.chen@example.com>';
  const m = (n, from, to, subject, body, hours, { html = false, labels = ['INBOX'], extra = '' } = {}) =>
    addMail(`m${n}`, `th${n}`, labels, `From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nMessage-ID: <m${n}@mail.example.com>\r\n${extra}Content-Type: text/${html ? 'html' : 'plain'}; charset="UTF-8"\r\n\r\n${body}`, Date.now() - hours * HOUR);
  m(1, AVA, ME, 'Re: Saturday', 'Six works for us. See https://example.com/map?a=1&b=2.\r\n\r\nAva\r\n\r\nOn Mon, Dec 28, 2026 at 9:00 AM Sam Test\r\n<ligature.test@gmail.com> wrote:\r\n> Dinner Saturday?', 2, { labels: ['INBOX', 'UNREAD'], extra: 'References: <root@mail.example.com>\r\n' });
  m(2, ME, AVA, 'Saturday', 'Dinner Saturday?', 30, { labels: ['SENT'] });
  m(3, AVA, ME, '=?UTF-8?B?Q2Fmw6kg4oCUIHBsYW5z?=', '<html><head><style>p{color:red}</style></head><body><p>Hi Sam,</p><p>It&rsquo;s <b>open</b> &amp; ready.<script>alert(1)</script></p><img src=x onerror=alert(2)></body></html>', 50, { html: true });
  m(4, 'Not Ava <not.ava.chen@example.com>', ME, 'A different person', 'You should not see this on Ava’s card.', 1);
  m(5, AVA, ME, '<b>Tags</b> in a subject', '<img src=x onerror=alert(3)> stays text', 60, { extra: 'Reply-To: ava.studio@example.com\r\n' });
  const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  addMail('m30', 'th30', ['INBOX'], [
    `From: ${AVA}`, `To: ${ME}, Ben Okafor <ben@example.com>`, 'Cc: "Fox, Dana" <dana@example.com>', 'Subject: Garden plan', 'Date: Tue, 29 Dec 2026 10:00:00 -0800', 'Message-ID: <m30@mail.example.com>', 'Content-Type: multipart/mixed; boundary="edge"', '',
    '--edge', 'Content-Type: text/html; charset="UTF-8"', '', '<h1 style="color:#a03">Garden</h1><p>The plan is attached.</p><img src="cid:logo" width="40" height="40"><img src="https://tracker.example.com/p.gif"><script>parent.document.title="pwned"</script><img src=x onerror="parent.document.title=1"><a href="https://example.com/">Map</a>',
    '--edge', 'Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-ID: <logo>', '', PIXEL,
    '--edge', 'Content-Type: application/pdf', 'Content-Transfer-Encoding: base64', "Content-Disposition: attachment; filename*=UTF-8''Caf%C3%A9%20plan.pdf", '', Buffer.from('%PDF-1.4 plan').toString('base64'),
    '--edge--'].join('\r\n'), Date.now() - 4 * HOUR);
  for (let i = 6; i < 22; i++) m(i, AVA, ME, `Older note ${i}`, `Note ${i}`, 100 + i * 10);
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const path = url.pathname;
    const body = await readBody(req);
    console.log(req.method, path + url.search.slice(0, 80));

    // ---- OAuth
    if (path === '/auth') {
      const back = new URL(url.searchParams.get('redirect_uri'));
      for (const sc of (url.searchParams.get('scope') ?? '').split(' ')) if (sc) granted.add(sc);
      back.searchParams.set('code', 'mock-code');
      back.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (path === '/token') {
      const f = new URLSearchParams(body);
      if (f.get('client_secret') !== 'mock-secret') return send(res, 401, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        if (!f.get('code_verifier')) return send(res, 400, { error: 'invalid_request', error_description: 'missing verifier' });
        return send(res, 200, { access_token: `at-${signingIn}-${Date.now()}`, refresh_token: `rt-${signingIn}`, expires_in: 3600, scope: [...granted].join(' '), id_token: idToken() });
      }
      if (f.get('grant_type') === 'refresh_token') return send(res, 200, { access_token: `at-${f.get('refresh_token').slice(3)}-${Date.now()}`, expires_in: 3600, scope: [...granted].join(' ') });
      return send(res, 400, { error: 'unsupported_grant_type' });
    }

    if (path === '/revoke') {
      const ok = /^rt-/.test(new URLSearchParams(body).get('token'));
      return send(res, ok ? 200 : 400, ok ? {} : { error: 'invalid_token' });
    }

    // ---- a stand-in for OpenStreetMap’s geocoder: Portland, Oregon places, made up but stable
    if (path === '/geo/search') {
      const q = Object.fromEntries(url.searchParams);
      const text = [q.q, q.street, q.city, q.state, q.postalcode].filter(Boolean).join(' ').toLowerCase();
      if (/nowhere/.test(text)) return send(res, 200, []);
      // Like the real thing, a street with its ZIP or apartment often finds nothing.
      if (q.street && (q.postalcode || /apt|suite|#/i.test(q.street))) return send(res, 200, []);
      let h = 0;
      for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      const hoods = { sellwood: [45.4638, -122.653], hawthorne: [45.512, -122.625], alberta: [45.559, -122.644] };
      const hood = Object.entries(hoods).find(([n]) => text.includes(n));
      const [lat, lng] = q.street || (q.q && /\d/.test(q.q))
        ? [45.52 + ((h % 1000) / 1000 - 0.5) * 0.16, -122.66 + (((h >> 10) % 1000) / 1000 - 0.5) * 0.2]
        : hood ? hood[1] : /boston/.test(text) ? [42.3601, -71.0589] : [45.5152, -122.6784];
      geoCalls++;
      return send(res, 200, [{ lat: String(lat), lon: String(lng), display_name: text }]);
    }
    if (path === '/_mock/geocalls') return send(res, 200, { calls: geoCalls });

    // ---- AI services
    if (path === '/v1/models') {
      const claude = Boolean(req.headers['anthropic-version']);
      return send(res, 200, { has_more: false, data: (claude ? ['claude-haiku-5-5', 'claude-sonnet-5-6'] : ['gpt-6-luna', 'gpt-6']).map((id, i) => ({ id, type: 'model', display_name: id, created: i, created_at: '2026-01-01T00:00:00Z' })) });
    }
    if (path === '/v1/messages') {
      const b = JSON.parse(body);
      console.log('  model', b.model);
      return send(res, 200, { id: 'msg_mock', type: 'message', role: 'assistant', model: b.model, stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(readNote(b.messages[0].content)) }] });
    }
    if (path === '/v1/chat/completions') {
      const b = JSON.parse(body);
      console.log('  model', b.model);
      return send(res, 200, { id: 'mock', model: b.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(readNote(b.messages[1].content)) } }] });
    }

    // ---- test hooks (?as=SUB for an account other than the first)
    use(/^Bearer at-(.+)-\d+$/.exec(req.headers.authorization ?? '')?.[1] ?? url.searchParams.get('as') ?? 'mock-sub-1');
    if (path === '/_mock/account') {
      signingIn = JSON.parse(body).sub;
      return send(res, 200, { ok: true });
    }
    if (path.startsWith('/_mock/edit/')) {
      const p = people.get(`people/${path.split('/').pop()}`);
      p.names[0].familyName += '!';
      put(p);
      return send(res, 200, pub(p));
    }
    if (path === '/_mock/merge') {
      const { from, into } = JSON.parse(body);
      const a = people.get(from);
      const b = people.get(into);
      b.clientData = [...(b.clientData ?? []), ...(a.clientData ?? [])];
      b.phoneNumbers = [...b.phoneNumbers, ...a.phoneNumbers];
      put(b);
      a.metadata = { deleted: true };
      put(a);
      return send(res, 200, { ok: true });
    }
    // { id, patch }: set any of someone’s fields, as if edited in Google.
    if (path === '/_mock/patch') {
      const { id, patch } = JSON.parse(body);
      return send(res, 200, pub(put(Object.assign(people.get(id), patch))));
    }
    // { after, times }: answer “too many requests” to that many changes, once `after` have gone through.
    if (path === '/_mock/busy') {
      busy = JSON.parse(body);
      return send(res, 200, busy);
    }
    if (path === '/_mock/state') return send(res, 200, [...people.values()].map(pub));
    if (path === '/_mock/sent') return send(res, 200, sent);
    if (path === '/_mock/revoke-gmail') {
      granted.delete('https://www.googleapis.com/auth/gmail.send');
      return send(res, 200, { ok: true });
    }

    if (path === '/_mock/revoke-gmail-read') {
      granted.delete('https://www.googleapis.com/auth/gmail.readonly');
      return send(res, 200, { ok: true });
    }

    // ---- People API
    if (busy.times && path.startsWith('/v1/') && req.method !== 'GET') {
      if (busy.after) busy.after--;
      else {
        busy.times--;
        return send(res, 429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded.' } });
      }
    }
    if (!authed(req)) return send(res, 401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'bad token' } });
    if (path === '/gmail/v1/users/me/profile') return send(res, 200, { emailAddress: 'ligature.test@gmail.com' });
    if (path === '/gmail/v1/users/me/messages/send' || path === '/upload/gmail/v1/users/me/messages/send') {
      if (!granted.has('https://www.googleapis.com/auth/gmail.send')) {
        return send(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Request had insufficient authentication scopes.' } });
      }
      const edge = /boundary="([^"]+)"/.exec(req.headers['content-type'])?.[1];
      const upload = edge && body.split(`--${edge}`).slice(1, 3).map((x) => x.slice(x.indexOf('\r\n\r\n') + 4, -2));
      const raw = upload ? upload[1] : Buffer.from(JSON.parse(body).raw, 'base64url').toString('latin1');
      sent.push(raw);
      const threadId = JSON.parse(upload ? upload[0] : body).threadId ?? `t-${sent.length}`;
      addMail(`msg-${sent.length}`, threadId, ['SENT'], raw, Date.now());
      return send(res, 200, { id: `msg-${sent.length}`, threadId });
    }
    if (path.startsWith('/gmail/v1/users/me/messages')) {
      if (!granted.has('https://www.googleapis.com/auth/gmail.readonly')) {
        return send(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Request had insufficient authentication scopes.' } });
      }
      const id = path.split('/')[6];
      const file = path.split('/')[8];
      if (file) return send(res, 200, { size: 1, data: files.get(decodeURIComponent(file)) });
      if (id) {
        const m = mail.find((x) => x.id === id);
        if (!m) return send(res, 404, { error: { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.' } });
        if (url.searchParams.get('format') !== 'metadata') return send(res, 200, m);
        const want = url.searchParams.getAll('metadataHeaders').map((x) => x.toLowerCase());
        return send(res, 200, { ...m, payload: { mimeType: m.payload.mimeType, headers: m.payload.headers.filter((x) => want.includes(x.name.toLowerCase())) } });
      }
      // Like Gmail, matches part of an address too.
      const terms = [...(url.searchParams.get('q') ?? '').matchAll(/\b(from|to|cc|bcc):(\S+?)(?=[\s}])/g)].map((x) => [x[1], x[2].toLowerCase()]);
      // Plain words outside any {…} or operator must all be in the subject or preview.
      const words = (url.searchParams.get('q') ?? '').replace(/\{[^}]*\}/g, '').toLowerCase().split(/\s+/).filter((w) => w && !w.includes(':'));
      const all = (m) => `${m.snippet} ${m.payload.headers.map((x) => x.value).join(' ')}`.toLowerCase();
      const hits = mail
        .filter((m) => words.every((w) => all(m).includes(w)))
        .filter((m) => !terms.length || terms.some(([f, a]) => m.payload.headers.some((x) => x.name.toLowerCase() === f && x.value.toLowerCase().includes(a))))
        .sort((a, b) => b.internalDate - a.internalDate);
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      const max = Number(url.searchParams.get('maxResults') ?? 100);
      return send(res, 200, { messages: hits.slice(from, from + max).map(({ id, threadId }) => ({ id, threadId })), ...(hits.length > from + max ? { nextPageToken: String(from + max) } : {}), resultSizeEstimate: hits.length });
    }
    if (path === '/v1/people/me') return send(res, 200, { resourceName: 'people/1234', etag: 'x', emailAddresses: [{ value: 'ligature.test@gmail.com' }] });
    // ---- contact groups (labels)
    const membersOf = (id) => [...people.values()].filter((p) => !p.metadata?.deleted && (p.memberships ?? []).some((m) => m.contactGroupMembership?.contactGroupResourceName === id));
    const withCount = (g) => ({ ...g, memberCount: membersOf(g.resourceName).length });
    const notFound = () => send(res, 404, { error: { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.' } });
    if (path === '/v1/contactGroups' && req.method === 'GET') return send(res, 200, { contactGroups: groups.map(withCount) });
    if (path === '/v1/contactGroups' && req.method === 'POST') {
      const name = JSON.parse(body).contactGroup.name.trim();
      if (groups.some((g) => (g.formattedName || g.name).toLowerCase() === name.toLowerCase())) {
        return send(res, 409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'Contact group name already exists' } });
      }
      const g = { resourceName: `contactGroups/g${nextId++}`, etag: `ge${version++}`, groupType: 'USER_CONTACT_GROUP', name, formattedName: name };
      groups.push(g);
      return send(res, 200, withCount(g));
    }
    const gm = path.match(/^\/v1\/(contactGroups\/[\w]+)(\/members:modify)?$/);
    if (gm) {
      const g = groups.find((x) => x.resourceName === gm[1]);
      if (!g) return notFound();
      const memberOf = (p, id) => (p.memberships ?? []).some((m) => m.contactGroupMembership?.contactGroupResourceName === id);
      if (gm[2]) {
        const { resourceNamesToAdd = [], resourceNamesToRemove = [] } = JSON.parse(body);
        const missing = [];
        for (const n of resourceNamesToAdd) {
          const p = people.get(n);
          if (!p || p.metadata?.deleted) { missing.push(n); continue; }
          if (!memberOf(p, g.resourceName)) { p.memberships = [...(p.memberships ?? []), { contactGroupMembership: { contactGroupResourceName: g.resourceName } }]; put(p); }
        }
        for (const n of resourceNamesToRemove) {
          const p = people.get(n);
          if (!p || p.metadata?.deleted) { missing.push(n); continue; }
          if (memberOf(p, g.resourceName)) { p.memberships = p.memberships.filter((m) => m.contactGroupMembership?.contactGroupResourceName !== g.resourceName); put(p); }
        }
        return send(res, 200, missing.length ? { notFoundResourceNames: missing } : {});
      }
      if (req.method === 'GET') {
        const max = Number(url.searchParams.get('maxMembers') || 0);
        return send(res, 200, { ...withCount(g), etag: g.etag ?? 'ge0', memberResourceNames: max ? membersOf(g.resourceName).slice(0, max).map((p) => p.resourceName) : undefined });
      }
      if (g.groupType === 'SYSTEM_CONTACT_GROUP') return send(res, 400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Cannot modify system contact group' } });
      if (req.method === 'PUT') {
        const { contactGroup } = JSON.parse(body);
        if ((contactGroup.etag ?? '') !== (g.etag ?? 'ge0')) return send(res, 400, { error: { code: 400, status: 'FAILED_PRECONDITION', message: 'Request contactGroup.etag is different than the current contactGroup.etag.' } });
        g.name = g.formattedName = contactGroup.name.trim();
        g.etag = `ge${version++}`;
        return send(res, 200, withCount(g));
      }
      if (req.method === 'DELETE') {
        for (const p of membersOf(g.resourceName)) { p.memberships = p.memberships.filter((m) => m.contactGroupMembership?.contactGroupResourceName !== g.resourceName); put(p); }
        groups.splice(groups.indexOf(g), 1);
        return send(res, 200, {});
      }
    }
    if (path === '/v1/people/me/connections') {
      const st = url.searchParams.get('syncToken');
      const since = st ? Number(st.slice(1)) : 0;
      const list = [...people.values()].filter((p) => (st ? p._v >= since : !p.metadata?.deleted));
      return send(res, 200, { connections: list.map((p) => only(pub(p), url)), nextSyncToken: `v${version}`, totalItems: list.length });
    }
    if (path === '/v1/people:createContact') {
      const p = JSON.parse(body);
      p.resourceName = `people/c${nextId++}`;
      return send(res, 200, only(pub(put(p)), url));
    }
    if (path === '/v1/people:batchGet') {
      const names = url.searchParams.getAll('resourceNames');
      return send(res, 200, { responses: names.map((n) => {
        const p = people.get(n);
        // Like Google, the etag depends on which fields you ask for: only the full set
        // (what sync and edits use) gives the etag Ligature has stored.
        const full = (url.searchParams.get('personFields') || '').split(',').length > 5;
        const etag = full ? p?.etag : `${p?.etag}-partial`;
        return p && !p.metadata?.deleted ? { requestedResourceName: n, person: { ...only(pub(p), url), etag } } : { requestedResourceName: n, status: { code: 5 } };
      }) });
    }
    if (path === '/v1/people:batchDeleteContacts') {
      for (const n of JSON.parse(body).resourceNames) {
        const p = people.get(n);
        if (p) { p.metadata = { deleted: true }; put(p); }
      }
      return send(res, 200, {});
    }
    const ph = path.match(/^\/v1\/(people\/c\d+):(updateContactPhoto|deleteContactPhoto)$/);
    if (ph) {
      const p = people.get(ph[1]);
      if (!p) return send(res, 404, { error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      p.photos = ph[2] === 'updateContactPhoto'
        ? [{ url: `data:image/jpeg;base64,${JSON.parse(body).photoBytes}`, metadata: { primary: true } }]
        : [{ url: '', default: true }];
      return send(res, 200, { person: pub(put(p)) });
    }
    const m = path.match(/^\/v1\/(people\/c\d+)(:updateContact)?$/);
    if (m) {
      const p = people.get(m[1]);
      if (!p || p.metadata?.deleted) return send(res, 404, { error: { code: 404, status: 'NOT_FOUND', message: 'Not found' } });
      if (!m[2]) return send(res, 200, only(pub(p), url));
      const patch = JSON.parse(body);
      if (patch.etag !== p.etag) {
        return send(res, 400, {
          error: { code: 400, status: 'FAILED_PRECONDITION', message: 'Request person.etag is different than the current person.etag. Clear local cache and get the latest person.' },
        });
      }
      for (const f of url.searchParams.get('updatePersonFields').split(',')) p[f] = patch[f];
      return send(res, 200, only(pub(put(p)), url));
    }
    send(res, 404, { error: { code: 404, message: `mock: no route ${path}` } });
  })
  .listen(PORT, () => console.log(`mock google on :${PORT}`));
