import type { AccountRow, Card, CardEdit, Env, Group } from '../types';

/**
 * A contacts backend: Google today; CardDAV and iCloud later.
 * Ligature keeps the provider's own record (`raw`) as a cache and shows it through `toCard`.
 * Writes always carry the provider's version tag (`etag`), so a stale copy can never
 * overwrite a newer change.
 */
export interface ProviderContact {
  providerContactId: string;
  etag: string;
  deleted: boolean;
  /** Ligature IDs found in the provider's hidden per-app data. Usually 0 or 1; >1 after a merge. */
  linkIds: string[];
  raw: unknown;
}

export interface SyncResult {
  contacts: ProviderContact[];
  /** True when this was a full listing, so anything not returned has been deleted. */
  full: boolean;
  syncToken: string | null;
  groups: Group[];
}

/** Which contact (by position) each single-valued part of a merge comes from. */
export interface MergePick {
  name: number;
  organization: number;
  birthday: number;
  /** −1 keeps every contact’s notes. */
  notes: number;
}

/** One part of a contact (its phones, say) that an edit changed, exactly as the provider holds it. */
export interface PartChange {
  key: string;
  /** What to call it on screen. */
  label: string;
  before: unknown[];
  after: unknown[];
}

export interface ProviderCtx {
  env: Env;
  db: D1Database;
  account: AccountRow;
}

export interface CachedContact {
  providerContactId: string;
  etag: string;
  raw: unknown;
}

/** Something a contact gains. */
export interface Added {
  label: string;
  value: string;
  photo?: string;
}
/** Both have one: this contact’s (`real`), the other’s, or, where that’s possible, both. */
export interface Choice {
  key: string;
  label: string;
  real: string;
  other: string;
  both: boolean;
  pick: 'real' | 'other' | 'both';
  photos?: [string, string];
}
export type Picks = Record<string, unknown>;
export interface AddResult {
  before: unknown;
  after: unknown;
  adds: Added[];
  choices: Choice[];
  /** Whether the other’s photo goes on this contact. */
  usePhoto: boolean;
}

export interface Provider {
  id: string;
  name: string;
  toCard(raw: unknown): Card;
  /** Give up access to the account, for good. False if the provider didn’t confirm it. */
  disconnect(env: Env, account: AccountRow): Promise<boolean>;
  sync(ctx: ProviderCtx, syncToken: string | null): Promise<SyncResult>;
  get(ctx: ProviderCtx, providerContactId: string): Promise<ProviderContact>;
  update(ctx: ProviderCtx, contact: CachedContact, edit: CardEdit): Promise<ProviderContact>;
  create(ctx: ProviderCtx, edit: CardEdit, linkId: string): Promise<ProviderContact>;
  /** Store Ligature's ID in the contact's hidden per-app data. */
  setLink(ctx: ProviderCtx, contact: CachedContact, linkId: string): Promise<ProviderContact>;
  /** Replace the contact’s photo. `jpegBase64` is the image, base64-encoded. */
  setPhoto(ctx: ProviderCtx, contact: CachedContact, jpegBase64: string): Promise<ProviderContact>;
  deletePhoto(ctx: ProviderCtx, contact: CachedContact): Promise<ProviderContact>;
  /** The contact’s current photo as base64 (with its media type), as large as the provider has up to `px`. */
  photo(raw: unknown, px: number): Promise<{ base64: string; type: string } | null>;
  /**
   * Delete contacts, but only those still at the etag we have: anything changed in the
   * provider since our last sync is left alone and reported in `changed`.
   */
  deleteContacts(ctx: ProviderCtx, contacts: CachedContact[]): Promise<{ deleted: string[]; changed: string[]; gone: string[] }>;
  /**
   * Everything the provider has on a contact (every field, not just the ones Ligature shows),
   * plus its photo, so it can be archived and later recreated exactly.
   */
  snapshot(ctx: ProviderCtx, providerContactId: string): Promise<{ raw: unknown; photo: string | null }>;
  /** Recreate an archived contact, on the lists in `groupIds` that still exist. */
  restore(ctx: ProviderCtx, raw: unknown, photo: string | null, linkId: string, groupIds: string[]): Promise<ProviderContact>;
  /** A draft: a contact in the provider’s shape that only Ligature has (until it’s made real with `restore`). */
  draftRaw(edit: CardEdit): unknown;
  editDraft(raw: unknown, edit: CardEdit): unknown;
  setDraftPhoto(raw: unknown, jpegBase64: string | null): unknown;
  setDraftGroups(raw: unknown, groupIds: string[]): unknown;
  /**
   * Several contacts as one, in the provider’s shape: every distinct phone, email, address and
   * so on from all of them (the first contact’s first), and the name, organization, birthday and
   * notes from the contact `pick` says (notes −1: all of them, one after another). Lists are
   * combined too. Nothing is written.
   */
  mergeRaw(raws: unknown[], pick: MergePick): unknown;
  /** Write a merged contact (from `mergeRaw`, or the copy from before a merge, to undo it) over `contact`, with its etag. Leaves the photo and lists. */
  writeMerged(ctx: ProviderCtx, contact: CachedContact, raw: unknown): Promise<ProviderContact>;
  /** The parts an edit can change that differ between two copies of a contact, ignoring what the provider fills in itself. */
  changes(before: unknown, after: unknown): PartChange[];
  /**
   * A copy of the contact with some parts replaced (by key, as `changes` gave them). Nothing is
   * written. To write it, pass `own`: that leaves out entries that aren’t the contact’s own, such
   * as an email shown from the person’s Google profile, which would otherwise be copied in.
   */
  withParts(raw: unknown, parts: Record<string, unknown[]>, own?: boolean): unknown;
  /** Fresh copies of several contacts (ones not found are left out). */
  getMany(ctx: ProviderCtx, providerContactIds: string[]): Promise<ProviderContact[]>;
  /**
   * Each contact’s raw data with the fields sync leaves out (custom fields, chat handles…) added,
   * for merging without losing them. Throws if any is gone.
   */
  withUnsynced(ctx: ProviderCtx, contacts: CachedContact[]): Promise<Record<string, unknown>[]>;

  // Moving to another account. All take contacts from withUnsynced.
  /** One contact with what it’s missing added from another, and what to choose where both have something. */
  addMissing(raw: unknown, other: unknown, picks: Picks): AddResult;
  /** Undo that, from how the contact is now, leaving alone whatever changed since. */
  takeBack(raw: unknown, fields: Record<string, { before: unknown[]; after: unknown[] }>): { before: unknown; after: unknown; kept: boolean };
  /** The parts of a contact that differ between two copies (every one that can be written). */
  differences(before: unknown, after: unknown): Record<string, { before: unknown[]; after: unknown[] }>;
  /** A contact without what the person shows on their own public profile. */
  ownParts(raw: unknown): Record<string, unknown>;

  // Lists (Google calls them labels or contact groups).
  listGroups(ctx: ProviderCtx): Promise<Group[]>;
  /** Who’s on a list: each contact’s ID there, and whether that’s everyone. */
  groupMembers(ctx: ProviderCtx, groupId: string): Promise<{ ids: string[]; complete: boolean }>;
  createGroup(ctx: ProviderCtx, name: string): Promise<Group>;
  renameGroup(ctx: ProviderCtx, groupId: string, name: string): Promise<Group>;
  /** Delete a list but not its contacts. Returns the contacts that were in it. */
  deleteGroup(ctx: ProviderCtx, groupId: string): Promise<string[]>;
  /** Add and remove contacts. Returns the contacts the provider couldn’t find. */
  modifyGroup(ctx: ProviderCtx, groupId: string, add: string[], remove: string[]): Promise<string[]>;
}
