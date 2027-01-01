// The app migrates its own D1 database on first request, so a fresh deploy
// (Cloudflare Git deploy or self-hosted) needs no manual migration step.
// Append new migrations; never edit old ones.
// Backups (functions/api/backup.ts) include every table with a user_id column, so give new
// tables of your data one; anything secret or disposable goes in that file’s skip lists.

const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      display_name TEXT,
      read_only INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
    `CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      provider_account_id TEXT NOT NULL,
      label TEXT,
      credentials_enc TEXT,
      sync_token TEXT,
      groups_json TEXT,
      last_synced_at INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE (provider, provider_account_id)
    )`,
    `CREATE INDEX IF NOT EXISTS accounts_user ON accounts(user_id)`,
    `CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      provider_contact_id TEXT NOT NULL,
      etag TEXT,
      display_name TEXT,
      sort_key TEXT,
      data_json TEXT,
      link_stamped INTEGER NOT NULL DEFAULT 0,
      merged_into TEXT,
      deleted_at INTEGER,
      updated_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS contacts_live_pcid ON contacts(account_id, provider_contact_id)
      WHERE deleted_at IS NULL AND merged_into IS NULL`,
    `CREATE INDEX IF NOT EXISTS contacts_user_sort ON contacts(user_id, sort_key)`,
    `CREATE TABLE IF NOT EXISTS field_defs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'text',
      position INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS field_defs_user ON field_defs(user_id, position)`,
    `CREATE TABLE IF NOT EXISTS field_values (
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      field_id TEXT NOT NULL REFERENCES field_defs(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (contact_id, field_id)
    )`,
    `CREATE INDEX IF NOT EXISTS field_values_user ON field_values(user_id)`,
    `CREATE TABLE IF NOT EXISTS oauth_states (
      id TEXT PRIMARY KEY,
      verifier TEXT NOT NULL,
      user_id TEXT,
      created_at INTEGER NOT NULL
    )`,
  ],
  [
    // Messaging: which scopes each account granted (Gmail sending is opt-in), what an OAuth
    // round trip is for, and a log of messages sent to each contact.
    `ALTER TABLE accounts ADD COLUMN scopes TEXT`,
    `ALTER TABLE oauth_states ADD COLUMN purpose TEXT`,
    `ALTER TABLE oauth_states ADD COLUMN account_id TEXT`,
    `CREATE TABLE IF NOT EXISTS interactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      mode TEXT NOT NULL,
      subject TEXT,
      body TEXT,
      occurred_at INTEGER NOT NULL,
      batch_id TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS interactions_contact ON interactions(contact_id, occurred_at)`,
  ],
  [
    // Per-user display settings: table columns, widths and sort.
    `ALTER TABLE users ADD COLUMN prefs TEXT`,
  ],
  [
    // “Last talked” is gone: nobody keeps it up by hand, and Ligature only saw its own messages.
    // (The old message log stays in the interactions table, unused.)
    `DELETE FROM field_values WHERE field_id IN (SELECT id FROM field_defs WHERE label = 'Last talked' AND type = 'date')`,
    `DELETE FROM field_defs WHERE label = 'Last talked' AND type = 'date'`,
  ],
  [
    // The iOS app: sign-in hands it a one-time code (bound to the app’s PKCE challenge),
    // which it trades for a session token sent as a bearer header.
    `ALTER TABLE oauth_states ADD COLUMN app_challenge TEXT`,
    `CREATE TABLE IF NOT EXISTS app_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
  ],
  [
    // Relationships between your contacts, kept only in Ligature. For one-way kinds (parent,
    // manager), a is the parent or manager. `combined` shows the people as one entry in the list.
    `CREATE TABLE IF NOT EXISTS relationships (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      a_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      b_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      label TEXT,
      combined INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS relationships_user ON relationships(user_id)`,
  ],
  [
    // Built-in fields have a key: Neighborhood places people without a street address on the map.
    `ALTER TABLE field_defs ADD COLUMN key TEXT`,
    `INSERT INTO field_defs (id, user_id, label, type, position, created_at, key)
       SELECT lower(hex(randomblob(16))), u.id, 'Neighborhood', 'text',
         (SELECT COALESCE(MAX(position), -1) + 1 FROM field_defs f WHERE f.user_id = u.id), CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'neighborhood'
       FROM users u WHERE NOT EXISTS (SELECT 1 FROM field_defs f WHERE f.user_id = u.id AND f.key = 'neighborhood')`,
    // Places looked up on OpenStreetMap, so each address is only looked up once.
    `CREATE TABLE IF NOT EXISTS geocodes (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      query TEXT NOT NULL,
      status TEXT NOT NULL,
      lat REAL,
      lng REAL,
      place TEXT,
      tried_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, query)
    )`,
  ],
  [
    // Your own pins on the map: places you searched for and labelled.
    `CREATE TABLE IF NOT EXISTS pins (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      address TEXT,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS pins_user ON pins(user_id)`,
  ],
  [
    // The archive: contacts taken out of Google but kept whole in Ligature, to restore later.
    // The contacts row stays (with your fields and relationships); archives holds everything
    // Google had, the lists they were on, and their photo.
    `ALTER TABLE contacts ADD COLUMN archived_at INTEGER`,
    `CREATE TABLE IF NOT EXISTS archives (
      contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      person_json TEXT NOT NULL,
      groups_json TEXT NOT NULL,
      photo TEXT,
      archived_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS archives_user ON archives(user_id)`,
  ],
  [
    // Built-in “On Signal” checkbox: puts a Signal button on the contact.
    `INSERT INTO field_defs (id, user_id, label, type, position, created_at, key)
       SELECT lower(hex(randomblob(16))), u.id, 'On Signal', 'checkbox',
         (SELECT COALESCE(MAX(position), -1) + 1 FROM field_defs f WHERE f.user_id = u.id), CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'signal'
       FROM users u WHERE NOT EXISTS (SELECT 1 FROM field_defs f WHERE f.user_id = u.id AND f.key = 'signal')`,
  ],
  [
    // Built-in “Signal username”: when filled in, the Signal button uses it instead of the phone number.
    `INSERT INTO field_defs (id, user_id, label, type, position, created_at, key)
       SELECT lower(hex(randomblob(16))), u.id, 'Signal username', 'text',
         (SELECT COALESCE(MAX(position), -1) + 1 FROM field_defs f WHERE f.user_id = u.id), CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'signal_username'
       FROM users u WHERE NOT EXISTS (SELECT 1 FROM field_defs f WHERE f.user_id = u.id AND f.key = 'signal_username')`,
  ],
  [
    // List-specific fields: shown only on people in that list (and as columns when you view it).
    // list_name keeps the list’s name for when the list itself is deleted.
    `ALTER TABLE field_defs ADD COLUMN account_id TEXT`,
    `ALTER TABLE field_defs ADD COLUMN list_id TEXT`,
    `ALTER TABLE field_defs ADD COLUMN list_name TEXT`,
  ],
  [
    // Drafts: contacts only in Ligature, not (yet) in Google. Their provider ID is "draft:<id>".
    `ALTER TABLE contacts ADD COLUMN draft INTEGER NOT NULL DEFAULT 0`,
  ],
  [
    // The uncropped photo behind each photo cropped in Ligature, and the crop, so it can be
    // changed later. photo_key is a hash of the photo the crop made: once the contact’s photo
    // changes anywhere else, the original no longer applies and is dropped.
    `CREATE TABLE IF NOT EXISTS photo_originals (
      contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      image TEXT NOT NULL,
      crop_json TEXT NOT NULL,
      photo_key TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS photo_originals_user ON photo_originals(user_id)`,
  ],
  [
    // @-mentions: who each “@Name” in a contact’s notes or text fields points to, so links
    // survive renames (and the text is rewritten to the new name). source: 'notes' or 'f:<field id>'.
    `CREATE TABLE IF NOT EXISTS mentions (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      name TEXT NOT NULL,
      target_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (contact_id, source, name)
    )`,
    `CREATE INDEX IF NOT EXISTS mentions_user ON mentions(user_id)`,
    `CREATE INDEX IF NOT EXISTS mentions_target ON mentions(target_id)`,
  ],
  [
    // Reminders about a contact: when (ms since epoch) and a note. The iOS app turns the open
    // ones into notifications on the phone. done_at is set once you’ve dealt with it.
    `CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      due_at INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      done_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS reminders_user ON reminders(user_id, due_at)`,
  ],
  [
    // Push: sent_at is when the reminder’s notification went out from the server.
    `ALTER TABLE reminders ADD COLUMN sent_at INTEGER`,
    `CREATE INDEX IF NOT EXISTS reminders_due ON reminders(due_at) WHERE done_at IS NULL AND sent_at IS NULL`,
    // Phones signed in to Ligatures that get reminders as push notifications (APNs device tokens).
    `CREATE TABLE IF NOT EXISTS devices (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      env TEXT NOT NULL DEFAULT 'production',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id)`,
  ],
  [
    // Name pronunciation: a built-in text field (“shi-VAWN”), first among your fields…
    `INSERT INTO field_defs (id, user_id, label, type, position, created_at, key)
       SELECT lower(hex(randomblob(16))), u.id, 'Pronunciation', 'text',
         (SELECT COALESCE(MIN(position), 1) - 1 FROM field_defs f WHERE f.user_id = u.id), CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'pronunciation'
       FROM users u WHERE NOT EXISTS (SELECT 1 FROM field_defs f WHERE f.user_id = u.id AND f.key = 'pronunciation')`,
    // …and a short recording of the name being said: base64 audio (WAV from the web, AAC from
    // the iPhone, both play everywhere), its MIME type and length in seconds.
    `CREATE TABLE IF NOT EXISTS pronunciations (
      contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      audio TEXT NOT NULL,
      type TEXT NOT NULL,
      seconds REAL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS pronunciations_user ON pronunciations(user_id)`,
  ],
  [
    // Merges made in Ligatures, so they can be undone: who was folded into contact_id (their
    // whole copies are in archives), the survivor as it was before (and its photo, if the merge
    // changed it), its etag right after, and which of your data moved (undo_json).
    `CREATE TABLE IF NOT EXISTS merges (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      merged_json TEXT NOT NULL,
      before_json TEXT NOT NULL,
      before_photo TEXT,
      after_etag TEXT,
      undo_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      undone_at INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS merges_contact ON merges(contact_id, created_at)`,
  ],
  [
    // Log Updates: when you last saw someone, and where. A field of your own that’s already
    // doing the job becomes the built-in one, values and all; otherwise it’s added.
    `UPDATE field_defs SET key = 'last_seen' WHERE id IN (
       SELECT MIN(id) FROM field_defs WHERE key IS NULL AND list_id IS NULL AND type = 'date'
         AND lower(trim(label)) IN ('last seen', 'last saw', 'last seen on') GROUP BY user_id)`,
    `INSERT INTO field_defs (id, user_id, label, type, position, created_at, key)
       SELECT lower(hex(randomblob(16))), u.id, 'Last seen', 'date',
         (SELECT COALESCE(MAX(position), -1) + 1 FROM field_defs f WHERE f.user_id = u.id), CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'last_seen'
       FROM users u WHERE NOT EXISTS (SELECT 1 FROM field_defs f WHERE f.user_id = u.id AND f.key = 'last_seen')`,
    `UPDATE field_defs SET key = 'last_seen_at' WHERE id IN (
       SELECT MIN(id) FROM field_defs WHERE key IS NULL AND list_id IS NULL AND type = 'text'
         AND lower(trim(label)) IN ('last seen at', 'last saw at') GROUP BY user_id)`,
    `INSERT INTO field_defs (id, user_id, label, type, position, created_at, key)
       SELECT lower(hex(randomblob(16))), u.id, 'Last seen at', 'text',
         (SELECT COALESCE(MAX(position), -1) + 1 FROM field_defs f WHERE f.user_id = u.id), CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'last_seen_at'
       FROM users u WHERE NOT EXISTS (SELECT 1 FROM field_defs f WHERE f.user_id = u.id AND f.key = 'last_seen_at')`,
  ],
  [
    // The Mac whose Signal, iMessage and texts Ligatures shows (one per person). Messages
    // themselves are never stored: only that a Mac is connected, and a hash of its key.
    `CREATE TABLE IF NOT EXISTS macs (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    // One-time codes for connecting a Mac.
    `CREATE TABLE IF NOT EXISTS mac_codes (
      code_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    )`,
  ],
  [
    // Signed-in devices in Settings: what each sign-in is on, and when it was last used (to the hour).
    `ALTER TABLE sessions ADD COLUMN device TEXT`,
    `ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER`,
    // Which sign-in a phone’s push notifications belong to, so ending it stops them.
    `ALTER TABLE devices ADD COLUMN session_id TEXT`,
  ],
  [
    // Edits made in Ligatures, kept for 30 days so they can be undone (lib/edits.ts): only the
    // parts that changed, before and after, plus the photo that was there if that changed.
    `CREATE TABLE IF NOT EXISTS edits (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      changes_json TEXT NOT NULL,
      before_photo TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      undone_at INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS edits_contact ON edits(contact_id, updated_at)`,
    `CREATE INDEX IF NOT EXISTS edits_user ON edits(user_id, updated_at)`,
  ],
  [
    // What moving to another account changed in Google (lib/move.ts), kept for 30 days so it can
    // be undone: 'details' and 'photo' added to a contact, contacts 'created', and 'list's joined.
    `CREATE TABLE IF NOT EXISTS move_changes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      change_json TEXT NOT NULL,
      before_photo TEXT,
      created_at INTEGER NOT NULL,
      undone_at INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS move_changes_user ON move_changes(user_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS move_changes_contact ON move_changes(contact_id)`,
  ],
  [
    // A copy of everything as it was just before a move, to go back to for 30 days
    // (lib/restore.ts): the account it disconnected, and each row of each table, in order of its columns.
    `CREATE TABLE IF NOT EXISTS restore_points (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_json TEXT NOT NULL,
      prefs TEXT,
      tables_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS restore_rows (
      point_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      table_name TEXT NOT NULL,
      row_json TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS restore_rows_user ON restore_rows(user_id, point_id, table_name)`,
  ],
  [
    // Lists that don’t sync to Google, and who’s on them (lib/lists.ts). google_id is the label
    // the list was, if that was left in Google; sync leaves it out.
    `CREATE TABLE IF NOT EXISTS local_lists (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      google_id TEXT,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS local_lists_account ON local_lists(account_id)`,
    `CREATE TABLE IF NOT EXISTS list_members (
      list_id TEXT NOT NULL REFERENCES local_lists(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (list_id, contact_id)
    )`,
    `CREATE INDEX IF NOT EXISTS list_members_contact ON list_members(contact_id)`,
    `CREATE INDEX IF NOT EXISTS list_members_user ON list_members(user_id)`,
  ],
];

let ready: Promise<void> | null = null;

export function ensureSchema(db: D1Database): Promise<void> {
  if (!ready) {
    ready = migrate(db).catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

async function migrate(db: D1Database): Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`).run();
  const row = await db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).first<{ value: string }>();
  let version = row ? Number(row.value) : 0;
  while (version < MIGRATIONS.length) {
    const stmts = MIGRATIONS[version].map((sql) => db.prepare(sql));
    version += 1;
    stmts.push(
      db.prepare(`INSERT INTO meta (key, value) VALUES ('schema_version', ?1)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(String(version)),
    );
    await db.batch(stmts);
  }
}

export const DEFAULT_FIELDS: { label: string; type: string; key?: string }[] = [
  { label: 'Pronunciation', type: 'text', key: 'pronunciation' },
  { label: 'How we met', type: 'text' },
  { label: 'Neighborhood', type: 'text', key: 'neighborhood' },
  { label: 'On Signal', type: 'checkbox', key: 'signal' },
  { label: 'Signal username', type: 'text', key: 'signal_username' },
  { label: 'Follow up', type: 'date' },
  { label: 'Interests', type: 'text' },
  { label: 'Private notes', type: 'longtext' },
  { label: 'Last seen', type: 'date', key: 'last_seen' },
  { label: 'Last seen at', type: 'text', key: 'last_seen_at' },
];

/** Relationship kinds. parent and manager are one-way: a is the parent or manager of b. */
export const RELATIONSHIP_KINDS = ['spouse', 'partner', 'parent', 'sibling', 'relative', 'friend', 'colleague', 'manager', 'other'] as const;

export const FIELD_TYPES = ['text', 'longtext', 'date', 'url', 'checkbox'] as const;
