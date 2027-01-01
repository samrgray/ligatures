// A stand-in for Beeper’s local API, for testing the Mac helper without a Mac or real messages.
//   node scripts/mock-beeper.mjs   (port 8791; token “mock-beeper”)
// /_mock/state shows what was sent; /_mock/set?key=value changes how it behaves:
//   noTool=1, toolFails=1, inline=1, sse=0 (how its download_attachment tool behaves)
//   auth=0 (refuse the token), fail=1 (sends fail), hang=1 (sends never answer), wrong=1 (start opens someone else)
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 8791;
const flags = { auth: 1, fail: 0, hang: 0, wrong: 0, noTool: 0, toolFails: 0, inline: 0, sse: 1 };
const sent = [];
const changes = [];
const started = [];
const lookups = [];
const uploads = new Map();
// A 2×2 PNG, standing in for a photo.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
let n = 1000;

const person = (id, extra) => ({ id, ...extra });
const chats = [];
const sentAs = ({ uploadID, type, duration }) => {
  const u = uploads.get(uploadID);
  const kind = u.type.split('/')[0];
  return { type: { image: 'img', video: 'video', audio: 'audio' }[kind] ?? 'unknown', id: `mxc://mock/sent/${uploadID}`, isVoiceNote: type === 'voice-note', duration, fileName: u.name, fileSize: u.size, mimeType: u.type };
};
const messages = {};
const add = (id, accountID, type, people, list, extra = {}) => {
  messages[id] = list.map(([hoursAgo, me, text, more]) => ({
    id: String(n++), accountID, chatID: id, senderID: me ? 'self' : people[0].id, isSender: !!me, sortKey: String(n), type: 'TEXT',
    timestamp: new Date(Date.now() - hoursAgo * 3600_000).toISOString(), text, ...more,
  }));
  chats.push({ id, accountID, type, title: people[0].fullName ?? id, network: accountID, unreadCount: 0, participants: { hasMore: false, total: people.length + 1, items: [...people, person('self', { isSelf: true, phoneNumber: '+15035550000' })] }, ...extra });
};

const ava = '+15035550142';
const hidden = `asset://$accountID/${Buffer.from('/Users/mock/Library/Messages/Attachments/Screenshot 1.png').toString('hex')}`;
add('im-ava', 'imessage', 'single', [person(`imessage:${ava}`, { phoneNumber: ava, fullName: 'Ava' })], [
  [1, 0, 'Running ten late, sorry!'], [2, 1, 'See you at six', { seen: true, reactions: [{ id: 'a', participantID: `imessage:${ava}`, reactionKey: 'heart' }] }], [3, 0, '', { type: 'IMAGE', attachments: [{ type: 'img', id: 'mxc://mock/photo' }] }], [3.5, 0, '', { type: 'FILE', attachments: [{ type: 'unknown', id: 'mxc://mock/plan', fileName: 'Garden plan.pdf', fileSize: 13, mimeType: 'application/pdf' }] }], [4, 0, 'Loved an image', { type: 'REACTION' }], [5, 0, 'gone', { isDeleted: true }], [6, 0, '', { type: 'IMAGE', attachments: [{ type: 'img', id: 'ABC-1', fileName: 'Screenshot 1.png', srcURL: hidden }] }], [7, 0, '', { type: 'IMAGE', attachments: [1, 2].map((i) => ({ type: 'img', id: `ABC-${i + 1}`, fileName: `Two ${i}.png`, srcURL: hidden })) }],
  ...Array.from({ length: 45 }, (_, i) => [30 + i * 10, i % 2, `Older text ${i + 1} <b>&</b>`]),
]);
// Signal: no number on the person, as for people who hide theirs. Only a lookup ties them together.
add('sig-ava', 'signal', 'single', [person('@signal_9f2c:beeper.local', { fullName: 'Ava C.' })], [[1.5, 0, 'Did you see the Signal one? https://example.com'], [26, 1, 'On Signal']], { unreadCount: 2, messageExpirySeconds: 86_400, capabilities: { disappearingTimer: { types: ['afterRead'] } } });
add('im-other', 'imessage', 'single', [person('imessage:+15035550199', { phoneNumber: '+15035550199', fullName: 'Ava' })], [[0.1, 0, 'WRONG PERSON']]);
add('im-group', 'imessage', 'group', [person(`imessage:${ava}`, { phoneNumber: ava }), person('imessage:+15035550199', {})], [[0.2, 0, 'GROUP CHAT']]);
// Groups: by number, by a Signal person whose number is hidden, one with too many people to list, and one they’re not in.
const crowd = Array.from({ length: 30 }, (_, i) => person(`@signal_c${i}:beeper.local`));
add('sig-group', 'signal', 'group', [person('@signal_9f2c:beeper.local', { fullName: 'Ava C.' }), person('@signal_77:beeper.local', { fullName: 'Ben' })], [
  [0.6, 0, 'Count me in <i>!</i>', { senderID: '@signal_77:beeper.local', senderName: 'Ben', linkedMessageID: 'dinner' }], [7, 1, 'Dinner Friday at ours?', { id: 'dinner' }], [8, 0, 'Ben joined', { type: 'NOTICE' }]], { title: 'Dinner <crew>' });
add('sig-big', 'signal', 'group', [...crowd, person('@signal_9f2c:beeper.local', { fullName: 'Ava C.' })], [[50, 0, 'Block party is on', { senderName: 'Someone' }]], { title: 'Block party' });
// Beeper sometimes names a sender by ID alone: someone in the group, someone who’s left, and someone nobody knows.
add('sig-ids', 'signal', 'group', [person('@signal_9f2c:beeper.local', { fullName: 'Ava C.' }), person('@signal_88:beeper.local', { fullName: 'Cleo' })], [['@signal_88', 1, 'Hi @signal_9f2c:beeper.local, and @signal_zz:beeper.local'], ['@signal_near', 2, 'I left'], ['@signal_zz', 3, 'Who am I']].map(([id, h, t]) => [h + 60, 0, t, { senderID: `${id}:beeper.local`, senderName: `${id}:beeper.local` }]), { title: 'IDs' });
add('sig-notin', 'signal', 'group', crowd.slice(0, 3), [[0.1, 1, 'NOT IN THIS ONE']], { title: 'Others' });
add('merged', 'imessage', 'single', [person(`imessage:${ava}`, { phoneNumber: ava })], [[0.3, 0, 'MERGED COPY']], { merge: { chatIDs: ['im-ava', 'sig-ava'] } });
add('wa-ava', 'whatsapp', 'single', [person('wa', { phoneNumber: ava })], [[0.4, 0, 'OTHER NETWORK']]);
for (let i = 0; i < 260; i++) add(`im-x${i}`, 'imessage', 'single', [person(`imessage:+1415555${String(1000 + i)}`)], [[0.5, 0, 'x']]);

const signalPeople = { [ava]: person('@signal_9f2c:beeper.local', { fullName: 'Ava C.', phoneNumber: ava }), left: person('@signal_near:beeper.local', { fullName: 'Near match' }) };
const last = (c) => messages[c.id].reduce((m, x) => (x.timestamp > m ? x.timestamp : m), '');

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const p = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const q = url.searchParams;
    let body = '';
    for await (const c of req) body += c;
    const b = body ? JSON.parse(body) : {};
    const out = (v, status = 200) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(v)));
    if (p[0] === '_mock') {
      if (p[1] === 'set') for (const [k, v] of q) flags[k] = Number(v);
      return out({ flags, sent, changes, started, lookups });
    }
    if (!flags.auth || req.headers.authorization !== 'Bearer mock-beeper') return out({ code: 'UNAUTHORIZED' }, 401);
    const page = (list, size, key) => {
      const at = q.get('cursor') ? Number(q.get('cursor')) : 0;
      const items = list.slice(at, at + size);
      return { items: key ? items.map(key) : items, hasMore: at + size < list.length, oldestCursor: String(at + size), newestCursor: '0' };
    };
    const route = `${req.method} ${p.slice(1).join('/')}`;
    if (route === 'GET accounts') {
      const acct = (accountID, type, status = 'connected') => ({ accountID, bridge: { id: type, type, provider: 'local' }, status, user: { id: 'self' } });
      return out([acct('imessage', 'imessage'), acct('signal', 'signal'), acct('whatsapp', 'whatsapp')]);
    }
    if (route === 'GET chats') return out(page([...chats].sort((a, c) => last(c).localeCompare(last(a))), Number(q.get('limit') ?? 25), (c) => ({ ...c, lastActivity: last(c), preview: messages[c.id].find((m) => m.timestamp === last(c)), participants: { ...c.participants, items: c.participants.items.slice(0, 20), hasMore: c.participants.items.length > 20 } })));
    if (p[1] === 'accounts' && p[3] === 'contacts' && !p[4]) {
      lookups.push(p[2]);
      const u = p[2] === 'signal' ? signalPeople[q.get('query')] : null;
      return out({ items: [person('@signal_near:beeper.local', { fullName: 'Near match' }), ...(u ? [u] : [])] });
    }
    if (p[1] === 'accounts' && p[4] === 'list') return out(page(p[2] === 'signal' ? Object.values(signalPeople) : [], 200));
    if (route === 'POST assets/upload/base64') {
      uploads.set(`up${++n}`, { size: Buffer.from(b.content, 'base64').length, name: b.fileName, type: b.mimeType, bytes: Buffer.from(b.content, 'base64') });
      return out({ uploadID: `up${n}`, mimeType: b.mimeType });
    }
    if (p[0] === 'v0' && p[1] === 'mcp') {
      const answer = (result) => {
        const v = JSON.stringify({ jsonrpc: '2.0', id: b.id, result });
        res.writeHead(200, { 'content-type': flags.sse ? 'text/event-stream' : 'application/json', 'mcp-session-id': 's1' });
        return flags.sse ? res.write(`event: message\ndata: ${v}\n\n`) : res.end(v); // the stream stays open
      };
      if (b.method === 'initialize') return answer({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1' } });
      if (req.headers['mcp-session-id'] !== 's1') return out({ error: 'no session' }, 400);
      if (b.method.startsWith('notifications/')) return res.writeHead(202), res.end();
      if (b.method === 'tools/list') return answer({ tools: [{ name: 'search' }, ...(flags.noTool ? [] : [{ name: 'download_attachment', inputSchema: { type: 'object', properties: { chatID: { type: 'string' }, messageID: { type: 'string' }, attachmentIndex: { type: 'integer', minimum: 0 } }, required: ['chatID', 'messageID'] } }])] });
      const { chatID, messageID, attachmentIndex = 0 } = b.params.arguments;
      const a = messages[chatID]?.find((m) => m.id === messageID)?.attachments?.[attachmentIndex];
      if (flags.toolFails || !a) return answer({ isError: true, content: [{ type: 'text', text: `Could not read "/Users/x/${a?.fileName}" for message ${messageID}` }] });
      if (flags.inline) return answer({ content: [{ type: 'text', text: 'Saved.' }, { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }] });
      const path = join(mkdtempSync(join(tmpdir(), 'beeper-')), a.fileName ?? 'photo.png');
      writeFileSync(path, PNG);
      return answer({ content: [{ type: 'text', text: `Saved to ${path}` }] });
    }
    if (route === 'GET assets/serve') {
      if (flags.noServe || !/^(mxc|localmxc|file):/.test(q.get('url'))) return out({ code: 'BAD_URL' }, 400);
      // The real one serves files only from its own folder.
      if (/^file:/.test(q.get('url')) && !/BeeperTexts/.test(q.get('url'))) return out({ code: 'FORBIDDEN' }, 403);
      const up = uploads.get(q.get('url').split('/sent/')[1]);
      return res.writeHead(200, { 'content-type': 'application/octet-stream' }), res.end(up?.bytes ?? (q.get('url').endsWith('plan') ? '%PDF-1.4 plan' : PNG));
    }
    if (route === 'GET messages/search') {
      const words = q.get('query').toLowerCase().split(/\s+/);
      return out(page(Object.values(messages).flat().filter((m) => words.every((w) => m.text?.toLowerCase().includes(w))).sort((x, y) => Date.parse(y.timestamp) - Date.parse(x.timestamp)), 20));
    }
    if (route === 'POST chats') {
      if (flags.fail) return out({ code: 'NOT_SUPPORTED' }, 400);
      started.push(b);
      const id = `group-${++n}`;
      add(id, b.accountID, 'group', b.participantIDs.slice(flags.wrong).map((x) => person(x, /^\+/.test(x) ? { phoneNumber: x } : {})), [], { title: b.title });
      return out(chats.at(-1));
    }
    if (route === 'POST chats/start') {
      started.push(b);
      const phone = flags.wrong ? '+15035550199' : b.user.phoneNumber;
      let c = chats.find((x) => x.accountID === b.accountID && x.type === 'single' && x.participants.items[0].phoneNumber === phone);
      if (!c) {
        add(`new-${phone}`, b.accountID, 'single', [person(`imessage:${phone}`, { phoneNumber: phone })], []);
        c = chats.at(-1);
      }
      return out(c);
    }
    if (req.method === 'PATCH' && p[1] === 'chats') return flags.fail ? out({ code: 'NOT_SUPPORTED' }, 400) : (changes.push({ do: `patch ${p[2]}`, ...b }), out(Object.assign(chats.find((c) => c.id === p[2]), b)));
    if (req.method === 'GET' && p[1] === 'chats' && p.length === 3) return out(chats.find((c) => c.id === p[2]) ?? {});
    if (req.method === 'POST' && p[3] === 'read') return changes.push({ do: `read ${p[2]}` }), (chats.find((c) => c.id === p[2]).unreadCount = 0), (chats.find((c) => c.id === p[2]).isMarkedUnread = false), out({});
    if (req.method === 'POST' && p[3] === 'unread') return changes.push({ do: `unread ${p[2]}` }), (chats.find((c) => c.id === p[2]).isMarkedUnread = true), out({});
    const list = p[1] === 'chats' && messages[p[2]];
    if (list && p[3] === 'messages') {
      if (req.method === 'POST' && !p[4]) {
        if (flags.hang) return; // never answers
        const m = { id: String(n++), accountID: 'x', chatID: p[2], senderID: 'self', isSender: true, sortKey: String(n), type: 'TEXT', text: b.text ?? '', linkedMessageID: b.replyToMessageID, attachments: b.attachment ? [sentAs(b.attachment)] : undefined, timestamp: new Date().toISOString(), sendStatus: { status: flags.fail ? 'FAIL_PERMANENT' : 'SUCCESS', timestamp: '', ...(flags.fail ? { message: 'Not registered with iMessage' } : {}) }, pending: `p${n}` };
        list.unshift(m);
        sent.push({ chat: p[2], text: b.text, replyTo: b.replyToMessageID, photoBytes: b.attachment && uploads.get(b.attachment.uploadID).size, attachment: b.attachment });
        return out({ chatID: p[2], pendingMessageID: m.pending });
      }
      const it = p[4] && list.find((m) => m.id === p[4]);
      if (it && req.method !== 'GET') {
        if (flags.fail) return out({ code: 'NOT_SUPPORTED' }, 400);
        changes.push({ do: route.replace(/^(\w+) .*messages/, '$1'), ...b, ...Object.fromEntries(q) });
        if (p[5] === 'reactions') {
          it.reactions = (it.reactions ?? []).filter((r) => r.participantID !== 'self');
          if (req.method === 'POST') it.reactions.push({ id: 'self', participantID: 'self', reactionKey: b.reactionKey, emoji: true });
        } else if (req.method === 'PUT') Object.assign(it, { text: b.text, editedTimestamp: new Date().toISOString() });
        else it.isDeleted = true;
        return out({ success: true });
      }
      if (p[4]) return out(list.find((m) => m.id === p[4] || m.pending === p[4]) ?? {}, 200);
      return out(page(list, 20));
    }
    out({ code: 'NOT_FOUND' }, 404);
  })
  .listen(PORT, () => console.log(`Mock Beeper on http://localhost:${PORT}`));
