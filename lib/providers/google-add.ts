// Adding one Google contact’s details to another, for moving between accounts. What the contact
// already has always stays. What it’s missing is added, unless it’s there already in other words
// (a phone number formatted differently, an address without its ZIP). Where both have something
// and only one fits, that’s a choice.

import type { Added, AddResult, Choice, Picks } from './types';

type Item = Record<string, unknown> & { metadata?: { source?: { type?: string } } };
type Raw = Record<string, Item[] | undefined>;

const str = (v: unknown) => String(v ?? '').trim();
const low = (v: unknown) => str(v).toLowerCase().replace(/\s+/g, ' ');
const digits = (v: unknown) => str(v).replace(/\D/g, '');

/** An entry without what Google works out itself, its keys in order, to compare it with another. */
export function entryKey(x: unknown): string {
  const plain = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(plain)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .filter(([k, y]) => !['metadata', 'formattedType', 'formattedProtocol', 'canonicalForm', 'displayNameLastFirst', 'unstructuredName'].includes(k) && y !== '' && y != null)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([k, y]) => [k, plain(y)]),
          )
        : v;
  return JSON.stringify(plain(x));
}

/** What’s on the contact itself, without what the person shows on their own Google profile. */
export function ownParts(raw: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).map(([k, v]) => [
      k,
      Array.isArray(v) ? v.filter((x) => ((x as Item)?.metadata?.source?.type ?? 'CONTACT') === 'CONTACT') : v,
    ]),
  );
}

const STATES =
  'al alabama ak alaska az arizona ar arkansas ca california co colorado ct connecticut de delaware fl florida ga georgia hi hawaii id idaho il illinois in indiana ia iowa ks kansas ky kentucky la louisiana me maine md maryland ma massachusetts mi michigan mn minnesota ms mississippi mo missouri mt montana ne nebraska nv nevada oh ohio ok oklahoma or oregon pa pennsylvania tn tennessee tx texas ut utah vt vermont va virginia wa washington wi wisconsin wy wyoming dc columbia';
const SHORT = 'st street ave avenue av avenue rd road dr drive blvd boulevard ln lane ct court pl place hwy highway pkwy parkway ter terrace cir circle sq square apt unit apartment unit ste unit suite unit n north s south e east w west ne northeast nw northwest se southeast sw southwest';
const WORDS = new Map(`${STATES} ${SHORT}`.split(' ').flatMap((w, i, all) => (i % 2 ? [] : [[w, all[i + 1]] as [string, string]])));

function addressWords(a: Item): string[] {
  const parts = [a.poBox && `po box ${a.poBox}`, a.streetAddress, a.extendedAddress, a.city, a.region, a.postalCode].filter(Boolean).join(' ');
  return low(parts || a.formattedValue)
    .replace(/#/g, ' unit ')
    .replace(/[.']/g, '')
    .replace(/\b(united states of america|united states|usa)\s*$/, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => WORDS.get(w) ?? w);
}

/** Everything in `a` is in `b`, in the same order. */
function within(a: string[], b: string[]): boolean {
  let i = 0;
  for (const w of b) if (i < a.length && w === a[i]) i++;
  return i === a.length;
}

const link = (v: unknown) => low(v).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
const day = (d: unknown) => {
  const x = (d ?? {}) as { year?: number; month?: number; day?: number };
  return x.month && x.day ? `${x.year ? `${x.year}-` : ''}${x.month}-${x.day}` : '';
};

/** Does `have` already say everything `x` does? */
function covers(field: string, have: Item, x: Item): boolean {
  switch (field) {
    case 'phoneNumbers': {
      const [a, b] = [digits(x.value), digits(have.value)];
      if (a.length < 7) return a === b && low(x.value) === low(have.value);
      return a === b || (a.length >= 10 && b.length >= 10 && a.slice(-10) === b.slice(-10)) || (a.length < 10 && b.endsWith(a));
    }
    case 'emailAddresses':
    case 'nicknames':
      return low(x.value) === low(have.value);
    case 'urls':
      return link(x.value) === link(have.value);
    case 'addresses':
      return within(addressWords(x), addressWords(have));
    case 'relations':
      return low(x.person) === low(have.person) && (!x.type || low(x.type) === low(have.type));
    case 'events':
      return low(x.type) === low(have.type) && day(x.date) === day(have.date);
    default:
      return entryKey(x) === entryKey(have);
  }
}

/** Is `x` the same thing as `have`, only more complete (a ZIP, an area code)? */
function fuller(field: string, have: Item, x: Item): boolean {
  if (field === 'phoneNumbers') {
    const [a, b] = [digits(x.value), digits(have.value)];
    return a.length >= 10 && b.length >= 7 && b.length < 10 && a.endsWith(b);
  }
  if (field !== 'addresses') return false;
  const words = addressWords(have);
  return words.length >= 3 && words.some((w) => /\d/.test(w)) && within(words, addressWords(x));
}

const typed = (value: unknown, x: Item) => {
  const label = low(x.formattedType || x.type);
  return `${str(value)}${label ? ` (${label})` : ''}`;
};
const SHOW: Record<string, [string, (x: Item) => string]> = {
  phoneNumbers: ['Phone', (x) => typed(x.value, x)],
  emailAddresses: ['Email', (x) => typed(x.value, x)],
  addresses: ['Address', (x) => typed(str(x.formattedValue || [x.streetAddress, x.city, x.region, x.postalCode].filter(Boolean).join(', ')).replace(/\s*\n\s*/g, ', '), x)],
  urls: ['Link', (x) => typed(x.value, x)],
  nicknames: ['Nickname', (x) => str(x.value)],
  events: ['Date', (x) => typed(day(x.date) || x.text, x)],
  relations: ['Related person', (x) => typed(x.person, x)],
  userDefined: ['Custom field', (x) => `${str(x.key)}: ${str(x.value)}`],
  imClients: ['Chat', (x) => `${str(x.username)}${x.protocol ? ` (${str(x.formattedProtocol || x.protocol)})` : ''}`],
  sipAddresses: ['Internet call', (x) => typed(x.value, x)],
  calendarUrls: ['Calendar', (x) => typed(x.url, x)],
  externalIds: ['ID', (x) => typed(x.value, x)],
  interests: ['Interest', (x) => str(x.value)],
  occupations: ['Occupation', (x) => str(x.value)],
  locations: ['Location', (x) => typed(x.value, x)],
  miscKeywords: ['Keyword', (x) => typed(x.value, x)],
  genders: ['Gender', (x) => str(x.formattedValue || x.value)],
  locales: ['Language', (x) => str(x.value)],
};

const NAME = ['honorificPrefix', 'givenName', 'middleName', 'familyName', 'honorificSuffix', 'phoneticGivenName', 'phoneticMiddleName', 'phoneticFamilyName', 'phoneticFullName', 'phoneticHonorificPrefix', 'phoneticHonorificSuffix'];
const fullName = (n: Item) => NAME.slice(0, 5).map((k) => str(n[k])).filter(Boolean).join(' ') || str(n.displayName);
const job = (o: Item) => [o.title, o.department, o.name].map(str).filter(Boolean).join(', ');

/** `have` with its gaps filled from `x`, or null if they disagree on any of `keys`. */
function filled(have: Item, x: Item, keys: string[]): Item | null {
  const out = { ...have };
  for (const k of keys) {
    if (!str(x[k])) continue;
    if (!str(have[k])) out[k] = x[k];
    else if (low(have[k]) !== low(x[k])) return null;
  }
  return out;
}

export function addMissing(realRaw: unknown, otherRaw: unknown, picks: Picks): AddResult {
  const real = ownParts(realRaw) as Raw;
  const other = ownParts(otherRaw) as Raw;
  const out: Raw = { ...real };
  const adds: Added[] = [];
  const choices: Choice[] = [];
  /** Which one goes in, where both have one. */
  const choose = (key: string, label: string, a: string, b: string, both: boolean, photos?: [string, string]) => {
    const given = picks[key];
    const pick = given === 'real' || given === 'other' || (given === 'both' && both) ? given : both ? 'both' : 'real';
    choices.push({ key, label, real: a, other: b, both, pick, ...(photos ? { photos } : {}) });
    return pick;
  };

  const [n, on] = [real.names?.[0], other.names?.[0]];
  if (on && fullName(on)) {
    if (!n || !fullName(n)) {
      out.names = [on];
      adds.push({ label: 'Name', value: fullName(on) });
    } else {
      const next = low(fullName(n)) === low(fullName(on)) ? filled(n, on, NAME.slice(5)) ?? n : str(n.givenName) || str(n.familyName) ? filled(n, on, NAME) : null;
      if (!next) {
        if (choose('name', 'Name', fullName(n), fullName(on), false) === 'other') out.names = [on];
      } else if (entryKey(next) !== entryKey(n)) {
        delete next.displayName;
        out.names = [next];
        adds.push({ label: 'Name', value: fullName(next) === fullName(n) ? `${fullName(n)} (how it’s said)` : fullName(next) });
      }
    }
  }

  const jobs = [...(real.organizations ?? [])];
  const clash: Item[] = [];
  for (const o of other.organizations ?? []) {
    if (!job(o)) continue;
    const i = jobs.findIndex((x) => (str(o.name) && str(x.name) ? low(x.name) === low(o.name) : low(x.title) === low(o.title)));
    const next = i >= 0 ? filled(jobs[i], o, ['name', 'title', 'department', 'location', 'jobDescription']) : null;
    if (next) {
      if (entryKey(next) !== entryKey(jobs[i])) adds.push({ label: 'Job', value: job(next) });
      jobs[i] = next;
    } else if (!(real.organizations ?? []).some(job)) {
      jobs.push(o);
      adds.push({ label: 'Job', value: job(o) });
    } else clash.push(o);
  }
  if (clash.length) {
    const pick = choose('organization', 'Job', (real.organizations ?? []).map(job).filter(Boolean).join('; '), clash.map(job).join('; '), true);
    out.organizations = pick === 'other' ? other.organizations : pick === 'both' ? [...jobs, ...clash] : jobs;
  } else if (jobs.length) out.organizations = jobs;

  const [b, ob] = [real.birthdays?.[0], other.birthdays?.[0]];
  const born = (x: Item) => day(x.date) || str(x.text);
  if (ob && born(ob)) {
    const noYear = (x: Item) => born(x).replace(/^\d{4}-/, '');
    const hasYear = (x: Item) => Boolean((x.date as { year?: number } | undefined)?.year);
    if (!b || !born(b) || (born(b) !== born(ob) && noYear(b) === noYear(ob) && !hasYear(b))) {
      out.birthdays = [ob];
      adds.push({ label: 'Birthday', value: born(ob) });
    } else if (born(b) !== born(ob) && !(noYear(b) === noYear(ob) && !hasYear(ob))) {
      if (choose('birthday', 'Birthday', born(b), born(ob), false) === 'other') out.birthdays = [ob];
    }
  }

  const [notes, more] = [str(real.biographies?.[0]?.value), str(other.biographies?.[0]?.value)];
  const note = (value: string) => [{ value, contentType: 'TEXT_PLAIN' }];
  if (more && !low(notes).includes(low(more))) {
    if (!notes || low(more).includes(low(notes))) {
      out.biographies = note(more);
      adds.push({ label: 'Notes', value: more });
    } else {
      const pick = choose('notes', 'Notes', notes, more, true);
      if (pick !== 'real') out.biographies = note(pick === 'both' ? `${notes}\n\n${more}` : more);
    }
  }

  for (const [field, [label, show]] of Object.entries(SHOW)) {
    const have = [...(real[field] ?? [])];
    let any = false;
    for (const x of other[field] ?? []) {
      if (!show(x).trim() || have.some((h) => covers(field, h, x))) continue;
      if (field === 'genders' && have.length) continue;
      any = true;
      const short = have.findIndex((h) => fuller(field, h, x));
      if (short < 0) {
        have.push(x);
        adds.push({ label, value: show(x) });
        continue;
      }
      // Fill it in where it is, under its own label, rather than add it twice.
      const next: Item = { ...x, type: have[short].type ?? x.type, formattedType: have[short].formattedType ?? x.formattedType };
      adds.push({ label, value: `${show(next)}, instead of ${show(have[short])}` });
      have[short] = next;
    }
    if (any) out[field] = have;
  }

  // The photo is set by itself. A profile photo the contact already shows counts as having one.
  const url = (list: Item[] | undefined) => str(list?.find((x) => !x.default)?.url);
  const [photo, op] = [url((realRaw as Raw).photos), url(other.photos)];
  let usePhoto = false;
  if (op && !photo) {
    usePhoto = true;
    adds.push({ label: 'Photo', value: '', photo: op });
  } else if (op && op !== photo) usePhoto = choose('photo', 'Photo', '', '', false, [photo, op]) === 'other';

  return { before: real, after: out, adds, choices, usePhoto };
}

/** Take back what adding put on a contact, from how it is now. `kept`: changed since, so left alone. */
export function takeBack(nowRaw: unknown, fields: Record<string, { before: unknown[]; after: unknown[] }>): { before: unknown; after: unknown; kept: boolean } {
  const current = ownParts(nowRaw) as Raw;
  const out: Raw = { ...current };
  let kept = false;
  const all = (list: unknown[]) => JSON.stringify(list.map(entryKey));
  for (const [f, { before, after }] of Object.entries(fields)) {
    const have = current[f] ?? [];
    if (all(have) === all(before)) continue;
    if (all(have) === all(after)) out[f] = before as Item[];
    else if (f in SHOW && f !== 'genders') {
      // Something else here changed since: take out only what was added.
      const was = new Set(before.map(entryKey));
      const added = new Set(after.map(entryKey).filter((k) => !was.has(k)));
      const still = new Set(after.map(entryKey));
      const filledIn = (before as Item[]).filter((x) => !still.has(entryKey(x)));
      const there = new Set(have.map(entryKey));
      // One that was filled in goes back to how it was, but only if that one is still as we left it.
      if (filledIn.length && [...added].some((k) => !there.has(k))) kept = true;
      else out[f] = [...filledIn, ...have.filter((x) => !added.has(entryKey(x)))];
    } else kept = true;
  }
  return { before: current, after: out, kept };
}
