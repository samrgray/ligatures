import Foundation
import Observation
import SwiftUI

enum Phase { case loading, signedOut, ready }

/// Everything the app shows, plus every change it makes. Changes go to the server (and so to
/// Google) first; the local copy is updated from what comes back.
@MainActor
@Observable
final class Store {
    static let defaultServer = "https://ligature-50o.pages.dev"

    var phase: Phase = .loading
    var accounts: [Account] = []
    var fields: [FieldDef] = []
    /// Signal, iMessage and texts from a Mac: on, none or off.
    var macMessages = "off"
    /// Open conversations and their photos, only while the app is.
    @ObservationIgnored private var chatModels: [String: ChatModel] = [:]
    @ObservationIgnored let chatPhotos: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 150
        return c
    }()
    @ObservationIgnored private var photosLoading = 0
    @ObservationIgnored private(set) lazy var inbox = InboxModel(store: self)
    @ObservationIgnored var demoThreads: [String: [ChatMessage]] = [:]
    @ObservationIgnored var demoRead: Set<String> = []
    /// Contacts as they were before each demo edit, by the edit’s ID.
    @ObservationIgnored var demoUndo: [String: ContactDetail] = [:]
    @ObservationIgnored var demoStarted: [InboxChat] = []
    var contacts: [ContactRow] = []
    var relationships: [Relationship] = []
    var reminders: [Reminder] = []
    /// A contact to open, from tapping a reminder’s notification. The contacts list opens it.
    var openRequest: String?
    /// A reminder to pick a new time for, from a notification’s Snooze… button.
    var snoozeRequest: String?
    /// Archived contacts: out of Google, kept here to restore.
    var archived: [ContactRow] = []
    var mapPoints: [MapPoint] = []
    var mapFailed: Set<String> = []
    var mapPending = 0
    var mapLoaded = false
    var mapStalled = false
    var pins: [Pin] = []
    @ObservationIgnored private var lookingUp = false
    var details: [String: ContactDetail] = [:]
    /// Lists shown as tabs above the contacts, in order.
    var pinned: [ListRef] = []
    var listParents: [ListParent] = []
    /// The list whose syncing is being turned on or off right now.
    private(set) var listSyncing: ListRef?
    /// The last list to get a new ID, so views showing it can follow.
    private(set) var listMoved: ListMove?
    var listStyles: [ListStyle] = []
    /// The table’s setup per view, shared with the web (prefs.views), and the older single setup.
    var viewPrefs: [String: ViewPrefs] = [:]
    var legacyView = ViewPrefs()
    /// The list chosen for the whole app: Contacts, Messages and Reminders all show just its people.
    var viewing: ListFilter = .all
    /// Your order for all lists (pinned ones are ordered by `pinned`).
    var listOrder: [ListRef] = []
    var syncing = false
    /// Where places open: Apple or Google Maps. Kept on this iPhone too, so it’s known before the
    /// account loads.
    /// The font for all text, shared with the web. `appliedFont` is the one the screens are drawn
    /// in: it catches up when Settings closes, so changing it there doesn’t yank Settings away.
    var font = AppFont.family {
        didSet {
            UserDefaults.standard.set(font, forKey: "font")
            AppFont.family = font
        }
    }
    private(set) var appliedFont = AppFont.family
    var mapsApp: MapsApp = MapsApp(rawValue: UserDefaults.standard.string(forKey: "mapsApp") ?? "") ?? .apple {
        didSet { UserDefaults.standard.set(mapsApp.rawValue, forKey: "mapsApp") }
    }
    var lastSynced: Date?

    var showAlert = false
    var alertTitle = ""
    var alertMessage = ""

    /// Demo mode: made-up contacts kept only on this iPhone, nothing sent to the server or Google.
    /// Turned on in Settings, or by launching with `-demo` (screenshots and UI tests).
    private(set) var demo = ProcessInfo.processInfo.arguments.contains("-demo") || UserDefaults.standard.bool(forKey: "demo")
    /// Screens the demo build opens straight into, for screenshots.
    var demoAi = AiSettings(provider: "claude", services: [
        .init(id: "claude", name: "Claude", ready: true, model: "demo-small", models: [.init(id: "demo-small", name: "Demo Small"), .init(id: "demo-large", name: "Demo Large")]),
        .init(id: "openai", name: "OpenAI", ready: false, model: "", models: []),
    ], chosen: [:])
    let demoScreen: String? = {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-screen"), i + 1 < args.count else { return nil }
        return args[i + 1]
    }()

    @ObservationIgnored private var api: API
    @ObservationIgnored private var syncSoonTask: Task<Void, Never>?
    @ObservationIgnored private var syncAgain = false

    var server: String {
        didSet { UserDefaults.standard.set(server, forKey: "server") }
    }

    /// Shown on the sign-in screen, such as after deleting your account.
    var signInNotice: String?

    init() {
        let saved = UserDefaults.standard.string(forKey: "server") ?? Store.defaultServer
        server = saved
        api = API(baseURL: URL(string: saved) ?? URL(string: Store.defaultServer)!, token: Keychain.read("session"))
    }

    // MARK: - Start, sign in, sign out

    func boot() async {
        if demo {
            loadDemo()
            phase = demoScreen == "signin" ? .signedOut : .ready
            return
        }
        guard api.token != nil else {
            phase = .signedOut
            return
        }
        if loadCache() { phase = .ready }
        await refresh(sync: false)
        await checkIfStale(60)
    }

    /// Switch between the demo and your own contacts. Your contacts come back from the cache
    /// and the server, as at launch.
    func setDemo(_ on: Bool) async {
        guard on != demo else { return }
        UserDefaults.standard.set(on, forKey: "demo")
        syncSoonTask?.cancel()
        demo = on
        forgetMessages()
        accounts = []
        fields = []
        contacts = []
        details = [:]
        relationships = []
        reminders = []
        archived = []
        mapPoints = []
        mapFailed = []
        mapLoaded = false
        pins = []
        pinned = []
        listOrder = []
        listParents = []
        listStyles = []
        viewPrefs = [:]
        legacyView = ViewPrefs()
        lastSynced = nil
        viewing = .all
        phase = .loading
        await boot()
    }

    // MARK: - Staying current
    // Edits go to Google as you make them. After one, the app also checks Google for anything
    // changed elsewhere, so “Last synced” means “current as of”. It checks again when you come
    // back to the app after a minute away, and every five minutes while it’s open.

    /// One background check after a burst of edits.
    func syncSoon() {
        guard !demo else { return }
        syncSoonTask?.cancel()
        syncSoonTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard let self, !Task.isCancelled else { return }
            if self.syncing { self.syncAgain = true } else { await self.refresh(sync: true, quiet: true) }
        }
    }

    func checkIfStale(_ maxAge: TimeInterval) async {
        guard !demo, phase == .ready, !syncing, !accounts.isEmpty else { return }
        let last = accounts.compactMap(\.lastSyncedAt).max().map { Date(timeIntervalSince1970: $0 / 1000) }
        if last == nil || Date().timeIntervalSince(last!) > maxAge { await refresh(sync: true, quiet: true) }
    }

    /// The address the browser opens to sign in, with this attempt’s challenge.
    func signInURL(_ pkce: PKCE) -> URL? {
        guard let base = URL(string: server) else { return nil }
        var c = URLComponents(url: base.appendingPathComponent("api/auth/google/start"), resolvingAgainstBaseURL: false)
        c?.queryItems = [URLQueryItem(name: "app", value: "1"), URLQueryItem(name: "challenge", value: pkce.challenge)]
        return c?.url
    }

    /// Finish sign-in with what the browser handed back (ligature://auth?code=…).
    func completeSignIn(callback: URL, pkce: PKCE) async throws {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if let error = items.first(where: { $0.name == "error" })?.value {
            throw APIError(status: 0, message: error, code: nil, contact: nil)
        }
        guard let code = items.first(where: { $0.name == "code" })?.value else {
            throw APIError(status: 0, message: "Sign-in didn’t finish. Try again.", code: nil, contact: nil)
        }
        api = API(baseURL: URL(string: server) ?? URL(string: Store.defaultServer)!, token: nil)
        struct TokenResponse: Decodable { let token: String }
        let r: TokenResponse = try await api.post("/auth/app/token", ["code": code, "verifier": pkce.verifier])
        Keychain.write("session", r.token)
        api.token = r.token
        signInNotice = nil
        phase = .loading
        await refresh(sync: true)
    }

    func signOut() async {
        if !demo, let t = ReminderAlerts.deviceToken { let _: Empty? = try? await api.delete("/devices/\(t)") }
        if !demo { let _: Empty? = try? await api.post("/auth/logout", [:]) }
        forget()
    }

    /// Everywhere you’re signed in, from the server.
    func signedInDevices() async throws -> [SignedInDevice] {
        struct R: Decodable { let sessions: [SignedInDevice] }
        let r: R = try await api.get("/sessions")
        return r.sessions
    }

    func signOut(device: SignedInDevice) async throws {
        let _: Empty = try await api.post("/sessions/end", ["id": device.id])
    }

    /// Every browser and iPhone, this one included. Throws, still signed in, if the server can’t be reached.
    func signOutEverywhere() async throws {
        let _: Empty = try await api.post("/sessions/end", ["all": true])
        forget()
    }

    /// Deletes the account and everything Ligatures keeps for it, then signs out here. Throws, with
    /// nothing changed on this iPhone, if the server couldn’t do it.
    func deleteAccount() async throws {
        guard !demo else { return }
        struct Deleted: Decodable { let stillConnected: [String]? }
        let r: Deleted = try await api.post("/account/delete", ["confirm": "delete"])
        syncSoonTask?.cancel()
        forget()
        let name = (r.stillConnected ?? []).joined(separator: " and ")
        signInNotice = name.isEmpty
            ? "Your account was deleted."
            : "Your account was deleted, but \(name) didn’t confirm that Ligatures was disconnected. You can remove it in your \(name) account’s settings."
    }

    /// Drop the sign-in and everything of yours kept on this iPhone.
    private func forget() {
        deviceRegistered = false
        pushActive = false
        Keychain.delete("session")
        api.token = nil
        forgetMessages()
        accounts = []
        fields = []
        pinned = []
        listOrder = []
        contacts = []
        details = [:]
        reminders = []
        ReminderAlerts.clear()
        clearCache()
        phase = .signedOut
    }

    // MARK: - Loading

    /// Reload the session and contacts; with `sync`, pull changes from Google first.
    /// `quiet`: a background check, so being offline isn’t worth an alert.
    func refresh(sync: Bool, quiet: Bool = false) async {
        if demo { return }
        defer {
            if sync, syncAgain {
                syncAgain = false
                syncSoon()
            }
        }
        do {
            if sync {
                syncing = true
                defer { syncing = false }
                struct SyncResponse: Decodable {
                    struct Result: Decodable { let error: String?; let code: String? }
                    let results: [Result]
                }
                let r: SyncResponse = try await api.post("/sync", [:])
                if demo { return }
                if let failed = r.results.first(where: { $0.error != nil }) {
                    if failed.code == "reauth" {
                        alert("Sign in again", "Google access expired. Sign out and back in to keep syncing.")
                    } else {
                        alert("Couldn’t sync", failed.error ?? "Sync failed.")
                    }
                }
            }
            let s: SessionResponse = try await api.get("/session")
            if demo { return }
            guard s.user != nil else { return expired() }
            accounts = s.accounts ?? []
            fields = s.fields ?? []
            macMessages = s.messages ?? "off"
            pinned = s.user?.prefs?.pinnedLists ?? []
            listOrder = s.user?.prefs?.listOrder ?? []
            listParents = s.user?.prefs?.listParents ?? []
            if let m = s.user?.prefs?.mapsApp.flatMap(MapsApp.init(rawValue:)) { mapsApp = m }
            if let f = s.user?.prefs?.font, AppFont.families.contains(f), f != font {
                font = f
                applyFont()
            }
            listStyles = s.user?.prefs?.listStyles ?? []
            viewPrefs = s.user?.prefs?.views ?? [:]
            legacyView = ViewPrefs(columns: s.user?.prefs?.columns, sort: s.user?.prefs?.sort, nameSort: s.user?.prefs?.nameSort)
            let c: ContactsResponse = try await api.get("/contacts")
            if demo { return }
            contacts = c.contacts
            relationships = c.relationships ?? []
            if let a: ContactsResponse = try? await api.get("/archive"), !demo { archived = a.contacts }
            await loadReminders()
            lastSynced = accounts.compactMap(\.lastSyncedAt).max().map { Date(timeIntervalSince1970: $0 / 1000) }
            phase = .ready
            saveCache()
        } catch {
            if demo { return }
            if quiet, let e = error as? APIError, e.code == "offline" || e.status >= 500 { return }
            handle(error)
            if phase == .loading { phase = contacts.isEmpty ? .signedOut : .ready }
        }
    }

    func loadDetail(_ id: String) async {
        if demo { return }
        do {
            let d: ContactDetail = try await api.get("/contacts/\(id)")
            details[id] = d
        } catch {
            handle(error)
        }
    }

    // MARK: - Editing contacts (Google)

    /// Save edits to Google. `edit` holds only what changed. Returns the saved contact.
    @discardableResult
    func saveEdit(_ id: String, etag: String?, edit: [String: Any]) async throws -> ContactDetail {
        if demo { return demoEdit(id, edit) }
        do {
            let d: ContactDetail = try await api.patch("/contacts/\(id)", ["etag": etag ?? "", "edit": edit])
            apply(d)
            syncSoon()
            return d
        } catch let e as APIError where e.code == "conflict" {
            if let fresh = e.contact { apply(fresh) }
            throw e
        }
    }

    /// `refresh: false` when adding many, followed by `finishAdding()`.
    @discardableResult
    func create(accountId: String, edit: [String: Any], draft: Bool = false, refresh: Bool = true) async throws -> ContactDetail {
        if demo { return demoCreate(edit) }
        let d: ContactDetail = try await api.post("/contacts", ["accountId": accountId, "edit": edit, "draft": draft])
        apply(d)
        if refresh {
            await refreshContacts()
            syncSoon()
        }
        return d
    }

    func finishAdding() async {
        if demo { return }
        await refreshContacts()
        syncSoon()
    }

    /// The people Ligatures finds in pasted text, and who among your contacts each may already be.
    func parseBulk(_ text: String) async throws -> BulkParse {
        if demo { return demoParseBulk(text) }
        return try await api.post("/contacts/parse", ["text": text])
    }

    /// What an AI makes of a note about people: changes to check, none made yet.
    func readLog(_ text: String, accountId: String?) async throws -> LogReading {
        if demo { return demoReadLog(text) }
        var body: [String: Any] = ["text": text, "today": LogDay.string(.now)]
        if let accountId { body["accountId"] = accountId }
        return try await api.post("/updates/parse", body)
    }

    /// Make checked changes to one person. Follow with `finishAdding()`.
    func applyLog(_ id: String, _ changes: [[String: Any]]) async throws -> LogResult {
        if demo { return demoApplyLog(id, changes) }
        let r: LogResult = try await api.post("/updates/apply", ["contactId": id, "changes": changes])
        apply(r.contact)
        return r
    }

    /// After reminders were added from a note: load them, and see that they can show.
    func loggedReminders() async {
        if demo { return }
        await loadReminders()
        if !(await ReminderAlerts.allowed()) {
            alert("Notifications are off", "Turn on notifications for Ligatures in Settings to be reminded on this iPhone.")
        }
        await scheduleReminders()
    }

    /// The AI services the server has keys for, and which is in use.
    func loadAi() async throws -> AiSettings {
        if demo { return demoAi }
        return try await api.get("/ai")
    }

    /// Choose the AI service or its model. Shared with the web.
    func saveAi(_ ai: AiSettings) async {
        if demo { return demoAi = ai }
        do {
            let _: Empty = try await api.patch("/prefs", ["set": ["ai": ["provider": ai.provider ?? "", "model": ai.chosen]]])
        } catch {
            handle(error)
        }
    }

    /// Save one view’s table setup (sort, say), keeping every other view’s as the web left it.
    func saveViewPrefs(_ key: String, _ prefs: ViewPrefs) async {
        viewPrefs[key] = prefs
        if demo { return }
        do {
            let data = try JSONEncoder().encode(viewPrefs)
            let obj = try JSONSerialization.jsonObject(with: data)
            let _: Empty = try await api.patch("/prefs", ["set": ["views": obj]])
        } catch {
            handle(error)
        }
    }

    /// Turn a real contact into a draft: kept in Ligature, deleted from Google.
    func makeDraft(_ id: String, etag: String?) async throws {
        if demo {
            if let i = contacts.firstIndex(where: { $0.id == id }) { contacts[i].draft = true }
            details[id]?.draft = true
            return
        }
        let d: ContactDetail = try await api.post("/contacts/\(id)/demote", ["etag": etag ?? ""])
        apply(d)
        await refreshContacts()
    }

    /// Make a draft real: create it in Google, with its photo and lists.
    func promote(_ id: String) async throws {
        if demo {
            if let i = contacts.firstIndex(where: { $0.id == id }) { contacts[i].draft = nil }
            details[id]?.draft = nil
            return
        }
        let d: ContactDetail = try await api.post("/contacts/\(id)/promote", [String: String]())
        apply(d)
        await refreshContacts()
        syncSoon()
    }

    /// Set the photo. With the uncropped original and the crop, Ligature keeps those (never
    /// Google) so the crop can be changed later.
    func setPhoto(_ id: String, etag: String?, jpeg: Data, original: Data? = nil, crop: PhotoCrop? = nil) async throws {
        if demo { return }
        var body: [String: Any] = ["etag": etag ?? "", "image": jpeg.base64EncodedString()]
        if let original, let crop {
            body["original"] = original.base64EncodedString()
            body["crop"] = ["x": crop.x, "y": crop.y, "w": crop.w, "h": crop.h]
        }
        let d: ContactDetail = try await api.put("/contacts/\(id)/photo", body)
        apply(d)
        syncSoon()
    }

    /// What to crop a contact’s photo from: the original kept when it was last cropped (and
    /// that crop), or else the photo itself, as large as Google has it.
    func photoOriginal(_ id: String) async throws -> (image: UIImage, crop: PhotoCrop?) {
        if demo {
            // Demo photos are bundled with the app.
            guard let url = details[id]?.card.photoUrl, let image = await Photo.load(url, px: 1600) else {
                throw APIError(status: 0, message: "That photo couldn’t be read.", code: nil, contact: nil)
            }
            return (image, nil)
        }
        let r: PhotoOriginal = try await api.get("/contacts/\(id)/photo/original")
        guard let comma = r.image.firstIndex(of: ","),
              let data = Data(base64Encoded: String(r.image[r.image.index(after: comma)...])),
              let image = UIImage(data: data) else {
            throw APIError(status: 0, message: "That photo couldn’t be read.", code: nil, contact: nil)
        }
        return (image, r.crop)
    }

    func deletePhoto(_ id: String, etag: String?) async throws {
        if demo { return }
        let e = (etag ?? "").addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        let d: ContactDetail = try await api.delete("/contacts/\(id)/photo?etag=\(e)")
        apply(d)
        syncSoon()
    }

    /// Delete in Google (Google keeps it in Trash for 30 days).
    func deleteContact(_ id: String, etag: String?) async throws {
        if !demo {
            let r: DeleteResult = try await api.post("/contacts/delete", ["ids": [id], "etags": [id: etag ?? ""]])
            if r.changed.contains(id) {
                await loadDetail(id)
                throw APIError(status: 409, message: "This contact changed in Google since you opened it, so it wasn’t deleted. It’s been reloaded; try again.", code: "conflict", contact: nil)
            }
        }
        contacts.removeAll { $0.id == id }
        details[id] = nil
        saveCache()
        syncSoon()
    }

    // MARK: - Your fields (only in Ligature)

    func saveField(_ id: String, fieldId: String, value: String) async {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if let i = contacts.firstIndex(where: { $0.id == id }) {
            if trimmed.isEmpty { contacts[i].fields[fieldId] = nil } else { contacts[i].fields[fieldId] = value }
        }
        if demo { return }
        do {
            let d: ContactDetail = try await api.put("/contacts/\(id)/fields", ["values": [fieldId: value]])
            apply(d)
        } catch {
            handle(error)
        }
    }

    // MARK: - Name pronunciation (only in Ligature)

    /// Recordings already fetched (or made here), by contact and when they were recorded.
    @ObservationIgnored private var sayAudio: [String: Data] = [:]

    /// Save a recording of their name (AAC in an MP4 box).
    func savePronunciation(_ id: String, audio: Data, seconds: Double) async {
        let at = Date().timeIntervalSince1970 * 1000
        if demo {
            details[id]?.pronunciation = Pronunciation(type: "audio/mp4", seconds: seconds, at: at)
            sayAudio["\(id) \(at)"] = audio
            return
        }
        do {
            let d: ContactDetail = try await api.put("/contacts/\(id)/pronunciation", ["audio": audio.base64EncodedString(), "type": "audio/mp4", "seconds": seconds])
            if let p = d.pronunciation { sayAudio["\(id) \(p.at)"] = audio }
            apply(d)
        } catch {
            handle(error)
        }
    }

    func deletePronunciation(_ id: String) async {
        if demo {
            details[id]?.pronunciation = nil
            return
        }
        do {
            let d: ContactDetail = try await api.delete("/contacts/\(id)/pronunciation")
            apply(d)
        } catch {
            handle(error)
        }
    }

    /// The recording’s audio, fetched once.
    func pronunciationAudio(_ id: String) async throws -> Data? {
        guard let p = details[id]?.pronunciation else { return nil }
        let key = "\(id) \(p.at)"
        if let d = sayAudio[key] { return d }
        if demo { return nil }
        let d = try await api.data("/contacts/\(id)/pronunciation?v=\(Int(p.at))")
        sayAudio[key] = d
        return d
    }

    // MARK: - Your fields: defined here, kept only in Ligature

    /// A new field, on every contact or (with `list`) only on people in that list. Nil if it
    /// couldn’t be made.
    func createField(label: String, type: String, list: ListRef?) async -> FieldDef? {
        let label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { return nil }
        if demo {
            let f = FieldDef(id: UUID().uuidString, label: label, type: type, accountId: list?.accountId, listId: list?.id,
                             listName: list.flatMap { listName($0.id, accountId: $0.accountId) })
            fields.append(f)
            return f
        }
        do {
            var body: [String: Any] = ["label": label, "type": type]
            if let list { body["list"] = ["accountId": list.accountId, "listId": list.id] }
            let f: FieldDef = try await api.post("/fields", body)
            fields.append(f)
            saveCache()
            return f
        } catch {
            handle(error)
            return nil
        }
    }

    /// Rename a field, change its type, or move it to a list (or to every contact). Values stay.
    func updateField(_ f: FieldDef, label: String, type: String, list: ListRef?) async -> Bool {
        let label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { return false }
        let oldList = f.listId.map { ListRef(accountId: f.accountId ?? "", id: $0) }
        var body: [String: Any] = [:]
        if label != f.label { body["label"] = label }
        if f.key == nil, type != f.type { body["type"] = type }
        if f.key == nil, list != oldList { body["list"] = list.map { ["accountId": $0.accountId, "listId": $0.id] as Any } ?? NSNull() }
        guard !body.isEmpty else { return true }
        if !demo {
            do {
                let _: Empty = try await api.patch("/fields/\(f.id)", body)
            } catch {
                handle(error)
                return false
            }
        }
        let l = f.key == nil ? list : oldList
        let updated = FieldDef(id: f.id, label: label, type: f.key == nil ? type : f.type, key: f.key, accountId: l?.accountId, listId: l?.id,
                               listName: l.flatMap { listName($0.id, accountId: $0.accountId) ?? (l == oldList ? f.listName : nil) })
        if let i = fields.firstIndex(where: { $0.id == f.id }) { fields[i] = updated }
        saveCache()
        return true
    }

    /// Delete a field and its values on every contact.
    func deleteField(_ f: FieldDef) async {
        if !demo {
            do {
                let _: Empty = try await api.delete("/fields/\(f.id)")
            } catch {
                return handle(error)
            }
        }
        fields.removeAll { $0.id == f.id }
        for i in contacts.indices { contacts[i].fields[f.id] = nil }
        for k in details.keys { details[k]?.fields[f.id] = nil }
        saveCache()
    }

    /// Put the fields in this order (as on contact cards and in Columns).
    func orderFields(_ ids: [String]) async {
        let old = fields.map(\.id)
        let byId = Dictionary(fields.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        fields = ids.compactMap { byId[$0] } + fields.filter { !ids.contains($0.id) }
        saveCache()
        if demo { return }
        for (i, id) in fields.map(\.id).enumerated() where old.firstIndex(of: id) != i {
            do {
                let _: Empty = try await api.patch("/fields/\(id)", ["position": i])
            } catch {
                return handle(error)
            }
        }
    }

    // MARK: - Messaging

    /// Names, every phone and email, and your fields, for filling in a message.
    func people(_ ids: [String]) async throws -> [Person] {
        if demo {
            return ids.compactMap { id in
                guard let d = details[id], let r = contacts.first(where: { $0.id == id }) else { return nil }
                let c = d.card
                return Person(id: id, accountId: r.accountId, givenName: c.givenName, familyName: c.familyName, displayName: c.displayName,
                              organization: c.organization, title: c.title, phones: c.phones, emails: c.emails, fields: r.fields)
            }
        }
        var out: [Person] = []
        for i in stride(from: 0, to: ids.count, by: 2000) {
            let r: PeopleResponse = try await api.post("/contacts/lookup", ["ids": Array(ids[i..<min(i + 2000, ids.count)])])
            out += r.contacts
        }
        let order = Dictionary(uniqueKeysWithValues: ids.enumerated().map { ($1, $0) })
        return out.sorted { (order[$0.id] ?? 0) < (order[$1.id] ?? 0) }
    }

    /// One email through the account’s Gmail: one person, or everyone on one message.
    func sendEmail(accountId: String, group: Bool, bcc: Bool, recipients: [(id: String, email: String, name: String)], subject: String, body: String) async throws {
        if demo {
            try await Task.sleep(nanoseconds: 300_000_000)
            return
        }
        let _: Empty = try await api.post("/messages/email", [
            "accountId": accountId,
            "mode": group ? "group" : "individual",
            "groupTo": bcc ? "bcc" : "to",
            "recipients": recipients.map { ["contactId": $0.id, "email": $0.email, "name": $0.name] },
            "subject": subject,
            "body": body,
        ])
    }

    /// Recent email with a contact, live from Gmail. Kept only on screen.
    func emailHistory(_ id: String, page: String?) async throws -> MailPage {
        if demo { return MailPage(connected: true, messages: demoMail(id).map(\.0), next: nil, errors: []) }
        return try await api.get("/messages/history?" + query([("contact", id)] + (page.map { [("page", $0)] } ?? [])))
    }

    func emailMessage(_ id: String, _ m: MailSummary) async throws -> MailMessage {
        if demo {
            guard let hit = demoMail(id).first(where: { $0.0.id == m.id }) else { throw APIError(status: 404, message: "That email is no longer in Gmail.", code: "gone", contact: nil) }
            return hit.1
        }
        return try await api.get("/messages/thread?" + query([("contact", id), ("account", m.accountId), ("message", m.id)]))
    }

    /// Reply in the same Gmail thread. `to` is the address shown; the server refuses if it no longer matches.
    func replyToEmail(_ id: String, _ m: MailSummary, to: String, body: String) async throws {
        if demo { return try await Task.sleep(nanoseconds: 300_000_000) }
        let _: Empty = try await api.post("/messages/thread", ["contactId": id, "accountId": m.accountId, "messageId": m.id, "to": to, "body": body])
    }

    /// A new email, a reply or a forward, to exactly these people. `about` is what it answers or passes on.
    func sendMail(_ id: String, accountId: String, about: MailSummary?, forward: Bool, to: [MailAddress], cc: [MailAddress], bcc: [MailAddress], subject: String, body: String, files: [FileDraft]) async throws {
        if demo { return try await Task.sleep(nanoseconds: 300_000_000) }
        let list = { (all: [MailAddress]) in all.map { ["name": $0.name, "email": $0.email] } }
        var out: [String: Any] = ["accountId": accountId, "to": list(to), "cc": list(cc), "bcc": list(bcc), "body": body]
        if let about {
            out["contactId"] = id
            out["messageId"] = about.id
            out["forward"] = forward
        } else {
            out["subject"] = subject
        }
        let path = about == nil ? "/messages/email" : "/messages/thread"
        if files.isEmpty {
            let _: Empty = try await api.post(path, out)
        } else {
            let _: Empty = try await api.form(path, out, files: files)
        }
    }

    /// An attachment, straight from Gmail.
    func mailFile(_ id: String, _ m: MailSummary, n: Int) async throws -> Data {
        if demo { return Data("A made-up attachment for the demo.\n".utf8) }
        return try await api.data("/messages/attachment?" + query([("contact", id), ("account", m.accountId), ("message", m.id), ("n", String(n))]), timeout: 180)
    }

    /// An email the way its sender designed it, as a page. Pictures from other servers stay off unless you ask.
    func mailDesign(_ id: String, _ m: MailSummary, images: Bool) async throws -> String {
        if demo { return "<html><head><meta name=\"viewport\" content=\"width=device-width\"></head><body style=\"font: 17px -apple-system; padding: 16px\"><h2>\(m.title)</h2><p>\(m.snippet)</p></body></html>" }
        let data = try await api.data("/messages/formatted?" + query([("contact", id), ("account", m.accountId), ("message", m.id)] + (images ? [("images", "1")] : [])))
        return String(decoding: data, as: UTF8.self)
    }

    func searchMail(_ words: String) async throws -> [MailSummary] {
        if demo { return [] }
        let page: InboxMailPage = try await api.get("/messages/inbox?" + query([("q", words)]))
        return page.messages
    }

    /// Recent email with anyone in Ligatures, for the Messages list.
    func mailInbox(page: String?) async throws -> InboxMailPage {
        if demo { return demoMailInbox() }
        return try await api.get("/messages/inbox?" + query(page.map { [("page", $0)] } ?? []))
    }

    // MARK: - Signal, iMessage and texts, live from your Mac

    /// Everything with a contact, one conversation with them (`only`), or a group they’re in. The same one each time, so what you’ve half written stays.
    func chatModel(_ id: String, group: ChatGroup? = nil, only: InboxChat? = nil) -> ChatModel {
        let key = "\(id) \(group?.id ?? only.map { "only " + $0.threads.joined(separator: " ") } ?? "")"
        if let have = chatModels[key] { return have }
        let made = ChatModel(contactId: id, group: group, only: only, store: self)
        chatModels[key] = made
        return made
    }

    /// Forgets every message on this iPhone, on signing out or switching the demo.
    private func forgetMessages() {
        chatModels = [:]
        chatPhotos.removeAllObjects()
        VoicePlayer.shared.stop()
        TemporaryFiles.clear()
        inbox = InboxModel(store: self)
        demoThreads = [:]
    }

    /// Conversations with anyone in Ligatures.
    func chatInbox(before: String?) async throws -> InboxChatPage {
        if demo { return demoChatInbox() }
        return try await api.get("/chats/inbox?" + query(before.map { [("before", $0)] } ?? []))
    }

    func chats(_ id: String, page: String?) async throws -> ChatPage {
        if demo { return demoChats(id) }
        return try await api.get("/chats/history?" + query([("contact", id)] + (page.map { [("page", $0)] } ?? [])))
    }

    /// The latest in a group chat they’re in.
    func chatGroup(_ id: String, group: String, page: String?) async throws -> ChatGroupPage {
        if demo { return ChatGroupPage(messages: demoThread(id, group: group)) }
        return try await api.get("/chats/group?" + query([("contact", id), ("group", group)] + (page.map { [("page", $0)] } ?? [])))
    }

    func searchChats(_ words: String) async throws -> [InboxChat] {
        if demo { return demoSearch(words) }
        struct R: Decodable { let chats: [InboxChat] }
        let r: R = try await api.get("/chats/search?" + query([("q", words)]))
        return r.chats
    }

    /// Starts a group with people in Ligatures, and sends its first message. `phones` picks numbers, by contact.
    func startGroup(_ people: [String], phones: [String: String], service: String, title: String, text: String, requestId: String) async throws {
        if demo {
            try await Task.sleep(nanoseconds: 300_000_000)
            return demoStart(people, service: service, title: title, text: text)
        }
        let _: Empty = try await api.post("/chats/start", [
            "requestId": requestId, "service": service, "title": title, "text": text,
            "people": people.map { id in phones[id].map { ["contactId": id, "phone": $0] } ?? ["contactId": id] },
        ])
    }

    func expireChat(_ id: String, chat: String, seconds: Double) async throws {
        if demo { return try await Task.sleep(nanoseconds: 200_000_000) }
        let _: Empty = try await api.post("/chats/expire", ["contactId": id, "chat": chat, "seconds": Int(seconds)])
    }

    /// A voice message, video or other file in a message, from your Mac.
    func chatFile(_ id: String, message: String, _ f: ChatFile) async throws -> Data {
        if demo { return f.isSound ? demoSound() : Data("A made-up file for the demo.\n".utf8) }
        return try await api.data("/chats/file?" + query([("contact", id), ("message", message), ("n", String(f.n))]), timeout: 180)
    }

    /// Hands a voice message, video or other file to the Mac, ready to send.
    func uploadChatFile(_ f: FileDraft) async throws -> String {
        struct R: Decodable { let photo: String }
        if demo { return "demo" }
        let voice = f.kind == .voice ? [("voice", "1"), ("duration", String(f.duration))] : []
        let r: R = try await api.upload("/chats/file?" + query([("name", f.name)] + voice), f.data, type: f.type, timeout: 180)
        return r.photo
    }

    /// A photo in a message. Kept only in memory, and a few at a time so the Mac keeps up.
    func chatPhoto(_ t: ChatPhotoTarget) async throws -> UIImage {
        if let have = chatPhotos.object(forKey: t.id as NSString) { return have }
        let image: UIImage
        if demo {
            image = demoPhoto()
        } else {
            while photosLoading >= 3 { try await Task.sleep(for: .milliseconds(200)) }
            photosLoading += 1
            defer { photosLoading -= 1 }
            let data = try await api.data("/chats/photo?" + query([("contact", t.contactId), ("message", t.message), ("n", String(t.n))]))
            guard let made = UIImage(data: data) else { throw APIError(status: 0, message: "That photo can’t be opened.", code: "no_photo", contact: nil) }
            image = made
        }
        chatPhotos.setObject(image, forKey: t.id as NSString)
        return image
    }

    /// Hands a photo to the Mac, ready to send. What it’s called there is good for 15 minutes.
    func uploadChatPhoto(_ data: Data, type: String) async throws -> String {
        struct R: Decodable { let photo: String }
        if demo { return "demo" }
        let r: R = try await api.upload("/chats/photo", data, type: type)
        return r.photo
    }

    func sendChat(_ id: String, group: ChatGroup?, target: String, service: String, text: String, photo: String?, file: FileDraft?, replyTo: ChatMessage?, requestId: String) async throws {
        if demo {
            try await Task.sleep(nanoseconds: 300_000_000)
            _ = demoThread(id, group: group?.id)
            demoThreads[demoKey(id, group?.id)]?.append(ChatMessage(
                id: "\(group?.id ?? service) \(requestId)", service: service, direction: "out", text: text,
                attachments: file != nil ? [file!.kind == .voice ? "voice message" : file!.kind == .video ? "video" : "file"] : photo == nil ? [] : ["photo"],
                at: Date().timeIntervalSince1970 * 1000, status: "sent", photos: photo == nil || file != nil ? nil : [0],
                files: file.map { [ChatFile(n: 0, kind: $0.kind == .voice ? "voice" : $0.kind == .video ? "video" : "file", name: $0.name, size: Double($0.data.count), duration: $0.duration)] },
                reply: replyTo.map { ChatQuote(sender: $0.sender ?? "", mine: $0.mine, text: $0.summary) }, can: demoCan(mine: true)))
            return
        }
        var body: [String: Any] = ["contactId": id, "target": target, "text": text, "requestId": requestId]
        if let photo { body["photo"] = photo }
        if let replyTo { body["replyTo"] = replyTo.id }
        let _: Empty = try await api.post("/chats/send", body)
    }

    /// React, unreact, edit or unsend.
    func changeChat(_ id: String, group: ChatGroup?, message: String, action: String, emoji: String?, text: String?) async throws {
        if demo { return demoChange(id, group: group?.id, message: message, action: action, emoji: emoji, text: text) }
        var body: [String: Any] = ["contactId": id, "message": message, "action": action]
        if let emoji { body["emoji"] = emoji }
        if let text { body["text"] = text }
        let _: Empty = try await api.post("/chats/change", body)
    }

    /// Marks a conversation read (or unread, to come back to), on your phone and Mac too.
    func readChat(_ id: String, chat: String, unread: Bool = false) async throws {
        if demo {
            if unread { demoRead.remove(chat) } else { demoRead.insert(chat) }
            return
        }
        let _: Empty = try await api.post("/chats/read", ["contactId": id, "chat": chat, "unread": unread])
    }

    /// Who’s typing to you, for the optional typing extras. With `target`, first shows them whether you are.
    func chatTyping(_ id: String, target: String?, on: Bool) async throws -> [String] {
        if demo { return [] }
        var body: [String: Any] = ["contactId": id, "on": on]
        if let target { body["target"] = target }
        let r: ChatTyping = try await api.post("/chats/typing", body)
        return r.typing
    }

    private func query(_ items: [(String, String)]) -> String {
        var c = URLComponents()
        c.queryItems = items.map { URLQueryItem(name: $0.0, value: $0.1) }
        return c.percentEncodedQuery ?? ""
    }

    /// Google’s consent page for letting Ligature send email from this account, and with `read`,
    /// show email history too.
    func gmailConsentURL(accountId: String, read: Bool = false) async throws -> URL {
        struct R: Decodable { let url: String }
        let r: R = try await api.post("/auth/app/gmail", ["accountId": accountId, "read": read])
        guard let url = URL(string: r.url) else { throw APIError(status: 0, message: "Bad link from the server.", code: nil, contact: nil) }
        return url
    }

    /// After connecting Gmail: reload the accounts so the app knows it can send.
    func reloadSession() async {
        if demo {
            for i in accounts.indices { accounts[i].canEmail = true }
            return
        }
        if let s: SessionResponse = try? await api.get("/session"), s.user != nil {
            accounts = s.accounts ?? accounts
            fields = s.fields ?? fields
            macMessages = s.messages ?? macMessages
            saveCache()
        }
    }

    // MARK: - Pinned lists

    /// Pinned lists that still exist, in order.
    var pinnedLists: [ListEntry] {
        pinned.compactMap { ref in
            rawLists(ref.accountId).first { $0.id == ref.id }.map { ListEntry(ref: ref, list: $0) }
        }
    }

    /// Every list in every account: pinned first, then your order, then new ones as Google sorts them.
    var orderedLists: [ListEntry] {
        let all = accounts.flatMap { a in a.groups.map { ListEntry(ref: ListRef(accountId: a.id, id: $0.id), list: $0) } }
        func rank(_ r: ListRef) -> (Int, Int) {
            (pinned.firstIndex(of: r) ?? Int.max, listOrder.firstIndex(of: r) ?? Int.max)
        }
        return all.enumerated().sorted { a, b in
            let ra = rank(a.element.ref), rb = rank(b.element.ref)
            return ra != rb ? ra < rb : a.offset < b.offset
        }.map { $0.element }
    }

    /// The other lists, as a tree: each list followed by the lists inside it.
    var unpinnedLists: [ListEntry] {
        tree(orderedLists.filter { !pinned.contains($0.ref) }).map(\.entry)
    }

    // MARK: - Nested lists

    /// A list’s parent, if it still exists (and the nesting doesn’t loop).
    func parentOf(_ r: ListRef) -> String? {
        let groups = rawLists(r.accountId)
        func up(_ id: String) -> String? {
            guard let p = listParents.first(where: { $0.accountId == r.accountId && $0.id == id })?.parentId,
                  p != id, groups.contains(where: { $0.id == p }) else { return nil }
            return p
        }
        guard let first = up(r.id) else { return nil }
        var seen: Set<String> = [r.id]
        var p: String? = first
        while let x = p {
            if seen.contains(x) { return nil }
            seen.insert(x)
            p = up(x)
        }
        return first
    }

    /// Every list inside this one, all the way down.
    func descendants(of r: ListRef) -> [String] {
        var out: [String] = []
        func walk(_ id: String) {
            for g in rawLists(r.accountId) where g.id != r.id && !out.contains(g.id) && parentOf(ListRef(accountId: r.accountId, id: g.id)) == id {
                out.append(g.id)
                walk(g.id)
            }
        }
        walk(r.id)
        return out
    }

    func depth(of r: ListRef) -> Int {
        var d = 0
        var p = parentOf(r)
        while let x = p, d < 8 { d += 1; p = parentOf(ListRef(accountId: r.accountId, id: x)) }
        return d
    }

    /// Lists in order, each followed by its sublists. A list whose parent isn’t among them is top level.
    func tree(_ entries: [ListEntry]) -> [(entry: ListEntry, depth: Int)] {
        var out: [(ListEntry, Int)] = []
        func visit(_ parent: ListRef?, _ depth: Int) {
            for e in entries {
                let p = parentOf(e.ref)
                let isRoot = p == nil || !entries.contains { $0.ref == ListRef(accountId: e.ref.accountId, id: p!) }
                let matches = parent == nil ? isRoot : (!isRoot && e.ref.accountId == parent!.accountId && p == parent!.id)
                guard matches, !out.contains(where: { $0.0.ref == e.ref }) else { continue }
                out.append((e, depth))
                visit(e.ref, depth + 1)
            }
        }
        visit(nil, 0)
        return out.map { (entry: $0.0, depth: $0.1) }
    }

    /// The chosen list, if it isn’t everyone.
    var viewingRef: ListRef? {
        guard case let .list(accountId, id) = viewing else { return nil }
        return ListRef(accountId: accountId, id: id)
    }

    /// The chosen list’s name, or nil for everyone.
    var viewingName: String? { viewingRef.map { listName($0.id, accountId: $0.accountId) ?? "List" } }

    /// Who Messages and Reminders show: everyone on the chosen list and the lists inside it. Nil means everyone.
    var inboxPeople: Set<String>? {
        guard let r = viewingRef else { return nil }
        let ids = Set([r.id] + descendants(of: r))
        return Set(contacts.filter { $0.accountId == r.accountId && !ids.isDisjoint(with: $0.groups) }.map(\.id))
    }

    /// The top-level list a list belongs to (itself, if it’s one).
    func space(of r: ListRef) -> ListRef {
        var id = r.id
        while let up = parentOf(ListRef(accountId: r.accountId, id: id)) { id = up }
        return ListRef(accountId: r.accountId, id: id)
    }

    /// A list’s whole space, as a tree: its top-level list, then the lists inside that one.
    func spaceTree(of r: ListRef) -> [(entry: ListEntry, depth: Int)] {
        let top = space(of: r)
        return tree(orderedLists.filter { $0.ref.accountId == r.accountId && space(of: $0.ref) == top })
    }

    /// Puts a list inside another, or back at the top level with nil.
    func nest(_ r: ListRef, inside parentId: String?) async {
        if let p = parentId, p == r.id || descendants(of: r).contains(p) { return }
        listParents.removeAll { $0.accountId == r.accountId && $0.id == r.id }
        if let p = parentId { listParents.append(ListParent(accountId: r.accountId, id: r.id, parentId: p)) }
        saveCache()
        if demo { return }
        do {
            let enc = listParents.map { ["accountId": $0.accountId, "id": $0.id, "parentId": $0.parentId] }
            let _: Empty = try await api.patch("/prefs", ["set": ["listParents": enc]])
        } catch {
            handle(error)
        }
    }

    // MARK: - List colors and emoji

    func style(_ r: ListRef) -> ListStyle {
        listStyles.first { $0.accountId == r.accountId && $0.id == r.id } ?? ListStyle(accountId: r.accountId, id: r.id)
    }

    func setStyle(_ r: ListRef, color: String?, emoji: String?) async {
        listStyles.removeAll { $0.accountId == r.accountId && $0.id == r.id }
        if color != nil || emoji != nil { listStyles.append(ListStyle(accountId: r.accountId, id: r.id, color: color, emoji: emoji)) }
        saveCache()
        if demo { return }
        do {
            let enc: [[String: String]] = listStyles.map { s in
                var d = ["accountId": s.accountId, "id": s.id]
                if let c = s.color { d["color"] = c }
                if let e = s.emoji { d["emoji"] = e }
                return d
            }
            let _: Empty = try await api.patch("/prefs", ["set": ["listStyles": enc]])
        } catch {
            handle(error)
        }
    }

    /// Choose the font for all text. Shared with the web.
    func setFont(_ f: String) async {
        font = f
        if demo { return }
        do {
            let _: Empty = try await api.patch("/prefs", ["set": ["font": f]])
        } catch {
            handle(error)
        }
    }

    /// Redraw everything in the chosen font (after Settings closes).
    func applyFont() {
        guard appliedFont != font else { return }
        AppFont.styleUIKit()
        appliedFont = font
    }

    /// Which app opens places (directions on the full map). Shared with the web.
    func setMapsApp(_ app: MapsApp) async {
        mapsApp = app
        if demo { return }
        do {
            let _: Empty = try await api.patch("/prefs", ["set": ["mapsApp": app.rawValue]])
        } catch {
            handle(error)
        }
    }

    /// Reorder pinned lists (drag in Manage Lists).
    func movePinned(from: IndexSet, to: Int) async {
        var refs = pinnedLists.map { $0.ref }
        refs.move(fromOffsets: from, toOffset: to)
        pinned = refs
        await saveOrder()
    }

    /// Reorder the other lists (drag in Manage Lists).
    func moveUnpinned(from: IndexSet, to: Int) async {
        var refs = unpinnedLists.map { $0.ref }
        refs.move(fromOffsets: from, toOffset: to)
        listOrder = pinnedLists.map { $0.ref } + refs
        await saveOrder()
    }

    /// Drop a pinned tab before another tab (or first, onto All).
    func moveTab(_ ref: ListRef, before target: ListRef?) async {
        guard pinned.contains(ref), ref != target else { return }
        var refs = pinnedLists.map { $0.ref }
        refs.removeAll { $0 == ref }
        let i = target.flatMap { refs.firstIndex(of: $0) } ?? 0
        refs.insert(ref, at: i)
        pinned = refs
        await saveOrder()
    }

    /// After dragging tabs: `pinned` is already in the new order.
    func savePinnedOrder() async { await saveOrder() }

    private func saveOrder() async {
        saveCache()
        if demo { return }
        do {
            let enc = { (r: [ListRef]) in r.map { ["accountId": $0.accountId, "id": $0.id] } }
            let _: Empty = try await api.patch("/prefs", ["set": ["pinnedLists": enc(pinned), "listOrder": enc(listOrder)]])
        } catch {
            handle(error)
        }
    }

    func isPinned(_ list: ContactList, accountId: String) -> Bool {
        pinned.contains(ListRef(accountId: accountId, id: list.id))
    }

    func setPinned(_ list: ContactList, accountId: String, _ on: Bool) async {
        let ref = ListRef(accountId: accountId, id: list.id)
        if on, !pinned.contains(ref) { pinned.append(ref) }
        if !on { pinned.removeAll { $0 == ref } }
        saveCache()
        if demo { return }
        do {
            let _: Empty = try await api.patch("/prefs", ["set": ["pinnedLists": pinned.map { ["accountId": $0.accountId, "id": $0.id] }]])
        } catch {
            handle(error)
        }
    }

    // MARK: - Lists

    /// One account’s lists in your order, each followed by the lists inside it.
    func lists(for accountId: String) -> [ContactList] {
        nestedLists(for: accountId).map(\.list)
    }

    /// One account’s lists as a tree, with how deep each one sits.
    func nestedLists(for accountId: String) -> [(list: ContactList, depth: Int)] {
        tree(orderedLists.filter { $0.ref.accountId == accountId }).map { (list: $0.entry.list, depth: $0.depth) }
    }

    /// A list’s name indented for menus and pickers, which can’t be padded.
    static func indented(_ name: String, depth: Int) -> String {
        depth == 0 ? name : String(repeating: "\u{2003}", count: depth - 1) + "↳ " + name
    }

    private func rawLists(_ accountId: String) -> [ContactList] {
        accounts.first { $0.id == accountId }?.groups ?? []
    }

    func listName(_ id: String, accountId: String) -> String? {
        lists(for: accountId).first { $0.id == id }?.name
    }

    /// Add these contacts to a list, or take them out. False if it didn’t work.
    @discardableResult
    func setMembership(_ ids: [String], list: ContactList, accountId: String, add: Bool) async -> Bool {
        if demo {
            for id in ids {
                guard let i = contacts.firstIndex(where: { $0.id == id }) else { continue }
                if add, !contacts[i].groups.contains(list.id) { contacts[i].groups.append(list.id) }
                if !add { contacts[i].groups.removeAll { $0 == list.id } }
                details[id]?.card.groups = contacts[i].groups
            }
            return true
        }
        do {
            let r: ListResult = try await api.post("/lists", [
                "action": "members", "accountId": accountId, "groupId": list.id, (add ? "add" : "remove"): ids,
            ])
            applyLists(r, accountId: accountId)
            return true
        } catch {
            handle(error)
            return false
        }
    }

    @discardableResult
    func createList(_ name: String, accountId: String, sync: Bool = true) async -> ContactList? {
        if demo {
            let g = ContactList(id: "contactGroups/demo\(Int.random(in: 1000...9999))", name: name, system: false, local: sync ? nil : true)
            if let i = accounts.firstIndex(where: { $0.id == accountId }) { accounts[i].groups.append(g) }
            return g
        }
        do {
            let r: ListResult = try await api.post("/lists", ["action": "create", "accountId": accountId, "name": name, "sync": sync])
            applyLists(r, accountId: accountId)
            return r.group
        } catch {
            handle(error)
            return nil
        }
    }

    func renameList(_ list: ContactList, to name: String, accountId: String) async {
        if demo { return }
        do {
            let r: ListResult = try await api.post("/lists", ["action": "rename", "accountId": accountId, "groupId": list.id, "name": name])
            applyLists(r, accountId: accountId)
        } catch {
            handle(error)
        }
    }

    /// Turn a list’s syncing to Google on or off. It gets a new ID, which `listMoved` passes on.
    func setListSync(_ ref: ListRef, on: Bool, deleteLabel: Bool = false) async {
        guard listSyncing == nil, let i = accounts.firstIndex(where: { $0.id == ref.accountId }) else { return }
        if demo {
            if let j = accounts[i].groups.firstIndex(where: { $0.id == ref.id }) {
                accounts[i].groups[j].local = on ? nil : true
                accounts[i].groups[j].label = on || deleteLabel ? nil : true
            }
            return
        }
        listSyncing = ref
        defer { listSyncing = nil }
        syncSoonTask?.cancel()
        do {
            let r: ListResult = try await api.post("/lists", ["action": "sync", "accountId": ref.accountId, "groupId": ref.id, "on": on, "deleteLabel": deleteLabel])
            guard let g = r.group else { return }
            let to = ListRef(accountId: ref.accountId, id: g.id)
            if to != ref {
                let swap = { (r: ListRef) -> ListRef in r == ref ? to : r }
                pinned = pinned.map(swap)
                listOrder = listOrder.map(swap)
                listParents = listParents.map { p in
                    guard p.accountId == ref.accountId else { return p }
                    return ListParent(accountId: p.accountId, id: p.id == ref.id ? g.id : p.id, parentId: p.parentId == ref.id ? g.id : p.parentId)
                }
                listStyles = listStyles.map { $0.accountId == ref.accountId && $0.id == ref.id ? ListStyle(accountId: $0.accountId, id: g.id, color: $0.color, emoji: $0.emoji) : $0 }
                for c in contacts.indices { contacts[c].groups = contacts[c].groups.map { $0 == ref.id ? g.id : $0 } }
                for id in details.keys { details[id]?.card.groups = (details[id]?.card.groups ?? []).map { $0 == ref.id ? g.id : $0 } }
            }
            if let i = accounts.firstIndex(where: { $0.id == ref.accountId }) { accounts[i].groups = r.groups }
            if to != ref { listMoved = ListMove(from: ref, to: to) }
            if deleteLabel, g.label == true {
                alert("Label not deleted", "\(g.name) no longer syncs, but its label couldn’t be deleted in Google.")
            }
            // Its fields and columns, which the server moved over.
            await refresh(sync: false)
        } catch {
            handle(error)
        }
    }

    func deleteList(_ list: ContactList, accountId: String) async {
        if demo { return }
        do {
            let r: ListResult = try await api.post("/lists", ["action": "delete", "accountId": accountId, "groupId": list.id])
            listStyles.removeAll { $0.accountId == accountId && $0.id == list.id } // the server forgets it too
            applyLists(r, accountId: accountId)
        } catch {
            handle(error)
        }
    }

    // MARK: - Archive

    /// A contact, live or archived.
    func row(_ id: String) -> ContactRow? {
        contacts.first { $0.id == id } ?? archived.first { $0.id == id }
    }

    enum ArchiveAction: String { case archive, restore, forget }

    /// Archive, restore or delete-for-good. Returns the IDs that were done.
    @discardableResult
    func archive(_ action: ArchiveAction, ids: [String], etags: [String: String] = [:]) async -> [String] {
        guard !ids.isEmpty else { return [] }
        if demo {
            switch action {
            case .archive:
                archived += contacts.filter { ids.contains($0.id) }
                contacts.removeAll { ids.contains($0.id) }
                for id in ids {
                    let groups = details[id]?.card.groups ?? []
                    details[id]?.archived = .init(at: Date().timeIntervalSince1970 * 1000, groups: groups)
                }
            case .restore:
                contacts += archived.filter { ids.contains($0.id) }
                archived.removeAll { ids.contains($0.id) }
                for id in ids { details[id]?.archived = nil }
            case .forget:
                archived.removeAll { ids.contains($0.id) }
            }
            return ids
        }
        struct R: Decodable {
            struct Skip: Decodable { let id: String; let reason: String }
            let done: [String]
            let skipped: [Skip]
        }
        do {
            let r: R = try await api.post("/archive", ["action": action.rawValue, "ids": ids, "etags": etags])
            for id in r.done { details[id] = nil }
            await refresh(sync: false, quiet: true)
            if action == .archive || action == .restore { syncSoon() }
            if !r.skipped.isEmpty {
                let changed = r.skipped.contains { $0.reason == "changed" }
                alert(action == .archive ? "Not Archived" : "Not Restored",
                      changed ? "\(r.skipped.count == 1 ? "This contact" : "Some contacts") changed in Google since your last sync. Pull to sync, then try again."
                              : r.skipped[0].reason)
            }
            return r.done
        } catch {
            handle(error)
            return []
        }
    }

    // MARK: - Merge

    /// Where the people differ (to choose) and what the merged contact gets from all of them.
    func mergePreview(_ ids: [String]) async throws -> MergePreview {
        if demo { return MergePreview.demo(ids.compactMap { id in contacts.first { $0.id == id } }) }
        return try await api.post("/contacts/merge", ["ids": ids, "preview": true])
    }

    /// Merge them into one. The others are deleted from Google; their Ligatures data moves over.
    func merge(_ preview: MergePreview, picks: [String: Int]) async throws -> MergeResult {
        let ids = preview.people.map(\.id)
        if demo {
            let keep = ids[preview.keep]
            let gone = ids.filter { $0 != keep }
            if let name = preview.choices.first(where: { $0.key == "name" })?.options.first(where: { $0.index == picks["name"] })?.text,
               let i = contacts.firstIndex(where: { $0.id == keep }) {
                contacts[i].displayName = name
            }
            contacts.removeAll { gone.contains($0.id) }
            return MergeResult(id: keep, merged: gone, changed: [])
        }
        var etags: [String: String] = [:]
        for p in preview.people { etags[p.id] = p.etag ?? "" }
        let r: MergeResult = try await api.post("/contacts/merge", ["ids": ids, "etags": etags, "picks": picks])
        for id in ids { details[id] = nil }
        await refresh(sync: false, quiet: true)
        syncSoon()
        return r
    }

    /// Undo a contact’s latest edit, in Google too. Returns the names of anything left alone
    /// because it changed again since, or nil if nothing was undone.
    @discardableResult
    func undoEdit(_ id: String) async -> [String]? {
        guard let e = details[id]?.lastEdit else { return nil }
        if demo {
            guard let was = demoUndo.removeValue(forKey: e.id) else { return nil }
            apply(was)
            return []
        }
        struct R: Decodable { let contact: ContactDetail; let kept: [String] }
        do {
            let r: R = try await api.post("/contacts/undo", ["id": e.id])
            apply(r.contact)
            syncSoon()
            return r.kept
        } catch {
            if let fresh = (error as? APIError)?.contact { apply(fresh) }
            handle(error)
            return nil
        }
    }

    /// Undo a contact’s latest merge: the others come back to Google as they were. Returns
    /// whether the contact that stayed had changed since (and so was left as it is).
    @discardableResult
    func unmerge(_ id: String) async -> Bool? {
        guard let m = details[id]?.merge else { return nil }
        if demo {
            details[id]?.merge = nil
            return false
        }
        struct R: Decodable { let id: String; let restored: [String]; let kept: Bool }
        do {
            let r: R = try await api.post("/contacts/unmerge", ["id": m.id])
            await refresh(sync: false, quiet: true)
            await loadDetail(r.id)
            syncSoon()
            return r.kept
        } catch {
            handle(error)
            return nil
        }
    }

    // MARK: - Relationships (kept only in Ligature)

    /// People shown together, by contact ID.
    var together: [String: [ContactRow]] { Together.groups(contacts, relationships) }

    func relationships(of id: String) -> [Relationship] {
        let ids = Set(contacts.map(\.id))
        return relationships.filter { ($0.a == id || $0.b == id) && ids.contains($0.other(than: id)) }
    }

    /// Add or replace the relationship between two people. Returns false if it didn’t save.
    func saveRelationship(me: String, other: String, role: RelationRole, label: String, together: Bool, replacing old: Relationship?) async -> Bool {
        let (a, b) = role.otherIsA == true ? (other, me) : (me, other)
        let kind = role.kind
        let text = kind == "other" ? label.trimmingCharacters(in: .whitespaces) : ""
        func samePair(_ r: Relationship) -> Bool { (r.a == a && r.b == b) || (r.a == b && r.b == a) }
        do {
            let saved: Relationship
            if demo {
                saved = Relationship(id: old?.id ?? UUID().uuidString, a: a, b: b, kind: kind, label: text, combined: together)
            } else {
                struct R: Decodable { let relationship: Relationship }
                let r: R = try await api.post("/relationships", ["a": a, "b": b, "kind": kind, "label": text, "combined": together])
                saved = r.relationship
            }
            relationships.removeAll { $0.id == saved.id || samePair($0) }
            relationships.append(saved)
            saveCache()
            return true
        } catch {
            handle(error)
            return false
        }
    }

    func removeRelationship(_ r: Relationship) async {
        if !demo {
            do {
                let _: Empty = try await api.delete("/relationships/\(r.id)")
            } catch let e as APIError where e.status == 404 {
                // Already gone.
            } catch {
                return handle(error)
            }
        }
        relationships.removeAll { $0.id == r.id }
        saveCache()
    }

    // MARK: - Reminders (kept only in Ligatures; notifications come from this iPhone)

    /// Open reminders about someone, soonest first.
    func reminders(of id: String) -> [Reminder] {
        reminders.filter { $0.contactId == id && !$0.done }.sorted { $0.at < $1.at }
    }

    /// The server sends reminders to this iPhone as pushes, so it doesn’t schedule its own.
    @ObservationIgnored private var pushActive = false
    @ObservationIgnored private var deviceRegistered = false

    func loadReminders() async {
        if demo || api.token == nil { return }
        if !deviceRegistered { await registerDevice() }
        struct R: Decodable { let reminders: [Reminder]; let push: Bool? }
        let device = ReminderAlerts.deviceToken.map { "?device=\($0)" } ?? ""
        guard let r: R = try? await api.get("/reminders\(device)"), !demo else { return }
        reminders = r.reminders
        pushActive = r.push ?? false
        ReminderAlerts.pushActive = pushActive
        saveCache()
        await scheduleReminders()
    }

    /// A reminder changed from outside the app’s screens (a notification’s button).
    func applyReminder(_ r: Reminder) async {
        reminders.removeAll { $0.id == r.id }
        reminders.append(r)
        saveCache()
        await scheduleReminders()
    }

    /// Tell the server this iPhone’s push token, so reminders arrive even when the app’s closed.
    func registerDevice(force: Bool = false) async {
        guard !demo, api.token != nil, let token = ReminderAlerts.deviceToken, force || !deviceRegistered else { return }
        #if DEBUG
        let env = "development"
        #else
        let env = "production"
        #endif
        if let _: Empty = try? await api.post("/devices", ["token": token, "env": env]) { deviceRegistered = true }
    }

    /// Add a reminder, or change one. Returns false if it didn’t save.
    func saveReminder(contactId: String, at date: Date, note: String, replacing old: Reminder?) async -> Bool {
        let at = (date.timeIntervalSince1970 * 1000).rounded()
        let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let saved: Reminder
            if demo {
                saved = Reminder(id: old?.id ?? UUID().uuidString, contactId: contactId, at: at, note: text, done: false)
            } else {
                struct R: Decodable { let reminder: Reminder }
                let body: [String: Any] = ["at": Int64(at), "note": text]
                let r: R = old == nil
                    ? try await api.post("/reminders", body.merging(["contactId": contactId]) { a, _ in a })
                    : try await api.patch("/reminders/\(old!.id)", body)
                saved = r.reminder
            }
            reminders.removeAll { $0.id == saved.id }
            reminders.append(saved)
            saveCache()
            if !demo, !(await ReminderAlerts.allowed()) {
                alert("Notifications are off", "Turn on notifications for Ligatures in Settings to be reminded on this iPhone.")
            }
            await scheduleReminders()
            return true
        } catch {
            handle(error)
            return false
        }
    }

    func completeReminder(_ r: Reminder) async {
        if !demo {
            do {
                let _: Empty = try await api.patch("/reminders/\(r.id)", ["done": true])
            } catch let e as APIError where e.status == 404 {
                // Already gone.
            } catch {
                return handle(error)
            }
        }
        if let i = reminders.firstIndex(where: { $0.id == r.id }) { reminders[i].done = true }
        saveCache()
        await scheduleReminders()
    }

    func removeReminder(_ r: Reminder) async {
        if !demo {
            do {
                let _: Empty = try await api.delete("/reminders/\(r.id)")
            } catch let e as APIError where e.status == 404 {
                // Already gone.
            } catch {
                return handle(error)
            }
        }
        reminders.removeAll { $0.id == r.id }
        saveCache()
        await scheduleReminders()
    }

    /// Line up this iPhone’s notifications with the open reminders. Demo reminders never notify.
    func scheduleReminders() async {
        if demo { return }
        await ReminderAlerts.schedule(reminders.filter { !$0.done }, push: pushActive) { [weak self] id in self?.row(id)?.displayName }
    }

    // MARK: - Map

    /// Fetch where everyone is, then look up the rest a few at a time while `keepGoing` holds.
    func loadMap(keepGoing: @escaping () -> Bool) async {
        if demo { mapLoaded = true; return }
        do {
            let r: MapResponse = try await api.get("/map")
            takeMap(r)
        } catch {
            if let e = error as? APIError, e.code == "offline" { return }
            return handle(error)
        }
        guard !lookingUp else { return }
        lookingUp = true
        defer { lookingUp = false }
        mapStalled = false
        while mapPending > 0, keepGoing() {
            do {
                let r: MapResponse = try await api.post("/map/geocode", [:])
                takeMap(r)
                if r.stalled == true { mapStalled = true; break }
                if r.busy == true { try? await Task.sleep(for: .seconds(3)) }
            } catch {
                break
            }
        }
    }

    /// Someone with an address but nothing on the map yet (new, or never looked up because the
    /// map wasn’t open): look theirs up now, once per address per launch.
    func lookUpPlaces(_ d: ContactDetail) async {
        if demo || d.archived != nil || d.card.addresses.isEmpty { return }
        guard mapLoaded, !mapPoints.contains(where: { $0.id == d.id }) else { return }
        let key = d.id + " " + d.card.addresses.map(\.value).joined(separator: "|")
        guard !lookedUp.contains(key) else { return }
        lookedUp.insert(key)
        let id = d.id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? d.id
        for _ in 0..<3 {
            guard let r: MapResponse = try? await api.post("/map/geocode?id=\(id)", [:]) else { return }
            takeMap(r)
            if mapPoints.contains(where: { $0.id == d.id }) || r.busy != true { return }
            try? await Task.sleep(for: .seconds(3))
        }
    }
    @ObservationIgnored private var lookedUp: Set<String> = []

    func loadPins() async {
        if demo { return }
        struct R: Decodable { let pins: [Pin] }
        if let r: R = try? await api.get("/pins") { pins = r.pins }
    }

    func searchPlaces(_ q: String) async throws -> [Place] {
        if demo {
            return [Place(name: q, address: "\(q), Portland, OR", lat: 45.52, lng: -122.68)]
        }
        struct R: Decodable { let places: [Place] }
        let enc = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? q
        let r: R = try await api.get("/places?q=\(enc)")
        return r.places
    }

    func addPin(_ place: Place, label: String) async -> Bool {
        do {
            let pin: Pin
            if demo {
                pin = Pin(id: UUID().uuidString, label: label, address: place.address, lat: place.lat, lng: place.lng)
            } else {
                struct R: Decodable { let pin: Pin }
                let r: R = try await api.post("/pins", ["label": label, "lat": place.lat, "lng": place.lng, "address": place.address])
                pin = r.pin
            }
            pins.append(pin)
            return true
        } catch {
            handle(error)
            return false
        }
    }

    func renamePin(_ pin: Pin, to label: String) async {
        guard let i = pins.firstIndex(where: { $0.id == pin.id }) else { return }
        let old = pins[i].label
        pins[i].label = label
        if demo { return }
        do {
            struct R: Decodable { let pin: Pin }
            let _: R = try await api.patch("/pins/\(pin.id)", ["label": label])
        } catch {
            if let j = pins.firstIndex(where: { $0.id == pin.id }) { pins[j].label = old }
            handle(error)
        }
    }

    func removePin(_ pin: Pin) async {
        if !demo {
            do {
                let _: Empty = try await api.delete("/pins/\(pin.id)")
            } catch {
                return handle(error)
            }
        }
        pins.removeAll { $0.id == pin.id }
    }

    private func takeMap(_ r: MapResponse) {
        mapPoints = r.points
        mapFailed = Set((r.failed ?? []).map(\.id))
        mapPending = r.pending
        mapLoaded = true
    }

    // MARK: - Helpers

    private func refreshContacts() async {
        if let c: ContactsResponse = try? await api.get("/contacts") {
            contacts = c.contacts
            relationships = c.relationships ?? relationships
            saveCache()
        }
    }

    /// Fold a fresh copy of one contact into the list and the detail cache.
    private func apply(_ d: ContactDetail) {
        details[d.id] = d
        if let i = contacts.firstIndex(where: { $0.id == d.id }) {
            var r = contacts[i]
            r.givenName = d.card.givenName
            r.familyName = d.card.familyName
            r.displayName = d.card.displayName
            r.organization = d.card.organization
            r.title = d.card.title
            r.email = d.card.emails.first?.value ?? ""
            r.phone = (d.card.phones.first { $0.label.range(of: "mobile|cell|iphone", options: [.regularExpression, .caseInsensitive]) != nil } ?? d.card.phones.first)?.value ?? ""
            r.photoUrl = d.card.photoUrl
            r.groups = d.card.groups
            r.fields = d.fields
            r.draft = d.draft
            if let search = d.search { r.search = search }
            contacts[i] = r
        }
        saveCache()
    }

    private func applyLists(_ r: ListResult, accountId: String) {
        syncSoon()
        if let i = accounts.firstIndex(where: { $0.id == accountId }) { accounts[i].groups = r.groups }
        for c in r.contacts {
            if let i = contacts.firstIndex(where: { $0.id == c.id }) { contacts[i].groups = c.groups }
            if details[c.id] != nil {
                details[c.id]?.card.groups = c.groups
                details[c.id]?.etag = c.etag
            }
        }
        saveCache()
    }

    func handle(_ error: Error) {
        if error is CancellationError { return }
        if let e = error as? APIError, e.code == "signed_out" || e.status == 401 { return expired() }
        alert("Something went wrong", error.localizedDescription)
    }

    func alert(_ title: String, _ message: String) {
        alertTitle = title
        alertMessage = message
        showAlert = true
    }

    /// Signed out from another device, or the sign-in ran out.
    private func expired() {
        forget()
    }

    // MARK: - Cache, so the app opens instantly and works offline for reading

    private struct Cache: Codable {
        var accounts: [Account]
        var fields: [FieldDef]
        var contacts: [ContactRow]
        var details: [String: ContactDetail]
        var pinned: [ListRef]?
        var listOrder: [ListRef]?
        var listParents: [ListParent]?
        var listStyles: [ListStyle]?
        var relationships: [Relationship]?
        var archived: [ContactRow]?
        var reminders: [Reminder]?
    }

    private var cacheURL: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("cache.json")
    }

    private func saveCache() {
        guard !demo else { return }
        let cache = Cache(accounts: accounts, fields: fields, contacts: contacts, details: details, pinned: pinned, listOrder: listOrder, listParents: listParents, listStyles: listStyles, relationships: relationships, archived: archived, reminders: reminders)
        if let data = try? JSONEncoder().encode(cache) {
            try? data.write(to: cacheURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    private func loadCache() -> Bool {
        guard let data = try? Data(contentsOf: cacheURL), let c = try? JSONDecoder().decode(Cache.self, from: data) else { return false }
        accounts = c.accounts
        fields = c.fields
        contacts = c.contacts
        details = c.details
        pinned = c.pinned ?? []
        listOrder = c.listOrder ?? []
        listParents = c.listParents ?? []
        listStyles = c.listStyles ?? []
        relationships = c.relationships ?? []
        archived = c.archived ?? []
        reminders = c.reminders ?? []
        return !contacts.isEmpty
    }

    private func clearCache() {
        try? FileManager.default.removeItem(at: cacheURL)
    }
}
