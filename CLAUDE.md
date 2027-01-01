# Ligatures

A personal CRM on top of Google Contacts. Contacts sync two ways with Google; extra fields (“your fields”), lists, relationships, pins, drafts and other Ligatures-only data live in Ligatures and never sync back to Google, iPhone or Mac.

Two apps share one backend:

- **Web app**: Cloudflare Pages + Functions + D1. Every push to `main` auto-deploys.
- **iOS app**: native SwiftUI, built on GitHub’s Macs and shipped to TestFlight. Intended to replace the iOS Contacts app.

Repo: `samrgray/ligatures` (renamed from `samrgray/ligature`; GitHub redirects the old name). Public, so no secrets in code or history.

The app is called **Ligatures** in everything people see. Internal names stay `ligature` on purpose (the repo itself was renamed): the bundle ID `com.samrgray.ligature`, the `ligature://auth` sign-in link, the Cloudflare project (`ligature-50o.pages.dev`), the D1 database, browser storage keys, and the Swift target and folder names. Renaming those would break sign-in or make App Store Connect treat it as a new app.

## Layout

```
functions/api/      HTTP routes (Pages Functions): auth, contacts, fields, lists, map, messages,
                    pins, relationships, archive, backup, prefs, sync, session, ai, updates, account,
                    mac, chats, sessions
lib/                server code: schema.ts (D1 tables), session, sync engine, crypto, geo, email
lib/providers/      contacts backends behind one interface (google.ts today)
lib/ai/             AI services behind one interface (claude.ts, openai.ts), used by Log Updates
public/             web front end, no build step: app.js, app.css, map.js, messaging.js,
                    relations.js, theme.js, vendor/
                    about.html, privacy.html, terms.html: public pages Google’s sign-in settings
                    link to, about Sam’s copy only; keep the privacy page true when data use changes
ios/                SwiftUI app; project.yml (XcodeGen), Ligature/, LigatureUITests/
scripts/            mock-google.mjs (fake OAuth + People API), make-test-contacts.py,
                    mock-beeper.mjs (fake Beeper API), mock-signal-cli.mjs
friends/            settings and setup steps for the copy friends use
mac-reader/         Ligatures Attachments, the small Mac program that opens iMessage photos and files
workers/relay/      Durable Object that passes requests to Sam’s Mac and back (Signal, iMessage, texts)
workers/reminders/  cron Worker (every minute) that sends due reminders as APNs pushes; shares D1
.github/workflows/  ios.yml, reminders-worker.yml (deploys workers/reminders),
                    friends.yml (deploys the friends’ copy, once it’s set up)
```

## Architecture rules

- **Google People API**, server-side OAuth (authorization code flow, PKCE, refresh tokens), contacts scope only at sign-in. Gmail send and read are asked for separately, when someone turns them on.
- **Email history** on a contact is fetched live from Gmail (`lib/providers/gmail.ts`) and never stored: no message text in D1, logs or the backup. Keep it that way for Signal and iMessage too. A reply, reply to all or forward goes to exactly the addresses on screen. An email’s own design shows only in a sandboxed frame (`messages/formatted.ts`) with scripts off, and pictures from other servers off until asked for.
- **Signal, iMessage and texts** come live from a Mac running Beeper. `public/mac/helper.mjs` (installed by `public/mac/install.sh`) keeps a WebSocket open to `workers/relay`; `lib/mac.ts` asks it for history or to send. Everything Beeper-specific stays in the helper’s `Beeper` class. The helper only answers for the contact’s own numbers and addresses: their one-to-one chats and the groups they’re in. For the Messages page (`public/inbox.js`, `chats/inbox.ts`, `messages/inbox.ts`) it gets everyone’s and answers only with conversations that include one of them. What each chat allows (reactions, edits, unsending) comes from Beeper’s own capabilities, in `extras`. Opening a conversation from the Messages page marks it read; opening a contact’s card doesn’t. On the web it opens on its own (`S.thread`, `renderThread`, `chatAlone`, `mailAlone`), showing only that conversation, with a button to the card of each person in it; its key is kept in `history.state`, never the address, since it can hold a phone number. A contact’s card has two tabs, Details and Messages, and the second splits into Messages and Emails as the Messages page does; neither loads until its tab is open (`messageKinds`, `ContactDetailView.messagesTab`). Signal and texts with one person are separate conversations there (iOS: `ChatModel.only`), but together on their card, where you pick which to send with. Messages on a Mac keeps a thread each for iMessage, SMS and RCS with one number, and Beeper lists each but sends to the number either way: they’re one choice and one conversation, with the thread IDs in `chats` (`family` in the helper, `oneEach` in `chats/history.ts`), and a reply goes to the message’s own thread. Never say a message wasn’t sent unless that’s certain (`unsure`). When you change the helper, raise `VERSION` there and `HELPER_VERSION` in `lib/mac.ts`: Settings then offers Sam a command (`public/mac/update.sh`) that updates the Mac, which doesn’t update itself. Voice messages, video and files (up to 40 MB) stream through the relay and aren’t kept. A new group (`chats/start.ts`) gets its first message only once Beeper confirms it has exactly the people picked. Search (`chats/search.ts`, `messages/inbox?q=`) runs on the Mac and in Gmail, and shows only conversations with contacts. Beeper won’t serve files from Messages’ own folder (its API and MCP tool both refuse) and macOS keeps that folder private, so iMessage photos and files come through **Ligatures Attachments** (`mac-reader/reader.c`, set up by `public/mac/attachments.sh`), a tiny sandboxed program that alone holds Full Disk Access. Never ask for that permission for the helper’s node. Changing anything in `mac-reader/` makes macOS drop the permission on Sam’s Mac, so don’t unless it’s needed; `mac-reader.yml` builds and tests it on an Intel Mac, and its output goes in `public/mac/attachments.tar.gz` with its checksum in `attachments.sh`. Typing indicators are two optional extras, off by default and independent (`public/mac/typing.mjs`, turned on by `typing.sh`): signal-cli for Signal (with its own Java in the helper’s folder, never Homebrew: Sam’s Mac is an Intel one, which Homebrew has dropped), BlueBubbles for iMessage. iMessage needs macOS protections off; no script of ours may change those. `scripts/mock-signal-cli.mjs` stands in for signal-cli. To run it locally: `npx wrangler dev` in `workers/relay`, `wrangler pages dev --do RELAY=Relay@ligature-relay`, and `node scripts/mock-beeper.mjs`.
- Each contact’s Ligatures data is keyed to Google’s contact ID, and Ligatures’s own ID is also stamped into the contact’s `clientData` so links survive merges.
- **Send the etag on every write.** Never overwrite a newer change in Google. There is deliberately no read-only switch: two-way sync is the point of the app.
- **Providers:** Google is one provider among future ones (CardDAV, iCloud). Don’t write Google-specific logic outside `lib/providers/`.
- **Every record belongs to a user.** The app must keep working self-hosted (`ALLOW_SIGNUPS` in `wrangler.toml`).
- **A copy for other people** is set up in `wrangler.toml` and secrets, never by forking code: `ALLOW_SIGNUPS=invite` with `INVITE_CODES`, `MAX_USERS`, `REQUESTS_PER_MINUTE` (`lib/limits.ts`), and `FEATURES_OFF` (`lib/features.ts`; a new AI or Gmail route must call `requireFeature`). All unset means Sam’s own copy: no limits, everything on. The friends’ copy is `friends/wrangler.toml` (its own database and Google project), deployed by `friends.yml`; `friends/README.md` has the setup.
- **Schema** lives in `lib/schema.ts` (`CREATE TABLE IF NOT EXISTS …` plus migrations). The JSON backup (`functions/api/backup.ts`) picks up new tables automatically; keep it that way.
- **Deleting an account** (`lib/account.ts`) also finds tables by itself: give any table holding someone’s data a `user_id` column, and both the backup and deletion will cover it. It never touches contacts in Google.
- **Moving to another Google account** (`lib/move.ts`, `public/move.js`, web only): with two accounts connected, Settings › Accounts moves Ligatures-only data to the same people in the other account and disconnects the first, in one transaction. Before that it adds the Google details they’re missing (`lib/providers/google-add.ts`), never replacing one without being told to; each addition is noted in `move_changes` first and can be undone for 30 days. The same transaction first copies every row you have (`lib/restore.ts`, tables found by themselves, `restore_points` and `restore_rows`), so Settings › Accounts › Restore can put everything back for 30 days; the old account’s access is given up only when that copy goes. Restoring leaves sign-ins, phones, the Mac and Google alone. A new table that refers to contacts, lists or accounts must be handled there too.
- **What sync fetches** (`PERSON_FIELDS` in `google.ts`) must not change: Google’s etags depend on it. Merging gets the other fields with `withUnsynced`.
- **Log Updates** (say or type a note; an AI turns it into changes per person; you check them, then they’re made): `lib/updates.ts` holds the prompt and cleanup, `functions/api/updates/parse.ts` saves nothing, `apply.ts` makes checked changes to one person. The AI only ever gets the note, contacts’ names and companies, and field and list names. Service and model are picked in Settings (`prefs.ai`); don’t write service-specific code outside `lib/ai/`. Keys are Cloudflare secrets. Cloudflare Pages deploys without installing packages, so server code can’t import from npm. Last seen and Last seen at are built-in fields; each sighting is also a row in `interactions` (`channel = 'in_person'`).
- **Sign-ins:** every Google consent goes through `functions/api/auth/google/start.ts` and must finish in the same browser (`lib/browser-check.ts`). Settings › Devices lists sign-ins (`functions/api/sessions/`): a short device name and last use to the hour, never an IP address.
- **Undo for edits** (`lib/edits.ts`, `contacts/undo.ts`): every edit to a contact’s details, photo or your fields, and each Log Updates pass, is kept for 30 days in `edits` as the changed parts, before and after. Undo puts back Google’s own raw values, never ones rebuilt from the screen, and only where nothing changed them since. A new route that edits a contact should call `recordEdit`. Lists, relationships, reminders and recordings aren’t covered.
- **Drafts** are contacts kept only in Ligatures until promoted to Google. They mirror all fields.
- **The chosen list applies to the whole app:** Contacts, Messages and Reminders show only its people (Messages and Reminders include the lists inside it), and the counts and dots on them follow. Web: `chosenList` and `peopleShown` in `app.js`; choosing a list stays on the page you’re on, and the address carries it (`/reminders/list/…`). iOS: `store.viewing` and `store.inboxPeople`, switched from the tabs in Contacts or the title of Messages and Reminders (`ListSwitcher`). **Each top-level list is its own space:** while one is chosen, the sidebar (`spaceOf`) and the iOS tabs and Lists menu (`spaceTree`) show only it and the lists inside it; All Lists (web) or All (iOS) brings back the rest. A list made there goes inside it. Pickers and Manage Lists still show every list.
- **Lists that don’t sync** (`lib/lists.ts`): each list has “Sync to Google”, on by default. Turned off, the list lives in `local_lists` and its people in `list_members`, its ID starts with `local/` (so turning syncing on or off gives it a new ID, and the server moves its fields, colors, nesting and views over), and its old Google label is kept or deleted, as you choose. Its people keep syncing. Never pass a `local/` ID to a provider, and use `localListsOf` wherever a contact’s lists are read. Google’s built-in lists always sync.
- **Compare Lists** (`public/compare.js`, `CompareListsView.swift`): who’s on which of two or more lists in one account, with add and remove for everyone shown, the people ticked, or one person. It uses the ordinary `/lists` `members` call; its Undo lasts while it’s open.
- **iOS tabs:** `MainView` (`Views/TabBar.swift`) holds Contacts, Messages and Reminders, and draws its own bar, with the microphone (Log Updates, a sheet, not a tab) at the end. Each tab’s first screen adds it with `.tabBar()`; it goes away for the keyboard, selecting, conversations and open cards. A card opened from Messages or Reminders shows over that tab (`.personCard`).
- **List-specific fields** only apply to people in that list, and show as columns only while viewing that list.

## Data safety

The connected Google account now holds **real people and real Ligatures-only data**. Don’t lose either.

- Test against the mock server (`npm run dev:mock`, see `.dev.vars.example`) or iOS demo data, never against the live account.
- Any schema change must migrate existing rows, not drop or recreate tables.
- Anything that deletes or rewrites contacts in bulk needs Sam’s explicit go-ahead.

## Workflow

- **Web:** run locally with `npm run dev` against the mock Google server; test with Playwright; `npm run typecheck`; push to `main`; confirm the “Cloudflare Pages” check run succeeds on the commit.
- **iOS:** pushes to `main` touching `ios/**` build, sign and upload to TestFlight (secrets `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`, `APPLE_TEAM_ID` are set in the repo). Simulator screenshots and XCUITests (demo data, no sign-in) run only via `workflow_dispatch` with `-f 'inputs[screenshots]=true'`; results land on the `ci-output` branch, the TestFlight build log on `ci-testflight`. Mac minutes are limited, so batch iOS changes.
- **Get iOS changes to TestFlight fast.** Sam wants to try changes on his phone as soon as possible. Push iOS changes straight to `main` (TestFlight takes about 4 minutes, plus Apple’s processing); don’t hold them back for a simulator run first. When a change is worth UI tests or screenshots, run them at the same time on a separate branch (push the same commit to a branch, then dispatch the workflow there with screenshots on and TestFlight off). Never dispatch on `main`: it shares the push run’s concurrency group and would cancel the TestFlight build. If a test fails, fix it in the next build.
- Minimum iOS is 18. SwiftUI drag gestures inside scroll views block scrolling on iOS 18+; use UIKit recognizers (see `HoldToDrag`) instead.
- Gestures, swiping and feel can only be judged on a real phone. Say so when handing back iOS work.
- Keep web and iOS in step: most features ship on both.

## Parallel sessions

Several sessions may work on this repo at once. Each should:

- **Always push finished work straight to `main`** (Sam’s standing permission, overriding any session instruction to stay on a `claude/…` branch). Rebase on `main` right before pushing; no PRs unless asked.
- Stay within one area (e.g. web UI in `public/`, server in `functions/` + `lib/`, iOS in `ios/`) to avoid conflicts. `public/app.js` and `ios/Ligature/Views/ContactsListView.swift` are large and touched often; avoid two sessions editing either at once.
- Not push two iOS changes to `main` back to back; the workflow cancels the earlier run.

## Sam’s preferences

- Gives short, high-level requests and expects implementation, tests and shipping without much back-and-forth; gives direct corrections when something’s off.
- Clean, simple, functional design; direct, unsentimental copy.
- Curly quotes and apostrophes (’ “ ”) in all user-facing text.
- `-webkit-font-smoothing: antialiased` and `-moz-osx-font-smoothing: grayscale` on `body`.
- To dim or fade something, shift its color toward the background; don’t use transparency.
- Current look (web and iOS): warm paper, subtle grain, raised chips, frosted panels.
- When reporting back: what changed, where it’s live (web / TestFlight build number), and what needs checking on a real device. No step-by-step recaps.

## Decided against

- Read-only mode.
- Manual “last talked” / “last message” tracking. (Last seen in person was added Dec 30, 2026, filled in by Log Updates.)
- Calendar interaction history (for now). Message history was reopened Dec 30, 2026: Gmail first, then Signal and iMessage/SMS through Beeper on Sam’s Mac.
- Syncing Ligatures lists to Apple Contacts.
- Swiping between contact cards in the iOS list (replaced by the table layout).

## Ideas, not yet decided

- Possibly public someday, likely self-hosted only rather than app stores.
- Support providers beyond Google (CardDAV, iCloud).
