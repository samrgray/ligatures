// Bulk add: turn pasted text (a spreadsheet, an email’s To line, a list of names and emails in no
// particular layout) into people, and find the ones you may already have.

export interface ParsedPerson {
  givenName: string;
  familyName: string;
  organization: string;
  title: string;
  emails: string[];
  phones: string[];
  urls: string[];
  notes: string;
}

/** The fields worth showing as columns, in order. First and last name are always shown. */
export const BULK_FIELDS = ['emails', 'phones', 'organization', 'title', 'urls', 'notes'] as const;
export type BulkField = (typeof BULK_FIELDS)[number];

type Kind = 'name' | 'given' | 'family' | 'email' | 'phone' | 'url' | 'org' | 'title' | 'notes' | 'skip';
interface Token {
  kind: Kind;
  value: string;
  line: number;
}

const EMAIL = /(?:mailto:)?([A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s,;<>"'()]+|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|co|app|dev|me|ai|xyz|design|studio|so|us|uk|ca|edu|gov)(?:\/[^\s,;<>"'()]*)?(?![@\w.])/gi;
const PHONE = /(?:\+|\b)\d[\d\s().\-–]{5,}\d(?:\s*(?:x|ext\.?|extension)\s*\d{1,6})?|\(\d{3}\)\s*\d{3}[\s.-]?\d{4}/gi;

const TITLE_WORDS =
  /\b(ceo|cto|cfo|coo|cmo|cpo|vp|svp|evp|founder|co-?founder|president|director|manager|engineer|designer|developer|lead|head|partner|principal|consultant|analyst|associate|assistant|officer|chief|owner|producer|editor|writer|recruiter|professor|teacher|intern|architect|scientist|researcher|specialist|coordinator|strategist|advisor|adviser|investor|attorney|lawyer|doctor|nurse|agent|realtor|chair|chairman|member|staff|senior|junior|sr\.?|jr\. ?engineer)\b/i;
const ORG_WORDS =
  /\b(inc|llc|llp|ltd|corp|corporation|co|company|group|studio|studios|labs?|partners|ventures|capital|agency|university|college|school|institute|foundation|bank|hospital|clinic|associates|holdings|technologies|systems|solutions|consulting|media|games|design|collective|society|club|church|team|gmbh|plc|pty|sa)\b\.?/i;
const PREFIX = /^(?:dr|mr|mrs|ms|mx|miss|prof|sir|rev)\.?\s+/i;

/** Column headings, as people and other apps write them. */
function headingKind(h: string): Kind | null {
  const s = h.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (/^(first|given|first name|given name|firstname|forename)( name)?$/.test(s) || /^first name\b/.test(s) || /^given name\b/.test(s)) return 'given';
  if (/^(last|family|surname|last name|family name|lastname)( name)?$/.test(s) || /^last name\b/.test(s) || /^family name\b/.test(s)) return 'family';
  if (/^(name|full name|fullname|display name|contact|contact name|person)$/.test(s)) return 'name';
  if (/e ?mail/.test(s)) return /type|label/.test(s) ? 'skip' : 'email';
  if (/phone|mobile|cell|tel\b|telephone/.test(s)) return /type|label/.test(s) ? 'skip' : 'phone';
  if (/^(title|job title|role|position|job)\b/.test(s) || /organi[sz]ation (1 )?(title|job)/.test(s)) return 'title';
  if (/^(company|organization|organisation|org|employer|business|firm)\b/.test(s)) return /department|type|label|location|symbol|phonetic/.test(s) ? 'skip' : 'org';
  if (/middle|prefix|suffix|nickname|phonetic|label|group|file as/.test(s)) return 'skip';
  if (/web ?site|url|homepage|linkedin|link\b/.test(s)) return /type|label/.test(s) ? 'skip' : 'url';
  if (/^(notes?|comments?|description|about|memo)$/.test(s)) return 'notes';
  return null;
}

const digits = (s: string) => s.replace(/\D/g, '');
const isPhone = (s: string) => {
  const d = digits(s.replace(/(?:x|ext\.?|extension)\s*\d+$/i, ''));
  return d.length >= 7 && d.length <= 15 && /^[\d\s().+\-–]+(?:(?:x|ext\.?|extension)\s*\d+)?$/i.test(s.trim());
};
const isEmail = (s: string) => /^(?:mailto:)?[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(s.trim());
const isUrl = (s: string) => {
  const t = s.trim();
  return !/\s/.test(t) && !t.includes('@') && new RegExp(`^(?:${URL_RE.source})$`, 'i').test(t);
};
/** Up to five words of letters (with ’ - . allowed), not a job title or company. */
function isNameish(s: string) {
  const t = s.trim().replace(PREFIX, '');
  if (!t || t.length > 60 || /\d/.test(t)) return false;
  const words = t.split(/\s+/);
  if (words.length > 5) return false;
  if (!words.every((w) => /^[\p{L}][\p{L}'’.\-]*$/u.test(w) || /^\(?[\p{L}]+\)?$/u.test(w))) return false;
  return !TITLE_WORDS.test(t) && !ORG_WORDS.test(t);
}

/** Split text into rows of cells, honoring quotes (which may hold the separator or line breaks). */
function delimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell.trim()) {
      quoted = true;
      cell = '';
    } else if (ch === sep) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell.trim());
  rows.push(row);
  return rows.filter((r) => r.some(Boolean));
}

function cellKind(s: string): Kind | 'mixed' | null {
  const t = s.trim();
  if (!t) return null;
  if (isEmail(t)) return 'email';
  if (isPhone(t)) return 'phone';
  if (isUrl(t)) return 'url';
  // More than one kind in one cell (“Jane Doe <jane@example.com>”): not a clean column.
  if (t.match(EMAIL) || (t.match(PHONE) ?? []).some(isPhone)) return 'mixed';
  if (isNameish(t)) return 'name';
  if (TITLE_WORDS.test(t) && !ORG_WORDS.test(t)) return 'title';
  if (ORG_WORDS.test(t)) return 'org';
  return 'notes';
}

const blank = (): ParsedPerson => ({ givenName: '', familyName: '', organization: '', title: '', emails: [], phones: [], urls: [], notes: '' });

/** “jane doe” → “Jane Doe”; “DOE” → “Doe”. Names typed with care (“McAdams”, “de Vries”) are left alone. */
function tidyCase(s: string) {
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s\-'’])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
}

function setName(p: ParsedPerson, full: string) {
  let t = full.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').replace(PREFIX, '').trim();
  if (!t) return;
  // “Doe, Jane”
  const flipped = t.match(/^([^,]+),\s*([^,]+)$/);
  if (flipped) t = `${flipped[2]} ${flipped[1]}`;
  const words = tidyCase(t).split(/\s+/);
  p.givenName = words[0];
  p.familyName = words.slice(1).join(' ');
}

function addNote(p: ParsedPerson, s: string) {
  const t = s.trim();
  if (t) p.notes = p.notes ? `${p.notes}\n${t}` : t;
}

function put(p: ParsedPerson, kind: Kind, value: string) {
  const v = value.trim();
  if (!v) return;
  switch (kind) {
    case 'name':
      if (!p.givenName && !p.familyName) setName(p, v);
      else if (!p.organization) p.organization = v;
      else addNote(p, v);
      break;
    case 'given':
      p.givenName = tidyCase(v);
      break;
    case 'family':
      p.familyName = tidyCase(v);
      break;
    case 'email':
      for (const m of v.matchAll(EMAIL)) if (!p.emails.some((e) => e.toLowerCase() === m[1].toLowerCase())) p.emails.push(m[1]);
      break;
    case 'phone':
      if (!p.phones.some((x) => digits(x) === digits(v))) p.phones.push(v);
      break;
    case 'url':
      if (!p.urls.includes(v)) p.urls.push(v.replace(/[.,]+$/, ''));
      break;
    case 'org':
      if (!p.organization) p.organization = v;
      else addNote(p, v);
      break;
    case 'title':
      if (!p.title) p.title = v;
      else addNote(p, v);
      break;
    case 'notes':
      addNote(p, v);
      break;
  }
}

const filled = (p: ParsedPerson) =>
  Boolean(p.givenName || p.familyName || p.organization || p.title || p.emails.length || p.phones.length || p.urls.length || p.notes);

// ---------------------------------------------------------------- tables

function fromHeadedTable(rows: string[][]): ParsedPerson[] | null {
  const kinds = rows[0].map(headingKind);
  if (rows.length < 2 || !kinds.some((k) => k && k !== 'skip') || rows[0].some((c) => isEmail(c) || isPhone(c))) return null;
  // A heading for most columns, or at least for a name or an email.
  const known = kinds.filter(Boolean).length;
  if (known < Math.ceil(rows[0].length / 2) && !kinds.some((k) => k === 'name' || k === 'given' || k === 'email')) return null;
  return rows.slice(1).map((r) => {
    const p = blank();
    r.forEach((cell, i) => {
      const k = kinds[i];
      if (!cell || k === 'skip') return;
      if (k === 'email' || k === 'phone') {
        // Some apps put several in one cell (“a@x.com ::: b@y.com”).
        for (const part of cell.split(/\s*(?::::|[;,\n])\s*/)) put(p, k, part);
      } else if (k) put(p, k, cell);
    });
    return p;
  });
}

function fromPlainTable(rows: string[][]): ParsedPerson[] | null {
  const width = rows[0].length;
  if (rows.length < 2 || width < 2 || rows.some((r) => r.length !== width)) return null;
  const columns = Array.from({ length: width }, (_, i) => rows.map((r) => cellKind(r[i])).filter((k): k is NonNullable<typeof k> => !!k));
  if (columns.some((c) => c.includes('mixed'))) return null;
  const majority = (c: (Kind | 'mixed')[]): Kind => {
    const count = new Map<Kind, number>();
    for (const k of c) count.set(k as Kind, (count.get(k as Kind) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'notes';
  };
  const kinds: Kind[] = columns.map(majority);
  const single = (i: number) => rows.every((r) => !r[i] || !/\s/.test(r[i].trim()));
  // First name and last name in their own columns.
  const n = kinds.indexOf('name');
  if (n >= 0 && kinds[n + 1] === 'name' && single(n) && single(n + 1)) {
    kinds[n] = 'given';
    kinds[n + 1] = 'family';
  }
  // Other columns of words: a company, then notes.
  let named = kinds.includes('given');
  kinds.forEach((k, i) => {
    if (k !== 'name') return;
    if (!named) named = true;
    else kinds[i] = kinds.includes('org') ? 'notes' : 'org';
  });
  return rows.map((r) => {
    const p = blank();
    r.forEach((cell, i) => put(p, kinds[i], cell));
    return p;
  });
}

// ---------------------------------------------------------------- free text

/** Everything recognizable in one piece of a line. */
function tokens(piece: string, line: number): Token[] {
  const out: Token[] = [];
  let rest = piece;
  for (const m of piece.matchAll(EMAIL)) {
    out.push({ kind: 'email', value: m[1], line });
    rest = rest.replace(m[0], ' ');
  }
  for (const m of rest.matchAll(URL_RE)) {
    out.push({ kind: 'url', value: m[0], line });
    rest = rest.replace(m[0], ' ');
  }
  for (const m of rest.matchAll(PHONE)) {
    if (!isPhone(m[0])) continue;
    out.push({ kind: 'phone', value: m[0].trim(), line });
    rest = rest.replace(m[0], ' ');
  }
  // “Jane Doe (Acme)”: the company in brackets.
  const extra: Token[] = [];
  rest = rest.replace(/\(([^()]+)\)/g, (m, inner: string) => {
    const t = inner.trim();
    if (!t || /^[\s,;:.\-–—]*$/.test(t)) return ' ';
    const k = cellKind(t);
    extra.push({ kind: k === 'title' ? 'title' : k === 'notes' ? 'notes' : 'org', value: t, line });
    return ' ';
  });
  rest = rest
    .replace(/\b(?:e-?mail|phone|mobile|cell|tel|work|home|name|company|title|web(?:site)?|url)\s*:/gi, ' ')
    .replace(/[<>()[\]{}"“”]/g, ' ')
    .replace(/^[\s:\-–—•*·,.]+|[\s:\-–—•*·,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (rest) {
    const at = rest.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
    if (at && TITLE_WORDS.test(at[1])) {
      out.unshift({ kind: 'title', value: at[1], line }, { kind: 'org', value: at[2], line });
    } else if (/^[\p{L}'’\-]+,\s*[\p{L}'’\-]+(?:\s+[\p{L}'’\-]+)?$/u.test(rest) && isNameish(rest.replace(',', ''))) {
      // “Doe, Jane”
      out.unshift({ kind: 'name', value: rest, line });
    } else {
      const k = cellKind(rest);
      // The name comes first: “Jane Doe <jane@example.com>”.
      out.unshift({ kind: k === 'mixed' || !k ? 'notes' : k, value: rest, line });
    }
  }
  return [...out, ...extra];
}

function lineTokens(line: string, n: number): Token[] {
  // A heading (“Attendees:”), not a person.
  if (/:\s*$/.test(line) && !line.match(EMAIL)) return [];
  // Semicolons, tabs and bars separate people or fields; commas do too unless one of those is
  // used (“Doe, Jane <jane@example.com>; Smith, Bob <bob@example.com>”).
  const strong = /[;\t|]/.test(line);
  const pieces = (strong ? line.split(/\s*[;\t|]\s*/) : splitCommas(line)).flatMap((p) => p.split(/\s+[–—-]\s+|\s+·\s+|\s+•\s+/));
  return pieces.flatMap((p) => tokens(p, n));
}

/** Split on commas, but not inside quotes or angle brackets, and keep “Doe, Jane <…>” whole. */
function splitCommas(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    if (ch === '<') depth++;
    if (ch === '>') depth = Math.max(0, depth - 1);
    if (ch === ',' && !quoted && !depth) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  // “Doe, Jane <jane@…>” arrives as “Doe” and “ Jane <jane@…>”: put them back together.
  const merged: string[] = [];
  for (const p of out) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && /^\s*[\p{L}'’\-]+\s*$/u.test(prev) && /^\s*[\p{L}'’\-]+(?:\s+[\p{L}'’\-]+)?\s*<[^>]+@[^>]+>\s*$/u.test(p)) {
      merged[merged.length - 1] = `"${prev.trim()}, ${p.replace(/<.*$/, '').trim()}" ${p.slice(p.indexOf('<'))}`;
    } else merged.push(p);
  }
  return merged;
}

function fromTokens(groups: Token[][], oneEach: boolean): ParsedPerson[] {
  const people: ParsedPerson[] = [];
  let cur = blank();
  const seenOn = new Map<Kind, number>();
  const next = () => {
    if (filled(cur)) people.push(cur);
    cur = blank();
    seenOn.clear();
  };
  for (const group of groups) {
    if (oneEach) next();
    for (const t of group) {
      if (!oneEach) {
        const named = Boolean(cur.givenName || cur.familyName);
        // A name on a new line starts someone new, unless it’s the first thing about them.
        if (t.kind === 'name' && (named || (filled(cur) && ![...seenOn.values()].includes(t.line)))) next();
        // A second email (or phone, or website) belongs to someone new.
        else if ((t.kind === 'email' || t.kind === 'phone' || t.kind === 'url') && seenOn.has(t.kind)) next();
      }
      put(cur, t.kind, t.value);
      seenOn.set(t.kind, t.line);
    }
  }
  next();
  return people;
}

// ---------------------------------------------------------------- tidying up

/** A name from an address like jane.doe@ or jane_doe@ (not jdoe@, which could be anyone). */
function nameFromEmail(email: string) {
  const parts = email.split('@')[0].split(/[._-]+/);
  if (parts.length !== 2 && parts.length !== 3) return null;
  if (!parts.every((p) => /^[a-z]{2,}$/i.test(p))) return null;
  return tidyCase(parts.join(' ').toLowerCase());
}

function finish(list: ParsedPerson[]): ParsedPerson[] {
  const out: ParsedPerson[] = [];
  for (const p of list) {
    p.emails = p.emails.map((e) => e.replace(/^mailto:/i, '').trim()).filter(Boolean);
    p.urls = p.urls.map((u) => u.replace(/[.,;]+$/, ''));
    p.organization = p.organization.trim();
    p.title = p.title.trim();
    p.notes = p.notes.trim();
    if (!p.givenName && !p.familyName && p.emails[0]) {
      const guess = nameFromEmail(p.emails[0]);
      if (guess) setName(p, guess);
    }
    if (!filled(p)) continue;
    // Someone pasted twice (the same email): keep one, with everything from both.
    const same = p.emails.length ? out.find((o) => o.emails.some((e) => p.emails.some((x) => x.toLowerCase() === e.toLowerCase()))) : undefined;
    if (same) {
      if (!same.givenName && !same.familyName) {
        same.givenName = p.givenName;
        same.familyName = p.familyName;
      }
      for (const e of p.emails) put(same, 'email', e);
      for (const x of p.phones) put(same, 'phone', x);
      for (const u of p.urls) put(same, 'url', u);
      if (!same.organization) same.organization = p.organization;
      if (!same.title) same.title = p.title;
      if (p.notes && !same.notes.includes(p.notes)) addNote(same, p.notes);
      continue;
    }
    out.push(p);
  }
  return out;
}

const MAX_PEOPLE = 1000;

/** People found in pasted text, in the order they appear. */
export function parsePeople(input: string): ParsedPerson[] {
  const text = input.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
  if (!text) return [];

  // A table with headings, or columns that each hold one kind of thing.
  const lines = text.split('\n').filter((l) => l.trim());
  for (const sep of ['\t', ',', ';', '|']) {
    if (!lines[0].includes(sep)) continue;
    const rows = delimited(text, sep);
    const t = fromHeadedTable(rows);
    if (t) return finish(t).slice(0, MAX_PEOPLE);
  }
  for (const sep of ['\t', ';', ',', '|']) {
    if (!lines.every((l) => l.includes(sep))) continue;
    const t = fromPlainTable(delimited(text, sep));
    if (t) return finish(t).slice(0, MAX_PEOPLE);
  }

  // Blocks separated by blank lines, each one person (how Export’s “one per line” writes them).
  const blocks = text.split(/\n\s*\n/).map((b) => b.split('\n').filter((l) => l.trim()));
  if (blocks.length > 1 && blocks.some((b) => b.length > 1)) {
    let n = 0;
    const groups = blocks.map((b) => b.flatMap((l) => lineTokens(l, n++)));
    // A block with several emails on separate lines is a list, not one person.
    const isList = (g: Token[]) => g.filter((t) => t.kind === 'name').length > 1 || new Set(g.filter((t) => t.kind === 'email').map((t) => t.line)).size > 1;
    return finish(groups.flatMap((g) => (isList(g) ? fromTokens([g], false) : fromTokens([g], true)))).slice(0, MAX_PEOPLE);
  }

  // Anything else: read along, starting someone new when a second name or email turns up.
  return finish(fromTokens(lines.map((l, i) => lineTokens(l, i)), false)).slice(0, MAX_PEOPLE);
}

/** The optional columns that any of these people has a value for. */
export function fieldsFound(people: ParsedPerson[]): BulkField[] {
  return BULK_FIELDS.filter((f) => people.some((p) => (Array.isArray(p[f]) ? p[f].length > 0 : Boolean(p[f]))));
}

// ---------------------------------------------------------------- duplicates

export interface Existing {
  id: string;
  givenName: string;
  familyName: string;
  displayName: string;
  emails: string[];
  phones: string[];
}

const norm = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const phoneKey = (s: string) => {
  const d = digits(s);
  return d.length >= 7 ? d.slice(-10) : '';
};

/** For each person, the contacts that look like the same person, best match first, with why. */
export function findDuplicates(people: ParsedPerson[], existing: Existing[]) {
  const byEmail = new Map<string, Existing[]>();
  const byPhone = new Map<string, Existing[]>();
  const byName = new Map<string, Existing[]>();
  const add = (m: Map<string, Existing[]>, k: string, c: Existing) => {
    if (!k) return;
    const l = m.get(k);
    if (l) l.push(c);
    else m.set(k, [c]);
  };
  for (const c of existing) {
    for (const e of c.emails) add(byEmail, e.trim().toLowerCase(), c);
    for (const p of c.phones) add(byPhone, phoneKey(p), c);
    const full = norm(`${c.givenName} ${c.familyName}`);
    if (c.givenName && c.familyName) add(byName, full, c);
    else if (norm(c.displayName).includes(' ')) add(byName, norm(c.displayName), c);
  }
  return people.map((p) => {
    const found = new Map<string, 'email' | 'phone' | 'name'>();
    for (const e of p.emails) for (const c of byEmail.get(e.trim().toLowerCase()) ?? []) if (!found.has(c.id)) found.set(c.id, 'email');
    for (const x of p.phones) for (const c of byPhone.get(phoneKey(x)) ?? []) if (!found.has(c.id)) found.set(c.id, 'phone');
    if (p.givenName && p.familyName) for (const c of byName.get(norm(`${p.givenName} ${p.familyName}`)) ?? []) if (!found.has(c.id)) found.set(c.id, 'name');
    return [...found].slice(0, 3).map(([id, reason]) => ({ id, reason }));
  });
}
