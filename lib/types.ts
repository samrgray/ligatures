export interface Env {
  DB: D1Database;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Optional base64 32-byte key. If unset, a key is derived from GOOGLE_CLIENT_SECRET. */
  TOKEN_ENCRYPTION_KEY?: string;
  /** The previous TOKEN_ENCRYPTION_KEY, while changing it. */
  TOKEN_ENCRYPTION_KEY_OLD?: string;
  /** "true" if Google hasn’t verified this copy, to explain the warning it shows. */
  GOOGLE_UNVERIFIED?: string;
  /** "first" (default), "invite" or "open". */
  ALLOW_SIGNUPS?: string;
  /** Codes that let someone new in when ALLOW_SIGNUPS is "invite", separated by commas. A secret. */
  INVITE_CODES?: string;
  /** The most people who can have an account, for "invite" and "open". No limit if unset. */
  MAX_USERS?: string;
  /** The most requests one person can make in a minute. No limit if unset. */
  REQUESTS_PER_MINUTE?: string;
  /** Parts to switch off, separated by commas: "ai", "gmail" (lib/features.ts). */
  FEATURES_OFF?: string;
  /** Endpoint overrides, used only for local testing against a mock. */
  GOOGLE_AUTH_URL?: string;
  GOOGLE_TOKEN_URL?: string;
  GOOGLE_REVOKE_URL?: string;
  GOOGLE_API_URL?: string;
  GOOGLE_GMAIL_URL?: string;
  /** A Nominatim-compatible geocoder. Defaults to OpenStreetMap’s. */
  GEOCODER_URL?: string;
  /** Contact for the geocoder’s User-Agent, as OpenStreetMap’s policy asks. */
  GEOCODER_CONTACT?: string;
  /** Apple push (APNs) for reminders: the key’s ID, your team ID, and the .p8 key’s text. */
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_KEY?: string;
  /** The iOS app’s bundle ID. Defaults to com.samrgray.ligature. */
  APNS_TOPIC?: string;
  /**
   * Keys for the AI that reads notes for Log Updates (lib/ai). Either is enough; with neither,
   * that’s off. Which service and model to use is picked in Settings.
   */
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  /** Any service that speaks OpenAI’s chat completions API, up to and including /v1. */
  OPENAI_BASE_URL?: string;
  /** Used only for local testing against a mock. */
  ANTHROPIC_BASE_URL?: string;
  /** The relay to your Mac (workers/relay), for Signal, iMessage and texts. Optional. */
  RELAY?: DurableObjectNamespace;
}

export interface UserRow {
  id: string;
  display_name: string | null;
  /** Unused; left from an earlier read-only switch. */
  read_only: number;
  /** JSON: table columns and sort. */
  prefs: string | null;
  created_at: number;
}

export interface AccountRow {
  id: string;
  user_id: string;
  provider: string;
  provider_account_id: string;
  label: string | null;
  credentials_enc: string | null;
  sync_token: string | null;
  groups_json: string | null;
  last_synced_at: number | null;
  /** Space-separated OAuth scopes the account has granted. */
  scopes: string | null;
  created_at: number;
}

export interface ContactRow {
  id: string;
  user_id: string;
  account_id: string;
  provider_contact_id: string;
  etag: string | null;
  display_name: string | null;
  sort_key: string | null;
  data_json: string | null;
  link_stamped: number;
  merged_into: string | null;
  deleted_at: number | null;
  archived_at?: number | null;
  /** 1 for a draft: only in Ligature, not (yet) in the provider. */
  draft?: number;
  updated_at: number;
  created_at: number;
}

export interface Data extends Record<string, unknown> {
  user: UserRow | null;
}

/** A labelled value: a phone number, email, URL, address, relation. */
export interface Labeled {
  value: string;
  label: string;
}

/** A postal address: the formatted text in `value`, plus its parts for editing. */
export interface Address extends Labeled {
  street: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

/** Provider-neutral view of a contact. Every provider maps its own record to this. */
export interface Card {
  givenName: string;
  familyName: string;
  displayName: string;
  organization: string;
  title: string;
  phones: Labeled[];
  emails: Labeled[];
  urls: Labeled[];
  addresses: Address[];
  relations: Labeled[];
  events: Labeled[];
  birthday: string;
  /** MM-DD, for sorting by birthday regardless of year. Empty if unknown. */
  birthdayKey: string;
  notes: string;
  photoUrl: string;
  groups: string[];
  /** When the provider last changed this contact (ISO time), if it says. */
  modifiedAt?: string;
}

/** The parts of a Card the app can write back to a provider. */
export interface CardEdit {
  givenName?: string;
  familyName?: string;
  organization?: string;
  title?: string;
  phones?: Labeled[];
  emails?: Labeled[];
  urls?: Labeled[];
  addresses?: Omit<Address, 'value'>[];
  notes?: string;
  /** New contacts only: lists to put them on. */
  groups?: string[];
}

export interface Group {
  id: string;
  name: string;
  system: boolean;
  /** Only in Ligatures: syncing is off (lib/lists.ts). */
  local?: boolean;
  /** Syncing is off, but the label it was is still in Google. */
  label?: boolean;
}
