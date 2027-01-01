// Demo mode: made-up contacts that live only in this tab. Every API call is answered here, so
// nothing reaches the server or Google. The same people as the iOS demo, around Portland.

const KEY = 'ligature-demo';

export function demoOn() {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setDemo(on) {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* per-browser convenience only */
  }
}

const ACCOUNT = 'demo';
const PEOPLE = [
  ['Zoe', 'Abernathy', '', '', ['contactGroups/family']],
  ['Jonah', 'Albrecht', 'Albrecht Design', 'Founder', ['contactGroups/book']],
  ['Rosa', 'Alvarez', '', '', ['contactGroups/neighbors', 'contactGroups/starred']],
  ['Will', 'Ashby', 'Ashby Insurance', 'Agent', []],
  ['Marco', 'Bellini', 'Trattoria Bellini', 'Owner', ['contactGroups/book']],
  ['Eli', 'Brandt', 'Brandt Legal', 'Attorney', []],
  ['Imani', 'Brooks', 'Lincoln Elementary', 'Teacher', ['contactGroups/neighbors']],
  ['Ava', 'Chen', 'Northwind Studio', 'Design Lead', ['contactGroups/work', 'contactGroups/starred']],
  ['Yusuf', 'Demir', 'Demir Imports', '', []],
  ['Aaron', 'Diaz', 'Diaz & Co.', '', ['contactGroups/work']],
  ['Paul', 'Dubois', 'Atelier M', 'Chef', []],
  ['Wren', 'Ellis', 'Fieldwork', 'Producer', ['contactGroups/work']],
  ['Isaac', 'Feld', 'Feld Physical Therapy', '', []],
  ['Noah', 'Fischer', 'Fischer Dental', 'Dentist', []],
  ['Olivia', 'Grant', 'Grant Realty', '', ['contactGroups/neighbors']],
  ['Nadia', 'Haddad', '', '', ['contactGroups/book']],
  ['Devon', 'Hale', 'Hale Builders', '', []],
  ['Quinn', 'Harper', 'Harper Coaching', 'Coach', []],
  ['Zane', 'Holloway', 'Holloway Cycles', '', ['contactGroups/neighbors']],
  ['Dana', 'Kim', '', '', ['contactGroups/family']],
  ['Lena', 'Kowalski', '', '', ['contactGroups/family']],
  ['Uma', 'Krishnan', 'Harbor Health', '', []],
  ['Sofia', 'Lindqvist', 'Nordic Supply', '', []],
  ['Theo', 'Marsh', 'Marsh Woodworks', 'Carpenter', []],
];
// Photos for most people, bundled so the demo still makes no network calls (Unsplash, free to use).
// Colors and emoji for some lists, so the demo shows them.
const DEMO_STYLES = [
  { id: 'contactGroups/starred', color: 'yellow', emoji: '⭐' },
  { id: 'contactGroups/book', color: 'purple', emoji: '📚' },
  { id: 'contactGroups/neighbors', color: 'green', emoji: '🏠' },
  { id: 'contactGroups/work', color: 'blue' },
];
const PHOTOS = new Set(['zoe', 'jonah', 'rosa', 'marco', 'eli', 'imani', 'ava', 'aaron', 'paul', 'wren', 'noah', 'olivia', 'nadia', 'zane', 'lena', 'uma', 'sofia']);
const STREETS = ['SE Belmont St', 'NE Alberta St', 'SE Division St', 'N Mississippi Ave', 'NW 23rd Ave', 'SE Hawthorne Blvd', 'NE Fremont St', 'SW Vista Ave'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

let D = null; // the demo’s data, made on first use

function seed() {
  const groups = [
    { id: 'contactGroups/starred', name: 'Favorites', system: true },
    { id: 'contactGroups/book', name: 'Book Club', system: false },
    { id: 'contactGroups/family', name: 'Family', system: true },
    { id: 'contactGroups/neighbors', name: 'Neighbors', system: false },
    { id: 'contactGroups/work', name: 'Work', system: false },
  ];
  const fields = [
    { id: 'say', label: 'Pronunciation', type: 'text', key: 'pronunciation' },
    { id: 'met', label: 'How we met', type: 'text' },
    { id: 'follow', label: 'Follow up', type: 'date' },
    { id: 'interests', label: 'Interests', type: 'text' },
    { id: 'hood', label: 'Neighborhood', type: 'text', key: 'neighborhood' },
    { id: 'notes', label: 'Private notes', type: 'longtext' },
    { id: 'signal', label: 'On Signal', type: 'checkbox', key: 'signal' },
    { id: 'signalUser', label: 'Signal username', type: 'text', key: 'signal_username' },
    { id: 'seen', label: 'Last seen', type: 'date', key: 'last_seen' },
    { id: 'seenAt', label: 'Last seen at', type: 'text', key: 'last_seen_at' },
    { id: 'gate', label: 'Gate code', type: 'text', accountId: ACCOUNT, listId: 'contactGroups/neighbors', listName: 'Neighbors' },
  ].map((f, i) => ({ key: null, accountId: null, listId: null, listName: null, ...f, position: i }));
  const hoods = ['Buckman', 'Concordia', 'Richmond', 'Boise', 'Nob Hill', 'Sunnyside', 'Sabin', 'Goose Hollow'];

  const contacts = PEOPLE.map(([first, last, org, title, lists], i) => {
    const email = `${first.toLowerCase()}.${last.toLowerCase()}@example.com`;
    const phones = [{ value: `(503) 555-01${String(i + 10).padStart(2, '0')}`, label: 'mobile' }];
    const emails = [{ value: email, label: 'home' }];
    if (org) {
      phones.push({ value: '(971) 555-0188', label: 'work' });
      emails.push({ value: `${first.toLowerCase()}@${last.toLowerCase()}.example.com`, label: 'work' });
    }
    const month = (i * 5) % 12;
    const day = ((i * 7) % 27) + 1;
    const values = {};
    if (i % 3 === 0) values.met = ['Design Week', 'Neighbors', 'College', 'Book club'][i % 4];
    if (i % 4 === 1) values.signal = '1';
    if (i % 2 === 0) values.hood = hoods[i % hoods.length];
    if (i === 4) values.say = 'mar-KOH bel-LEE-nee';
    if (i === 7) Object.assign(values, { follow: '2026-11-02', interests: 'Ceramics, trail running' });
    if (lists.includes('contactGroups/neighbors')) values.gate = String(1200 + i * 37);
    return {
      id: `demo-${i}`,
      etag: `demo-${i}-1`,
      draft: i === 4,
      fields: values,
      card: {
        givenName: first,
        familyName: last,
        displayName: `${first} ${last}`,
        organization: org,
        title,
        phones,
        emails,
        urls: [],
        addresses: [
          address('home', `${100 + ((i * 131) % 4800)} ${STREETS[i % STREETS.length]}`, 'Portland', 'OR', `972${String(10 + (i % 30)).padStart(2, '0')}`),
          // Some with a company have a work address too.
          ...(org && i % 3 === 1 ? [address('work', `${200 + i * 7} SW Morrison St`, 'Portland', 'OR', '97204')] : []),
        ],
        relations: [],
        events: [],
        birthday: i % 5 === 3 ? '' : `${MONTHS[month]} ${day}, ${1970 + ((i * 3) % 30)}`,
        birthdayKey: i % 5 === 3 ? '' : `${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        notes: i % 4 === 2 ? 'Kids go to Lincoln.' : '',
        modifiedAt: new Date(Date.now() - ((i * 7919) % 400) * 86400000).toISOString(),
        photoUrl: PHOTOS.has(first.toLowerCase()) ? `/demo/${first.toLowerCase()}.jpg` : '',
        groups: ['contactGroups/myContacts', ...lists],
      },
    };
  });
  D = {
    groups,
    fields,
    contacts,
    archived: [],
    // Zoe and Rosa show as one; Eli is Zoe’s son, shown on his own.
    relationships: [
      { id: 'demo-r1', a: 'demo-0', b: 'demo-2', kind: 'spouse', label: '', combined: true },
      { id: 'demo-r2', a: 'demo-0', b: 'demo-5', kind: 'parent', label: '', combined: false },
    ],
    pins: [{ id: 'demo-pin', label: 'Washington Park', address: 'Washington Park, Portland, OR', lat: 45.51, lng: -122.716 }],
    reminders: [
      { id: 'demo-rem', contactId: 'demo-0', at: soon(2, 9), note: 'Ask how the move went', done: false },
      { id: 'demo-rem2', contactId: 'demo-3', at: soon(0, -1), note: 'Send the book club pick', done: false },
      { id: 'demo-rem3', contactId: 'demo-7', at: soon(1, 18), note: '', done: false },
      { id: 'demo-rem4', contactId: 'demo-11', at: soon(16, 10), note: 'Birthday dinner: book a table', done: false },
    ],
    prefs: {
      pinnedLists: ['contactGroups/starred', 'contactGroups/book', 'contactGroups/neighbors', 'contactGroups/work'].map((id) => ({ accountId: ACCOUNT, id })),
      listStyles: DEMO_STYLES.map((x) => ({ accountId: ACCOUNT, ...x })),
    },
    syncedAt: Date.now(),
    n: 0,
  };
}

// Demo reminders, relative to today: `days` out at `hour` (or `hour` hours ago when negative).
function soon(days, hour) {
  if (hour < 0) return Date.now() + hour * 3600000;
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

function address(label, street, city, region, postalCode, country = '') {
  const line2 = [[city, region].filter(Boolean).join(', '), postalCode].filter(Boolean).join(' ');
  return { label, street, city, region, postalCode, country, value: [street, line2, country].filter(Boolean).join('\n') };
}

// ---------------------------------------------------------------- shapes the server returns

const copy = (x) => structuredClone(x);
const uid = () => `demo-${Date.now().toString(36)}-${++D.n}`;
const fieldDef = (id) => D.fields.find((f) => f.id === id);

function search(c) {
  const card = c.card;
  const labeled = (l) => l.flatMap((x) => [x.value, x.label]);
  const own = Object.entries(c.fields).map(([id, v]) => {
    const f = fieldDef(id);
    if (!f) return '';
    if (f.listId && !card.groups.includes(f.listId)) return '';
    return f.type === 'checkbox' ? (v === '1' ? f.label : '') : v; // only a yes is searchable
  });
  return [
    card.givenName, card.familyName, card.displayName, card.organization, card.title,
    ...labeled(card.phones), ...card.phones.map((p) => p.value.replace(/\D/g, '')),
    ...labeled(card.emails), ...labeled(card.urls), ...card.addresses.flatMap((a) => [a.value, a.label]),
    card.birthday, card.notes, ...own,
  ].filter(Boolean).join(' ').replace(/\s+/g, ' ').toLowerCase();
}

function row(c) {
  const card = c.card;
  const a = card.addresses[0];
  const mobile = card.phones.find((p) => /mobile|cell|iphone/i.test(p.label)) ?? card.phones[0];
  const home = card.addresses.findIndex((x) => x.label.trim().toLowerCase() === 'home');
  return {
    id: c.id,
    accountId: ACCOUNT,
    givenName: card.givenName,
    familyName: card.familyName,
    displayName: card.displayName,
    organization: card.organization,
    title: card.title,
    email: card.emails[0]?.value ?? '',
    phone: mobile?.value ?? '',
    address: a?.value.replace(/\s*\n\s*/g, ', ') ?? '',
    addressParts:
      a && (a.city || a.region || a.postalCode || a.country)
        ? { street: a.street, city: a.city, rest: [a.region, a.postalCode].filter(Boolean).join(' '), country: a.country, hood: home <= 0 }
        : null,
    birthday: card.birthday,
    birthdayKey: card.birthdayKey,
    notes: card.notes.slice(0, 300),
    photoUrl: card.photoUrl,
    search: search(c),
    groups: card.groups,
    fields: copy(c.fields),
    // Some added after connecting; the rest were already there.
    created: c.card.modifiedAt && Number(c.id.replace(/\D/g, '')) % 3 === 0 ? new Date(Date.parse(c.card.modifiedAt) - 30 * 86400000).toISOString() : '',
    modified: c.card.modifiedAt ?? '',
    ...(c.draft ? { draft: true } : {}),
    ...(c.archivedAt ? { archivedAt: c.archivedAt } : {}),
  };
}

function payload(c) {
  return copy({
    id: c.id,
    etag: c.etag,
    archived: c.archivedAt ? { at: c.archivedAt, groups: c.card.groups } : undefined,
    draft: Boolean(c.draft),
    card: c.card,
    fields: c.fields,
    search: search(c),
    linked: true,
    account: { id: ACCOUNT, provider: 'google', providerName: 'Google', label: 'Google' },
    syncedAt: D.syncedAt,
    pronunciation: c.pronunciation ?? null,
    lastEdit: c.edits?.length && !c.archivedAt ? { id: c.edits.at(-1).id, at: c.edits.at(-1).at, what: c.edits.at(-1).what } : null,
  });
}

function session() {
  return copy({
    configured: true,
    demo: true,
    user: { id: 'demo', name: 'Demo', prefs: D.prefs },
    accounts: [{ id: ACCOUNT, provider: 'google', providerName: 'Google', label: 'Google', canEmail: true, canReadEmail: true, lastSyncedAt: D.syncedAt, groups: sortLists(D.groups) }],
    fields: D.fields,
    messages: 'on',
  });
}

function sortLists(groups) {
  const starred = (g) => (g.id === 'contactGroups/starred' ? 0 : 1);
  return [...groups].sort((a, b) => starred(a) - starred(b) || a.name.localeCompare(b.name));
}

// Around Portland, Oregon: most at a street address, a few only by neighborhood or city.
function mapPoints() {
  const points = [];
  D.contacts.forEach((c, i) => {
    if (!c.card.addresses.length || i % 7 === 6) return;
    const text = c.card.addresses[0].value.replace(/\s*\n\s*/g, ', ');
    if (i % 5 === 4) points.push({ id: c.id, label: 'home', precision: 'neighborhood', lat: 45.4638, lng: -122.653, text: 'Sellwood, Portland, OR' });
    else if (i % 9 === 8) points.push({ id: c.id, label: 'home', precision: 'city', lat: 45.5152, lng: -122.6784, text: 'Portland, OR' });
    else {
      const lat = 45.52 + (((i * 37) % 23) / 23) * 0.16 - 0.08;
      const lng = -122.66 + (((i * 53) % 29) / 29) * 0.2 - 0.1;
      points.push({ id: c.id, label: 'home', precision: 'address', lat, lng, text });
    }
    // Work addresses, downtown.
    c.card.addresses.slice(1).forEach((a, k) => {
      points.push({ id: c.id, label: a.label || 'other', precision: 'address', lat: 45.5189 + k * 0.002, lng: -122.6795 + (i % 5) * 0.002, text: a.value.replace(/\s*\n\s*/g, ', ') });
    });
  });
  return points;
}

// ---------------------------------------------------------------- requests

class DemoError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = { error: message, code };
  }
}

function find(id, { archived = false } = {}) {
  const c = D.contacts.find((x) => x.id === id && Boolean(x.archivedAt) === archived);
  if (!c) throw new DemoError(404, 'Contact not found.');
  return c;
}

function touch(c) {
  c.etag = `${c.id}-${uid()}`;
  c.card.displayName = [c.card.givenName, c.card.familyName].filter(Boolean).join(' ') || c.card.organization;
}

function applyEdit(c, edit = {}) {
  for (const k of ['givenName', 'familyName', 'organization', 'title', 'notes']) if (typeof edit[k] === 'string') c.card[k] = edit[k];
  for (const k of ['phones', 'emails', 'urls']) if (Array.isArray(edit[k])) c.card[k] = edit[k].filter((x) => x.value?.trim());
  if (Array.isArray(edit.addresses)) {
    c.card.addresses = edit.addresses.map((a) => address(a.label ?? '', a.street ?? '', a.city ?? '', a.region ?? '', a.postalCode ?? '', a.country ?? ''));
  }
  touch(c);
}

const PARTS = [['Name', 'givenName', 'familyName'], ['Company and title', 'organization', 'title'], ['Phone', 'phones'], ['Email', 'emails'], ['Links', 'urls'], ['Address', 'addresses'], ['Notes', 'notes'], ['Photo', 'photoUrl']];

/** Make an edit so that it can be undone, as the server does. */
function undoably(c, change) {
  const was = copy({ card: c.card, fields: c.fields });
  change();
  const diff = (a, b) => JSON.stringify(a ?? '') !== JSON.stringify(b ?? '');
  const own = D.fields.filter((f) => diff(was.fields[f.id], c.fields[f.id])).map((f) => f.label);
  const what = [...PARTS.filter(([, ...keys]) => keys.some((k) => diff(was.card[k], c.card[k]))).map(([label]) => label), ...own];
  if (!what.length) return;
  c.edits ??= [];
  const last = c.edits.at(-1);
  // Typing in one field is one edit; so are details and a photo saved together.
  const typing = last && own.length === what.length && String(last.what) === String(what) && Date.now() - last.at < 60_000;
  const photo = last && String(what) === 'Photo' && !last.what.includes('Photo') && Date.now() - last.at < 15_000;
  if (typing || photo) Object.assign(last, { at: Date.now(), what: photo ? [...last.what, 'Photo'] : what });
  else c.edits.push({ id: uid(), at: Date.now(), what, was });
}

const live = () => D.contacts.filter((c) => !c.archivedAt);

/** Answers one API call the way the server would, from the demo’s data. */
export async function demoApi(path, { method = 'GET', body } = {}) {
  if (!D) seed();
  const [route, query = ''] = path.split('?');
  const q = new URLSearchParams(query);
  const parts = route.split('/').filter(Boolean).map(decodeURIComponent);
  const [top, id, sub] = parts;
  const b = body ?? {};

  switch (`${method} ${top}`) {
    case 'GET session':
      return session();
    case 'POST sync':
      D.syncedAt = Date.now();
      return { results: [{ accountId: ACCOUNT }] };
    case 'POST auth':
      return { ok: true };
    case 'PUT prefs':
      D.prefs = copy(b.prefs ?? {});
      return { ok: true };
    case 'PATCH prefs':
      Object.assign(D.prefs, copy(b.set ?? {}));
      return { ok: true, prefs: copy(D.prefs) };
    case 'GET archive':
      return { contacts: D.contacts.filter((c) => c.archivedAt).map(row) };
    case 'POST archive': {
      const ids = b.ids ?? [];
      const done = [];
      for (const c of D.contacts) {
        if (!ids.includes(c.id)) continue;
        if (b.action === 'archive' && !c.archivedAt) c.archivedAt = Date.now();
        else if (b.action === 'restore' && c.archivedAt) c.archivedAt = undefined;
        else if (b.action === 'forget' && c.archivedAt) c.forgotten = true;
        else continue;
        done.push(c.id);
      }
      if (b.action === 'forget') {
        D.contacts = D.contacts.filter((c) => !c.forgotten);
        D.relationships = D.relationships.filter((r) => !done.includes(r.a) && !done.includes(r.b));
      }
      return { done, skipped: [], missing: ids.filter((x) => !done.includes(x)) };
    }
    case 'GET contacts':
      if (id && sub === 'photo') {
        const c = find(id);
        if (!c.card.photoUrl) throw new DemoError(404, 'This contact has no photo.', 'no_photo');
        return c.photoOriginal ?? { image: c.card.photoUrl, crop: null };
      }
      if (id) return payload(D.contacts.find((x) => x.id === id) ?? find(id));
      return { relationships: copy(D.relationships), contacts: live().map(row) };
    case 'POST contacts': {
      if (id === 'lookup') {
        return {
          contacts: live()
            .filter((c) => b.ids?.includes(c.id))
            .map((c) => ({ ...row(c), phones: copy(c.card.phones), emails: copy(c.card.emails) })),
        };
      }
      if (id === 'parse') {
        // A simple stand-in for the server’s reading: one person per line.
        const people = String(b.text ?? '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => {
            const emails = l.match(/[^\s,;<>()]+@[^\s,;<>()]+\.[a-z]{2,}/gi) ?? [];
            const phones = (l.match(/\+?\d[\d\s().-]{6,}\d/g) ?? []).map((x) => x.trim());
            const name = l.replace(/[^\s,;<>()]+@[^\s,;<>()]+/g, ' ').replace(/\+?\d[\d\s().-]{6,}\d/g, ' ').replace(/[<>(),;"]/g, ' ').trim().split(/\s+/).filter(Boolean);
            const matches = live()
              .filter((c) => c.card.emails.some((e) => emails.some((x) => x.toLowerCase() === e.value.toLowerCase())))
              .map((c) => ({ id: c.id, reason: 'email' }));
            return { givenName: name[0] ?? '', familyName: name.slice(1).join(' '), organization: '', title: '', emails, phones, urls: [], notes: '', matches };
          });
        const fields = ['emails', 'phones'].filter((f) => people.some((p) => p[f].length));
        return { people, fields };
      }
      if (id === 'delete') {
        const deleted = live().filter((c) => b.ids?.includes(c.id)).map((c) => c.id);
        D.contacts = D.contacts.filter((c) => !deleted.includes(c.id));
        return { deleted, changed: [], missing: [] };
      }
      if (id === 'undo') {
        const c = live().find((x) => x.edits?.some((e) => e.id === b.id));
        if (!c) throw new DemoError(404, 'That edit is too old to undo.', 'gone');
        const [e] = c.edits.splice(c.edits.findIndex((x) => x.id === b.id));
        c.card = { ...e.was.card, groups: c.card.groups };
        c.fields = e.was.fields;
        delete c.photoOriginal;
        touch(c);
        return { contact: payload(c), kept: [] };
      }
      if (sub === 'demote' || sub === 'promote') {
        const c = find(id);
        c.draft = sub === 'demote';
        touch(c);
        return payload(c);
      }
      const e = b.edit ?? {};
      if (!e.givenName && !e.familyName && !e.organization) throw new DemoError(400, 'Add a name or a company.');
      const c = {
        id: uid(),
        draft: Boolean(b.draft),
        fields: {},
        card: { givenName: '', familyName: '', displayName: '', organization: '', title: '', phones: [], emails: [], urls: [], addresses: [], relations: [], events: [], birthday: '', birthdayKey: '', notes: '', photoUrl: '', groups: ['contactGroups/myContacts', ...(e.groups ?? []).filter((g) => D.groups.some((x) => x.id === g))] },
      };
      applyEdit(c, e);
      D.contacts.push(c);
      return payload(c);
    }
    case 'PATCH contacts': {
      const c = find(id);
      if (b.etag !== c.etag) throw new DemoError(409, 'This contact changed since you opened it. It’s been reloaded; make your edit again.', 'conflict');
      undoably(c, () => applyEdit(c, b.edit));
      return payload(c);
    }
    case 'PUT contacts': {
      const c = D.contacts.find((x) => x.id === id) ?? find(id);
      if (sub === 'pronunciation') {
        c.pronunciation = { type: b.type, seconds: b.seconds, at: Date.now(), url: `data:${b.type};base64,${b.audio}` };
        return payload(c);
      }
      if (sub === 'photo') {
        undoably(c, () => (c.card.photoUrl = b.image?.startsWith('data:') ? b.image : `data:image/jpeg;base64,${b.image}`));
        c.photoOriginal = b.original ? { image: b.original, crop: b.crop } : undefined;
        touch(c);
        return payload(c);
      }
      if (Object.keys(b.values ?? {}).some((k) => !fieldDef(k))) throw new DemoError(400, 'Unknown field.');
      undoably(c, () => {
        for (const [k, v] of Object.entries(b.values ?? {})) {
          if (String(v).trim()) c.fields[k] = String(v);
          else delete c.fields[k];
        }
      });
      return payload(c);
    }
    case 'DELETE contacts': {
      const c = find(id);
      if (sub === 'pronunciation') {
        delete c.pronunciation;
        return payload(c);
      }
      undoably(c, () => (c.card.photoUrl = ''));
      delete c.photoOriginal;
      touch(c);
      return payload(c);
    }
    case 'POST updates':
      return id === 'parse' ? readNote(String(b.text ?? ''), b.today) : applyUpdates(find(b.contactId), b.changes ?? []);
    case 'GET ai':
      return { provider: 'claude', services: [{ id: 'claude', name: 'Claude', ready: true, model: D.prefs.ai?.model?.claude ?? 'demo-small', models: [{ id: 'demo-small', name: 'Demo Small' }, { id: 'demo-large', name: 'Demo Large' }] }, { id: 'openai', name: 'OpenAI', ready: false, model: '', models: [] }] };
    case 'POST lists':
      return lists(b);
    case 'POST fields': {
      const label = String(b.label ?? '').trim();
      if (!label) throw new DemoError(400, 'Give the field a name.');
      const list = b.list ? { accountId: ACCOUNT, listId: b.list.listId, listName: D.groups.find((g) => g.id === b.list.listId)?.name ?? null } : {};
      const f = { id: uid(), label, type: b.type || 'text', position: D.fields.length, key: null, accountId: null, listId: null, listName: null, ...list };
      D.fields.push(f);
      return copy(f);
    }
    case 'PATCH fields': {
      const f = fieldDef(id);
      if (!f) throw new DemoError(404, 'Field not found.');
      if ((b.type !== undefined || b.list !== undefined) && f.key) throw new DemoError(400, 'This field is built in, so it’s on every contact and its type can’t change.');
      if (typeof b.label === 'string' && b.label.trim()) f.label = b.label.trim();
      if (typeof b.type === 'string') f.type = b.type;
      if (typeof b.position === 'number') f.position = b.position;
      if (b.list !== undefined) {
        f.accountId = b.list ? ACCOUNT : null;
        f.listId = b.list?.listId ?? null;
        f.listName = b.list ? D.groups.find((g) => g.id === b.list.listId)?.name ?? null : null;
      }
      D.fields.sort((x, y) => x.position - y.position);
      return { ok: true };
    }
    case 'DELETE fields': {
      const f = fieldDef(id);
      if (f?.key) throw new DemoError(400, 'This field is built in, so it can’t be deleted. You can hide its column.');
      D.fields = D.fields.filter((x) => x.id !== id);
      for (const c of D.contacts) delete c.fields[id];
      return { ok: true };
    }
    case 'GET relationships':
      return { relationships: copy(D.relationships) };
    case 'POST relationships': {
      const same = (r) => (r.a === b.a && r.b === b.b) || (r.a === b.b && r.b === b.a);
      const old = D.relationships.find(same);
      const r = { id: old?.id ?? uid(), a: b.a, b: b.b, kind: b.kind, label: b.kind === 'other' ? String(b.label ?? '').trim() : '', combined: Boolean(b.combined) };
      D.relationships = [...D.relationships.filter((x) => !same(x)), r];
      return { relationship: copy(r) };
    }
    case 'DELETE relationships':
      D.relationships = D.relationships.filter((r) => r.id !== id);
      return { ok: true };
    case 'GET map':
      return { points: mapPoints(), failed: [], pending: 0 };
    case 'POST map':
      return { points: mapPoints(), failed: [], pending: 0 };
    case 'GET reminders':
      return { reminders: copy(D.reminders).sort((x, y) => x.at - y.at) };
    case 'POST reminders': {
      if (!D.contacts.some((c) => c.id === b.contactId)) throw new DemoError(404, 'Contact not found.');
      const r = { id: uid(), contactId: b.contactId, at: Number(b.at), note: String(b.note ?? '').trim(), done: false };
      D.reminders.push(r);
      return { reminder: copy(r) };
    }
    case 'PATCH reminders': {
      const r = D.reminders.find((x) => x.id === id);
      if (!r) throw new DemoError(404, 'That reminder is gone.');
      if (b.at !== undefined) r.at = Number(b.at);
      if (b.note !== undefined) r.note = String(b.note).trim();
      if (b.done !== undefined) r.done = !!b.done;
      return { reminder: copy(r) };
    }
    case 'DELETE reminders':
      D.reminders = D.reminders.filter((x) => x.id !== id);
      return { ok: true };
    case 'GET pins':
      return { pins: copy(D.pins) };
    case 'POST pins': {
      const p = { id: uid(), label: String(b.label ?? '').trim() || 'Pin', address: b.address ?? '', lat: Number(b.lat), lng: Number(b.lng) };
      D.pins.push(p);
      return { pin: copy(p) };
    }
    case 'PATCH pins': {
      const p = D.pins.find((x) => x.id === id);
      if (!p) throw new DemoError(404, 'That pin is gone.');
      p.label = String(b.label ?? '').trim() || p.label;
      return { pin: copy(p) };
    }
    case 'DELETE pins':
      D.pins = D.pins.filter((x) => x.id !== id);
      return { ok: true };
    case 'GET places': {
      const text = (q.get('q') ?? '').trim();
      if (text.length < 3) throw new DemoError(400, 'Type a bit more of the address.');
      return { places: [{ name: text, address: `${text}, Portland, OR`, lat: 45.523, lng: -122.676 }] };
    }
    case 'GET messages': {
      if (id === 'inbox' && q.get('q')) return { connected: true, next: null, from: 0, errors: [], messages: [] };
      if (id === 'inbox') return copy({ connected: true, next: null, from: 0, errors: [], messages: live().filter((c) => c.card.emails.length).slice(0, 12).map((c, i) => ({ ...demoMail(c)[0], at: demoMail(c)[0].at - i * 9 * 3600_000, threadId: `${c.id}-t`, contacts: [c.id] })) });
      const c = find(q.get('contact'));
      const mail = demoMail(c);
      if (id === 'history') return copy({ connected: true, messages: mail.map(({ text, quoted, attachments, replyTo, url, ...m }) => m), next: null, errors: [] });
      const m = mail.find((x) => x.id === q.get('message'));
      if (!m) throw new DemoError(404, 'That email is no longer in Gmail.');
      return copy(m);
    }
    case 'GET chats': {
      if (id === 'inbox') {
        const people = live().filter((c) => c.card.phones.length).slice(0, 10);
        const rows = people.flatMap((c, i) => ['imessage', 'signal'].slice(0, i < 2 ? 2 : 1).flatMap((service) => {
          const m = demoChats(c).find((x) => x.service === service);
          const chat = `${c.id}-${service}`;
          return m ? [{ id: chat, service, group: false, name: '', count: 2, contacts: [c.id], target: `chat ${chat}`, unread: i === 1 && service === 'imessage' ? 1 : 0, message: { ...m, at: m.at - i * 7 * 3600_000 } }] : [];
        }));
        if (people.length > 2) rows.push({ id: 'dinner', service: 'signal', group: true, name: 'Dinner Crew', count: 6, contacts: people.slice(0, 3).map((c) => c.id), unread: 0, target: 'chat dinner', timer: { expires: 604_800, allowed: null }, message: demoGroup(people[0])[0] });
        rows.push(...(D.started ?? []));
        return copy({ connected: true, chats: rows, next: null, from: 0, services: [] });
      }
      if (id === 'search') {
        const words = q.get('q').toLowerCase().split(/\s+/);
        return { connected: true, chats: copy(live().filter((c) => c.card.phones.length).slice(0, 10).flatMap((c) => demoChats(c).filter((m) => words.every((w) => m.text.toLowerCase().includes(w))).map((m) => ({ id: `${c.id}-${m.service}`, service: m.service, group: false, name: '', count: 2, contacts: [c.id], unread: 0, target: `chat ${c.id}-${m.service}`, message: m })))) };
      }
      const c = find(q.get('contact'));
      const own = D.started?.find((g) => g.id === q.get('group'));
      if (id === 'group') return copy({ messages: own ? [own.message] : demoGroup(c) });
      return copy({ connected: true, messages: demoChats(c), groups: c.card.phones.length ? [{ id: 'dinner', service: 'signal', name: 'Dinner Crew', count: 6, target: 'chat dinner', timer: { expires: 604_800, allowed: null }, message: demoGroup(c)[0] }] : [], targets: demoTargets(c), services: [], next: null, from: 0 });
    }
    case 'POST chats': {
      if (id === 'start') {
        const m = { id: uid(), service: b.service, sender: '', direction: 'out', text: b.text, attachments: [], at: Date.now(), status: 'sent', ...DEMO_CAN() };
        (D.started ??= []).push({ id: uid(), service: b.service, group: true, name: b.title || '', count: b.people.length + 1, contacts: b.people.map((p) => p.contactId), unread: 0, target: null, message: m });
        return { status: 'sent' };
      }
      const c = find(b.contactId);
      if (id === 'read' || id === 'expire') return { done: true };
      const all = [demoChats(c), demoGroup(c)];
      if (id === 'change') {
        const list = all.find((l) => l.some((m) => m.id === b.message));
        const m = list?.find((x) => x.id === b.message);
        if (!m) throw new DemoError(404, 'That message isn’t available any more.');
        if (b.action === 'unsend') list.splice(list.indexOf(m), 1);
        else if (b.action === 'edit') Object.assign(m, { text: b.text, edited: true });
        else m.reactions = [...(m.reactions ?? []).filter((r) => !r.mine), ...(b.action === 'react' ? [{ emoji: b.emoji, count: 1, mine: true }] : [])];
        return { done: true };
      }
      const group = b.target === 'chat dinner';
      const t = group ? { service: 'signal' } : demoTargets(c).find((x) => x.id === b.target);
      const list = all[group ? 1 : 0];
      const to = list.find((m) => m.id === b.replyTo);
      const now = Date.now();
      list.unshift({ id: group ? uid() : `${b.target.slice(5)} ${uid()}`, service: t.service, address: t.address, sender: '', direction: 'out', text: b.text, attachments: b.photo ? ['photo'] : [], at: now, status: 'sent', reactions: [], can: { reply: true, react: true, editUntil: now + 900_000, unsendUntil: now + 120_000 }, ...(to ? { reply: { sender: to.sender ?? '', mine: to.direction === 'out', text: to.text } } : {}) });
      return { status: 'sent' };
    }
    case 'POST messages':
      const f = body instanceof FormData ? JSON.parse(body.get('data')) : b;
      const files = body instanceof FormData ? body.getAll('file').map((x) => ({ name: x.name, type: x.type, size: x.size })) : [];
      if (id === 'thread') {
        const c = find(f.contactId);
        const m = demoMail(c).find((x) => x.id === f.messageId);
        const again = f.forward ? /^fwd?:/i : /^re:/i;
        demoSent(c, again.test(m.subject) ? m.subject : `${f.forward ? 'Fwd' : 'Re'}: ${m.subject}`, f.body || m.text, f, files);
      } else if (Array.isArray(f.to)) {
        const c = D.contacts.find((x) => [...f.to, ...f.cc, ...f.bcc].some((a) => x.card.emails.some((e) => e.value.toLowerCase() === a.email.toLowerCase())));
        if (c) demoSent(c, f.subject, f.body, f, files);
      } else if ((b.recipients ?? []).length === 1) {
        const c = D.contacts.find((x) => x.id === b.recipients[0].contactId);
        if (c) demoSent(c, b.subject, b.body);
      }
      // Pretend it went: nothing is sent from the demo.
      return { ok: true, messageId: uid(), sent: (b.recipients ?? []).length };
  }
  throw new DemoError(404, 'Not available in the demo.');
}

const demoTargets = (c) => {
  const phone = c.card.phones[0]?.value;
  return phone ? ['imessage', 'signal'].map((service) => ({ id: `chat ${c.id}-${service}`, service, address: phone, existing: true, timer: service === 'signal' ? { expires: 0, allowed: null } : null })) : [];
};

/** A made-up group chat, newest first. */
const demoGroup = (c) =>
  ((D.group ??= {})[c.id] ??= [
    [false, 45, 'Count me in. I’ll bring wine.', c.card.givenName || 'Them', { reply: { sender: '', mine: true, text: 'Dinner at ours on Friday?' } }],
    [true, 46, 'Dinner at ours on Friday?', '', { reactions: [{ emoji: '❤️', count: 3, mine: false }] }],
    [false, 70, 'Last week was fun.', 'Priya'],
  ].map(([out, hours, text, sender, more], i) => ({ id: `g${i}`, service: 'signal', direction: out ? 'out' : 'in', sender, text, attachments: [], at: Date.now() - hours * 3600_000, status: out ? 'sent' : null, ...DEMO_CAN(), ...more })));

const DEMO_CAN = () => ({ reactions: [], can: { reply: true, react: true, editUntil: 0, unsendUntil: 0 } });

/** A few made-up texts and Signal messages with someone, newest first. */
function demoChats(c) {
  D.chats ??= {};
  if (D.chats[c.id] || !c.card.phones.length) return D.chats[c.id] ?? [];
  const m = (n, service, out, hours, text, attachments = []) => ({
    id: `${c.id}-${service} c${n}`, service, address: c.card.phones[0].value, direction: out ? 'out' : 'in', text, attachments, at: Date.now() - hours * 3600_000, status: out ? 'sent' : null, ...DEMO_CAN(),
  });
  D.chats[c.id] = [
    m(5, 'imessage', false, 2, 'Running ten minutes late, sorry!'),
    m(4, 'imessage', true, 2.6, 'We’re at the table by the window.'),
    m(3, 'signal', false, 27, 'Sent you the address here.'),
    m(2, 'signal', false, 27.02, '', ['photo']),
    m(1, 'signal', true, 28, 'What’s the address again?'),
  ];
  return D.chats[c.id];
}

/** A few made-up emails with someone, newest first. Kept in this tab, like the rest of the demo. */
function demoMail(c) {
  D.mail ??= {};
  if (D.mail[c.id]) return D.mail[c.id];
  const them = { name: c.card.displayName, email: c.card.emails[0]?.value ?? '' };
  const you = { name: 'You', email: 'you@example.com' };
  const mail = (n, out, hours, subject, text, quoted = '', attachments = []) => ({
    id: `${c.id}-m${n}`, threadId: `${c.id}-t`, accountId: ACCOUNT, channel: 'email', direction: out ? 'out' : 'in',
    from: out ? you : them, to: [out ? them : you], subject, snippet: text.replace(/\s+/g, ' ').slice(0, 140),
    at: Date.now() - hours * 3600_000, unread: false, text, quoted, attachments, replyTo: them, url: 'https://mail.google.com/',
  });
  const first = c.card.givenName || 'there';
  D.mail[c.id] = [
    mail(3, false, 5, 'Re: Saturday', `Six works for us. We’ll bring dessert.\n\nIs parking easy on your street?\n\n${first}`, `On Monday, you wrote:\n> Dinner at our place on Saturday? Six o’clock.`),
    mail(2, true, 30, 'Saturday', `Hi ${first},\n\nDinner at our place on Saturday? Six o’clock.`),
    mail(1, false, 24 * 16, 'Photos from the hike', 'Here are the ones that turned out. The view from the top is my favorite.', '', ['hike.zip']),
  ];
  return D.mail[c.id];
}

function demoSent(c, subject, text, { to, cc = [] } = {}, files = []) {
  const mail = demoMail(c);
  const last = mail[mail.length - 1];
  mail.unshift({ ...copy(last), id: `${c.id}-${uid()}`, direction: 'out', from: { name: 'You', email: 'you@example.com' }, to: Array.isArray(to) ? [...to, ...cc] : [last.replyTo], cc, files, subject, text, snippet: text.replace(/\s+/g, ' ').slice(0, 140), quoted: '', attachments: [], at: Date.now() });
}

/** A simple stand-in for the AI: everyone whose first name is in the note was seen, and “X works at Y” is a new company. */
function readNote(text, today) {
  const day = new Date(`${today}T12:00:00Z`);
  if (/yesterday|last night/i.test(text)) day.setUTCDate(day.getUTCDate() - 1);
  const event = /\bat (?:the |a )?([^.,;]+?)(?: yesterday| last night| today|[.,;]|$)/i.exec(text)?.[1] ?? '';
  const people = live()
    .filter((c) => new RegExp(`\\b${c.card.givenName}\\b`, 'i').test(text))
    .map((c) => {
      const works = new RegExp(`${c.card.givenName}\\b[^.]*? works at ([^.,;]+)`, 'i').exec(text)?.[1];
      return {
        heard: c.card.givenName, contactId: c.id, others: [], isNew: false, givenName: c.card.givenName, familyName: c.card.familyName,
        changes: [{ kind: 'seen', value: event, date: day.toISOString().slice(0, 10) }, ...(works ? [{ kind: 'company', value: works.trim() }] : [])],
      };
    });
  for (const m of text.matchAll(/\bmet ([A-Z]\w+)(?: ([A-Z]\w+))?/g)) {
    if (people.some((p) => p.heard === m[1])) continue;
    people.push({ heard: m[0].slice(4), contactId: null, others: [], isNew: Boolean(m[2]), givenName: m[1], familyName: m[2] ?? '', changes: [{ kind: 'seen', value: event, date: day.toISOString().slice(0, 10) }] });
  }
  return { people, unclear: [], ai: 'Demo' };
}

function applyUpdates(c, changes) {
  let r;
  undoably(c, () => (r = makeUpdates(c, changes)));
  return { ...r, contact: payload(c) };
}

function makeUpdates(c, changes) {
  const add = (id, v, sep) => (c.fields[id] = c.fields[id] ? `${c.fields[id]}${sep}${v}` : v);
  for (const x of changes) {
    if (x.kind === 'seen') {
      if (x.date >= (c.fields.seen ?? '')) Object.assign(c.fields, { seen: x.date, seenAt: x.value });
    } else if (x.kind === 'note') add('notes', x.value, '\n');
    else if (x.kind === 'field') x.add ? add(x.fieldId, x.value, ', ') : (c.fields[x.fieldId] = x.value);
    else if (x.kind === 'company') c.card.organization = x.value;
    else if (x.kind === 'title') c.card.title = x.value;
    else if (x.kind === 'phone') c.card.phones.push({ value: x.value, label: 'mobile' });
    else if (x.kind === 'email') c.card.emails.push({ value: x.value, label: 'other' });
    else if (x.kind === 'list' && !c.card.groups.includes(x.listId)) c.card.groups.push(x.listId);
    else if (x.kind === 'reminder') D.reminders.push({ id: uid(), contactId: c.id, at: Number(x.at), note: x.value, done: false });
  }
  touch(c);
  return { contact: payload(c), done: changes.map((_, i) => i), error: null };
}

function lists(b) {
  const g = D.groups.find((x) => x.id === b.groupId);
  const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
  let changed = [];
  let group;
  switch (b.action) {
    case 'create':
      if (!name) throw new DemoError(400, 'Give the list a name.');
      group = b.sync === false ? { id: `local/${uid()}`, name, system: false, local: true } : { id: `contactGroups/${uid()}`, name, system: false };
      D.groups.push(group);
      break;
    case 'rename':
      if (!g) throw new DemoError(404, 'That list isn’t in this account.');
      if (!name) throw new DemoError(400, 'Give the list a name.');
      g.name = name;
      for (const f of D.fields) if (f.listId === g.id) f.listName = name;
      group = g;
      break;
    case 'delete':
      if (!g) throw new DemoError(404, 'That list isn’t in this account.');
      D.groups = D.groups.filter((x) => x !== g);
      changed = D.contacts.filter((c) => c.card.groups.includes(g.id));
      for (const c of changed) c.card.groups = c.card.groups.filter((x) => x !== g.id);
      if (Array.isArray(D.prefs.listParents)) D.prefs.listParents = D.prefs.listParents.filter((x) => x.id !== g.id && x.parentId !== g.id);
      break;
    case 'sync': {
      if (!g) throw new DemoError(404, 'That list isn’t in this account.');
      // A new ID, as the server does it, everywhere the old one is used.
      const id = `${b.on ? 'contactGroups' : 'local'}/${uid()}`;
      group = { id, name: g.name, system: false, ...(b.on ? {} : { local: true, ...(b.deleteLabel ? {} : { label: true }) }) };
      D.groups = D.groups.map((x) => (x === g ? group : x));
      for (const c of D.contacts) c.card.groups = c.card.groups.map((x) => (x === g.id ? id : x));
      for (const f of D.fields) if (f.listId === g.id) f.listId = id;
      D.prefs = JSON.parse(JSON.stringify(D.prefs).replaceAll(g.id, id));
      break;
    }
    case 'members': {
      if (!g) throw new DemoError(404, 'That list isn’t in this account.');
      const add = new Set(b.add ?? []);
      const remove = new Set(b.remove ?? []);
      changed = live().filter((c) => add.has(c.id) || remove.has(c.id));
      for (const c of changed) {
        c.card.groups = c.card.groups.filter((x) => x !== g.id);
        if (add.has(c.id)) c.card.groups.push(g.id);
        touch(c);
      }
      group = g;
      break;
    }
    default:
      throw new DemoError(400, 'Unknown list action.');
  }
  return copy({ group, groups: sortLists(D.groups), contacts: changed.map((c) => ({ id: c.id, etag: c.etag, groups: c.card.groups })), skipped: 0 });
}
