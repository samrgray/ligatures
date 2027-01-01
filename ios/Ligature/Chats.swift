import SwiftUI
import UIKit

// Signal, iMessage and text messages, live from your Mac each time (see public/mac/helper.mjs).
// Nothing is saved on the server, and here only until the app closes.

struct ChatMessage: Codable, Identifiable, Hashable {
    /// Starts with its conversation’s ID and a space.
    let id: String
    /// "signal" or "imessage" (which covers SMS and RCS too).
    let service: String
    /// "in" from them, "out" from you.
    let direction: String
    var text: String
    /// What came with it: "photo", "voice message"…
    let attachments: [String]
    /// Milliseconds since 1970.
    let at: Double
    /// For yours: sent, sending or failed.
    let status: String?
    /// Who wrote it, in a group.
    var sender: String? = nil
    /// Which of the attachments are photos that can be shown.
    var photos: [Int]? = nil
    /// The ones that can be played or opened.
    var files: [ChatFile]? = nil
    var reply: ChatQuote? = nil
    var reactions: [ChatReaction]? = nil
    var edited: Bool? = nil
    /// For yours: they’ve read it.
    var seen: Bool? = nil
    var can: ChatAbilities? = nil

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
    var mine: Bool { direction == "out" }
    var attached: String { Self.list(attachments) }
    /// The attachments that don’t show as photos or files.
    var otherAttached: String {
        let shown = Set((photos ?? []) + (files ?? []).map(\.n))
        return Self.list(attachments.enumerated().filter { !shown.contains($0.offset) }.map(\.element))
    }
    /// All of it in a line, for lists and VoiceOver.
    var summary: String { [text, attached].filter { !$0.isEmpty }.joined(separator: " · ") }
    var who: String { mine ? "You" : (sender ?? "").isEmpty ? "Them" : sender! }

    var canReply: Bool { can?.reply == true }
    var canReact: Bool { can?.react == true }
    var canEdit: Bool { (can?.editUntil ?? 0) > Date().timeIntervalSince1970 * 1000 }
    var canUnsend: Bool { (can?.unsendUntil ?? 0) > Date().timeIntervalSince1970 * 1000 }

    private static func list(_ all: [String]) -> String {
        all.map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: ", ")
    }
}

/// A voice message, video or other file in a message. It stays on your Mac until you open it.
struct ChatFile: Codable, Hashable {
    let n: Int
    /// "voice", "audio", "video" or "file".
    let kind: String
    var name: String? = nil
    var size: Double? = nil
    var duration: Double? = nil

    var isSound: Bool { kind == "voice" || kind == "audio" }
    var title: String {
        switch kind {
        case "voice": "Voice message"
        case "audio": "Audio"
        case "video": "Video"
        default: (name ?? "").isEmpty ? "File" : name!
        }
    }
    /// How long or how big it is.
    var detail: String {
        if let duration, duration > 0 { return clockText(duration) }
        if let size, size > 0 { return fileSizeText(size) }
        return ""
    }
}

/// Disappearing messages: how long until they do, in seconds (0 for never), and what it can be if not anything.
struct ChatTimer: Codable, Hashable {
    var expires: Double
    var allowed: [Double]? = nil

    /// The times Signal itself offers.
    static let times: [Choice] = [
        Choice(seconds: 0, label: "Off"), Choice(seconds: 30, label: "30 Seconds"), Choice(seconds: 300, label: "5 Minutes"), Choice(seconds: 3600, label: "1 Hour"),
        Choice(seconds: 28800, label: "8 Hours"), Choice(seconds: 86400, label: "1 Day"), Choice(seconds: 604800, label: "1 Week"), Choice(seconds: 2419200, label: "4 Weeks"),
    ]

    struct Choice: Identifiable {
        let seconds: Double
        let label: String
        var id: Double { seconds }
    }

    var choices: [Choice] {
        var all = Self.times.filter { $0.seconds == 0 || allowed?.contains($0.seconds) ?? true }
        if !all.contains(where: { $0.seconds == expires }) { all.append(Choice(seconds: expires, label: "Custom")) }
        return all
    }
    var label: String { choices.first { $0.seconds == expires }?.label ?? "Off" }
}

/// The message another one answers.
struct ChatQuote: Codable, Hashable {
    let sender: String?
    let mine: Bool?
    let text: String
}

struct ChatReaction: Codable, Hashable {
    let emoji: String
    var count: Int
    var mine: Bool
}

/// What this chat allows for a message, as Beeper reports it.
struct ChatAbilities: Codable, Hashable {
    var reply: Bool? = nil
    var react: Bool? = nil
    /// The only reactions allowed. Nil means any.
    var emoji: [String]? = nil
    /// Milliseconds since 1970; 0 means never.
    var editUntil: Double? = nil
    var unsendUntil: Double? = nil
}

/// Somewhere a message can go: a conversation you have, or a number to start one with.
struct ChatTarget: Codable, Identifiable, Hashable {
    let id: String
    let service: String
    let address: String
    let existing: Bool
    /// Nil where disappearing messages can’t be set.
    var timer: ChatTimer? = nil
    /// The threads it stands for: Messages can keep one each for iMessage, SMS and RCS.
    var chats: [String]? = nil

    var threads: [String] { chats ?? (existing ? [String(id.dropFirst("chat ".count))] : []) }
}

/// A group chat they’re in with you, and your latest message there (or theirs, if you’ve said nothing lately).
struct ChatGroup: Codable, Identifiable, Hashable {
    let id: String
    let service: String
    let name: String
    let count: Int
    /// Where a message to the group goes. Nil if you can only read it.
    var target: String? = nil
    var timer: ChatTimer? = nil
    let message: ChatMessage

    var title: String { name.isEmpty ? "Group" : name }
}

struct ChatGroupPage: Codable {
    let messages: [ChatMessage]
    var next: String? = nil
}

struct ChatPage: Codable {
    let connected: Bool
    let messages: [ChatMessage]
    let targets: [ChatTarget]
    let next: String?
    /// How far back `messages` is complete: anything before this may have gaps.
    let from: Double?
    var groups: [ChatGroup]? = nil
    /// The optional typing extras that are on, by service, and whether each is working.
    var typing: [String: Bool]? = nil
}

struct ChatTyping: Decodable {
    let typing: [String]
}

func chatServiceName(_ service: String) -> String { service == "signal" ? "Signal" : "iMessage or text" }

/// A photo picked to send: small enough to go quickly.
struct ChatPhotoDraft {
    let id = UUID().uuidString
    let data: Data
    let type: String
    let image: UIImage
    /// What the Mac calls it, once it has it. Good for 15 minutes.
    var token: String?

    private static let most = 8 * 1024 * 1024
    private static let side: CGFloat = 2048

    /// Throws if it can’t be opened, or is a GIF that’s too big.
    init(_ raw: Data) throws {
        guard let picked = UIImage(data: raw) else {
            throw APIError(status: 0, message: "That photo can’t be opened here.", code: nil, contact: nil)
        }
        // GIFs go as they are, so they still move.
        if raw.starts(with: Array("GIF8".utf8)) {
            guard raw.count <= Self.most else { throw APIError(status: 0, message: "That GIF is too big to send. The most is 8 MB.", code: nil, contact: nil) }
            data = raw
            type = "image/gif"
            image = picked
            return
        }
        let pixels = CGSize(width: picked.size.width * picked.scale, height: picked.size.height * picked.scale)
        let scale = min(1, Self.side / max(pixels.width, pixels.height, 1))
        let size = CGSize(width: max(1, (pixels.width * scale).rounded()), height: max(1, (pixels.height * scale).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        // Drawing it again also turns it upright and leaves out where it was taken.
        let small = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            picked.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let jpeg = small.jpegData(compressionQuality: 0.85) else {
            throw APIError(status: 0, message: "That photo can’t be opened here.", code: nil, contact: nil)
        }
        data = jpeg
        type = "image/jpeg"
        image = small
    }
}

/// One conversation: everything with one contact, just Signal or texts with them, or one group they’re in. Kept by the store while
/// the app is open, so the card, the Messages list and what you’ve half written all agree.
@MainActor
@Observable
final class ChatModel {
    let contactId: String
    /// Set for a group chat.
    let group: ChatGroup?
    /// Set for one conversation with them, from Messages. Nil for everything with them.
    let only: InboxChat?
    @ObservationIgnored private let store: Store

    private(set) var messages: [ChatMessage] = []
    private(set) var targets: [ChatTarget] = []
    private(set) var groups: [ChatGroup] = []
    private(set) var next: String?
    private(set) var loaded = false
    private(set) var loadingOlder = false
    private(set) var sending = false
    private(set) var error: String?
    /// Services they’re typing on right now, with the optional extras.
    private(set) var typists: [String] = []
    var sendError: String?

    // What you’re writing.
    var text = ""
    var photo: ChatPhotoDraft?
    var file: FileDraft?
    /// The message a search found.
    private(set) var found: String?
    private var groupTimer: ChatTimer?
    private(set) var settingTimer = false
    private(set) var replying: ChatMessage?
    private(set) var editing: ChatMessage?
    private(set) var picked: String?
    private var kept = ""

    private var from: Double = 0
    @ObservationIgnored private var hasOlder = false
    @ObservationIgnored private var loading = false
    @ObservationIgnored private var loadedAt = Date.distantPast
    @ObservationIgnored private var triedAt = Date.distantPast
    @ObservationIgnored private var request: (key: String, id: String)?
    @ObservationIgnored private var extras: [String: Bool] = [:]
    @ObservationIgnored private var typingAsked = Date.distantPast
    /// What they’ve been shown of your typing.
    @ObservationIgnored private var typed: (target: String, shown: Date, last: Date)?

    init(contactId: String, group: ChatGroup?, only: InboxChat?, store: Store) {
        self.contactId = contactId
        self.group = group
        self.only = only
        self.store = store
        groupTimer = group?.timer
    }

    /// Oldest first, leaving out anything older than a gap.
    var shown: [ChatMessage] { messages.filter { $0.at >= from }.sorted { $0.at < $1.at } }
    var target: ChatTarget? { targets.first { $0.id == picked } ?? targets.first }
    /// Where a message goes. Nil if there’s nowhere to send one.
    var sendsTo: String? { group == nil ? target?.id : group?.target }
    private var body: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var canSend: Bool { !sending && sendsTo != nil && (!body.isEmpty || (hasAttachment && editing == nil)) }
    var hasAttachment: Bool { photo != nil || file != nil }
    /// Nil where disappearing messages can’t be set.
    var timer: ChatTimer? { group == nil ? target?.timer : groupTimer }

    // MARK: - Reading

    /// Called every few seconds while it’s on screen: looks for new messages, less often when the Mac is out of reach.
    func poll() async {
        if !sending, !loading, !loadingOlder, Date().timeIntervalSince(triedAt) > (error == nil ? 15 : 60) { await load() }
    }

    func load() async {
        while loading {
            if Task.isCancelled { return }
            try? await Task.sleep(for: .milliseconds(150))
        }
        loading = true
        defer { loading = false }
        do {
            if let group {
                take(try await store.chatGroup(contactId, group: group.id, page: nil))
            } else {
                take(narrowed(try await store.chats(contactId, page: nil)))
            }
            loadedAt = .now
            loaded = true
            error = nil
        } catch is CancellationError {
            return
        } catch {
            show(error)
        }
        triedAt = .now
    }

    /// Only what belongs to this conversation, when it’s one of several with them.
    private func narrowed(_ page: ChatPage) -> ChatPage {
        guard let only else { return page }
        let threads = only.threads
        let mine = { (m: ChatMessage, t: String) in m.id.hasPrefix(t + " ") }
        let messages = page.messages.filter { m in threads.contains { mine(m, $0) } }
        // Where each thread left off. Asking with only these reads only these.
        let left = (page.next?.data(using: .utf8)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: String] } ?? [:]
        let next = left.filter { threads.contains($0.key) }
        // With several threads, what’s older than where one stops may have gaps.
        let from = threads.count < 2 ? 0 : next.keys.map { t in page.messages.filter { mine($0, t) }.map(\.at).min() ?? page.from ?? 0 }.max() ?? 0
        var target = page.targets.first { $0.id == only.target || !Set($0.threads).isDisjoint(with: threads) }
        if target == nil, let id = only.target { target = ChatTarget(id: id, service: only.service, address: "", existing: true, timer: only.timer, chats: threads) }
        return ChatPage(connected: page.connected, messages: messages, targets: only.target == nil ? [] : [target].compactMap { $0 },
                        next: next.isEmpty ? nil : (try? JSONSerialization.data(withJSONObject: next)).flatMap { String(data: $0, encoding: .utf8) },
                        from: from, groups: nil, typing: page.typing)
    }

    private func take(_ page: ChatGroupPage) {
        // Older ones you loaded stay, unless so long has passed that there could be a gap.
        if hasOlder, Date().timeIntervalSince(loadedAt) < 600, let oldest = page.messages.map(\.at).min() {
            let fresh = Set(page.messages.map(\.id))
            messages = page.messages + messages.filter { $0.at <= oldest && !fresh.contains($0.id) }
        } else {
            messages = page.messages
            next = page.next
            hasOlder = false
        }
    }

    private func take(_ page: ChatPage) {
        let oldest = page.from ?? 0
        // Older ones you loaded stay, unless so long has passed that there could be a gap.
        if hasOlder, Date().timeIntervalSince(loadedAt) < 600 {
            let fresh = Set(page.messages.map(\.id))
            messages = page.messages + messages.filter { $0.at < oldest && !fresh.contains($0.id) }
        } else {
            messages = page.messages
            next = page.next
            from = oldest
            hasOlder = false
        }
        targets = page.targets
        groups = page.groups ?? []
        extras = page.typing ?? [:]
        // Keep sending the way the last message came, unless you’ve picked another.
        if !targets.contains(where: { $0.id == picked }) { picked = targets.first?.id }
    }

    func older() async {
        guard let cursor = next, !loadingOlder else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        do {
            let have = Set(messages.map(\.id))
            if let group {
                let page = try await store.chatGroup(contactId, group: group.id, page: cursor)
                messages += page.messages.filter { !have.contains($0.id) }
                next = page.next == cursor ? nil : page.next
            } else {
                let page = narrowed(try await store.chats(contactId, page: cursor))
                messages += page.messages.filter { !have.contains($0.id) }
                next = page.next
                from = page.from ?? 0
            }
            hasOlder = true
        } catch is CancellationError {
            return
        } catch {
            show(error)
        }
    }

    /// Goes back to a message a search found. False if it’s too far back.
    func goTo(_ id: String) async -> Bool {
        found = id
        if !loaded { await load() }
        for _ in 0..<25 where !shown.contains(where: { $0.id == id }) {
            guard next != nil, error == nil, !Task.isCancelled else { break }
            await older()
        }
        return shown.contains { $0.id == id }
    }

    func forgetFound() { if found != nil { found = nil } }

    private func show(_ error: Error) {
        if (error as? APIError)?.code == "signed_out" { return store.handle(error) }
        self.error = error.localizedDescription
    }

    // MARK: - Writing

    func pick(_ id: String) {
        picked = id
        // The message you were answering is in the other conversation.
        if let r = replying, target(of: r) != id { replying = nil }
    }

    /// The conversation a message is in, as somewhere to send.
    private func target(of m: ChatMessage) -> String? {
        targets.first { $0.existing && $0.threads.contains { m.id.hasPrefix($0 + " ") } }?.id
    }

    /// The very thread a message is in, which a reply has to go to.
    private func thread(of m: ChatMessage) -> String? {
        guard group == nil else { return nil }
        return targets.flatMap(\.threads).first { m.id.hasPrefix($0 + " ") }.map { "chat " + $0 }
    }

    func startReply(_ m: ChatMessage) {
        guard !sending else { return }
        stopEditing()
        replying = m
        if group == nil, let t = target(of: m) { picked = t }
    }

    func stopReply() { replying = nil }

    func startEditing(_ m: ChatMessage) {
        guard !sending else { return }
        stopEditing()
        kept = text
        editing = m
        text = m.text
    }

    func stopEditing() {
        guard editing != nil else { return }
        editing = nil
        text = kept
        kept = ""
    }

    func addPhoto(_ data: Data) {
        guard !sending, editing == nil else { return }
        do {
            photo = try ChatPhotoDraft(data)
            file = nil
            sendError = nil
        } catch {
            sendError = error.localizedDescription
        }
    }

    func addFile(_ make: () throws -> FileDraft) {
        guard !sending, editing == nil else { return }
        do {
            file = try make()
            photo = nil
            sendError = nil
        } catch {
            sendError = error.localizedDescription
        }
    }

    /// Sets when messages disappear, for everyone in the conversation.
    func setTimer(_ seconds: Double) async {
        guard let chat = sendsTo?.replacingOccurrences(of: "^chat ", with: "", options: .regularExpression), let was = timer, was.expires != seconds, !settingTimer else { return }
        settingTimer = true
        sendError = nil
        showTimer(seconds)
        do {
            try await store.expireChat(contactId, chat: chat, seconds: seconds)
        } catch {
            showTimer(was.expires)
            if (error as? APIError)?.code == "signed_out" { store.handle(error) }
            if !(error is CancellationError) { sendError = error.localizedDescription }
        }
        settingTimer = false
    }

    private func showTimer(_ seconds: Double) {
        if group != nil {
            groupTimer?.expires = seconds
        } else if let i = targets.firstIndex(where: { $0.id == target?.id }) {
            targets[i].timer?.expires = seconds
        }
    }

    func send() async {
        guard canSend, let to = replying.flatMap(thread(of:)) ?? sendsTo else { return }
        let body = self.body
        sending = true
        sendError = nil
        if let m = editing {
            let done = body == m.text ? true : await change(m, "edit", text: body)
            if done { stopEditing() }
            sending = false
            return
        }
        typed = nil // the message itself ends it
        // If the connection drops, trying again reuses the same request, so it can’t send twice.
        let key = [to, body, photo?.id ?? file?.id ?? "", replying?.id ?? ""].joined(separator: "\n")
        let id = request.flatMap { $0.key == key ? $0.id : nil } ?? UUID().uuidString
        request = (key, id)
        do {
            var again = false
            while true {
                if let p = photo, p.token == nil { photo?.token = try await store.uploadChatPhoto(p.data, type: p.type) }
                if let f = file, f.token == nil { file?.token = try await store.uploadChatFile(f) }
                do {
                    try await store.sendChat(contactId, group: group, target: to, service: group?.service ?? target?.service ?? "", text: body,
                                             photo: photo?.token ?? file?.token, file: file, replyTo: replying, requestId: id)
                    break
                } catch let e as APIError where e.code == "photo_gone" && !again {
                    // The Mac has forgotten the photo (it restarted, say), and sent nothing: give it again.
                    again = true
                    photo?.token = nil
                    file?.token = nil
                }
            }
            text = ""
            photo = nil
            file = nil
            replying = nil
            request = nil
        } catch is CancellationError {
            sendError = "Ligatures lost track of this message. Check the conversation before sending it again."
        } catch {
            // The server answered, so another try is a new message.
            if let e = error as? APIError, e.status != 0 { request = nil }
            if (error as? APIError)?.code == "signed_out" { store.handle(error) }
            sendError = error.localizedDescription
        }
        await load()
        sending = false
    }

    func react(_ m: ChatMessage, _ emoji: String) async {
        let had = m.reactions?.first { $0.emoji == emoji }?.mine == true
        // Show it at once. You get one reaction each, so a new one takes the old one’s place.
        if let i = messages.firstIndex(where: { $0.id == m.id }) {
            var all = (messages[i].reactions ?? []).compactMap { r -> ChatReaction? in
                guard r.mine else { return r }
                return r.count > 1 ? ChatReaction(emoji: r.emoji, count: r.count - 1, mine: false) : nil
            }
            if !had {
                if let same = all.firstIndex(where: { $0.emoji == emoji }) {
                    all[same].count += 1
                    all[same].mine = true
                } else {
                    all.append(ChatReaction(emoji: emoji, count: 1, mine: true))
                }
            }
            messages[i].reactions = all
        }
        _ = await change(m, had ? "unreact" : "react", emoji: emoji)
    }

    func unsend(_ m: ChatMessage) async {
        if editing?.id == m.id { stopEditing() }
        if replying?.id == m.id { stopReply() }
        _ = await change(m, "unsend")
    }

    private func change(_ m: ChatMessage, _ action: String, emoji: String? = nil, text: String? = nil) async -> Bool {
        sendError = nil
        var done = true
        do {
            try await store.changeChat(contactId, group: group, message: m.id, action: action, emoji: emoji, text: text)
        } catch is CancellationError {
            done = false
        } catch {
            done = false
            if (error as? APIError)?.code == "signed_out" { store.handle(error) }
            sendError = error.localizedDescription
        }
        await load()
        return done
    }

    // MARK: - Typing, both ways, if you’ve turned on those extras for the Mac. Not in groups.

    func wrote() async {
        guard group == nil, editing == nil, !sending, let t = target else { return }
        if let was = typed, was.target != t.id || body.isEmpty { await typing(was.target, false) }
        guard !body.isEmpty, extras[t.service] == true else { return }
        if let was = typed, Date().timeIntervalSince(was.shown) < 8 {
            typed = (target: was.target, shown: was.shown, last: Date())
        } else {
            await typing(t.id, true)
        }
    }

    /// Every few seconds: have they started or stopped, and have you?
    func typingTick() async {
        guard group == nil else { return }
        if let was = typed, Date().timeIntervalSince(was.last) > 6 { return await typing(was.target, false) }
        if extras.values.contains(true), Date().timeIntervalSince(typingAsked) >= 3 { await typing(nil, false) }
    }

    /// You’ve left the conversation.
    func stoppedTyping() async {
        typists = []
        if let was = typed { await typing(was.target, false) }
    }

    private func typing(_ target: String?, _ on: Bool) async {
        typingAsked = .now
        if let target {
            typed = nil
            if on { typed = (target: target, shown: Date(), last: Date()) }
        }
        // Only a nicety: the messages themselves say when the Mac is out of reach.
        guard let now = try? await store.chatTyping(contactId, target: target, on: on) else { return }
        let here = now.filter { only == nil || $0 == only?.service }
        if here != typists { typists = here }
    }
}

// MARK: - Every conversation, for the Messages list

/// A Signal, iMessage or text conversation with anyone in Ligatures.
struct InboxChat: Codable, Hashable {
    let id: String
    let service: String
    let group: Bool
    let name: String
    let count: Int
    /// Which contacts are in it.
    let contacts: [String]
    var unread: Int
    /// Nil if you can only read it.
    let target: String?
    let message: ChatMessage
    var timer: ChatTimer? = nil
    /// The threads it’s made of: Messages can keep one each for iMessage, SMS and RCS with someone.
    var chats: [String]? = nil

    var threads: [String] { chats ?? [id] }
    var asGroup: ChatGroup? {
        group ? ChatGroup(id: id, service: service, name: name, count: count, target: target, timer: timer, message: message) : nil
    }
}

struct InboxChatPage: Codable {
    let connected: Bool
    let chats: [InboxChat]
    let next: String?
    /// How far back this is complete.
    let from: Double?
}

struct InboxMailPage: Codable {
    let connected: Bool
    let messages: [MailSummary]
    let next: String?
    let from: Double?
    let errors: [String]?
}

struct InboxRow: Identifiable, Hashable {
    let id: String
    let at: Double
    let contacts: [String]
    var chat: InboxChat?
    var mail: MailSummary?
    /// The message in it that a search found.
    var find: String?

    var unread: Bool { (chat?.unread ?? 0) > 0 || mail?.unread == true }
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
    /// “signal”, “imessage” or “email”.
    var service: String { chat?.service ?? "email" }
}

/// Every recent conversation with anyone in Ligatures, the latest first: messages in one tab, email in the other.
@MainActor
@Observable
final class InboxModel {
    enum Kind: String, CaseIterable { case chats, mail }

    private struct Source {
        var rows: [String: InboxRow] = [:]
        var next: String?
        var from: Double = 0
        var at: Date?
        var busy = false
        var error: String?
        var errors: [String] = []
    }

    @ObservationIgnored private let store: Store
    private var sources: [Kind: Source] = [.chats: Source(), .mail: Source()]

    /// The tab you chose, kept on this iPhone. Until you choose, it’s the one that’s connected.
    private var picked: Kind?
    var tab: Kind {
        get { picked ?? (uses(.mail) && !uses(.chats) ? .mail : .chats) }
        set { picked = newValue; UserDefaults.standard.set(newValue.rawValue, forKey: "inboxTab") }
    }
    /// “signal” or “imessage”, or empty for both.
    var filter: String {
        didSet { UserDefaults.standard.set(filter, forKey: "inboxFilter") }
    }

    init(store: Store) {
        self.store = store
        picked = UserDefaults.standard.string(forKey: "inboxTab").flatMap(Kind.init)
        filter = UserDefaults.standard.string(forKey: "inboxFilter") ?? ""
    }

    func uses(_ k: Kind) -> Bool {
        k == .chats ? store.macMessages == "on" : store.accounts.contains { $0.canReadEmail == true }
    }

    /// Whether the tab on show is connected.
    var available: Bool { uses(tab) }
    /// Whether either is.
    var searchable: Bool { Kind.allCases.contains(where: uses) }
    var loading: Bool { let s = sources[tab]!; return available && (s.at == nil || s.busy && s.next != nil) }
    var hasOlder: Bool { let s = sources[tab]!; return available && s.next != nil && s.error == nil }
    var errors: [String] { let s = sources[tab]!; return available ? s.error.map { [$0] } ?? s.errors : [] }

    /// The tab on show, newest first.
    var rows: [InboxRow] { rows(tab) }

    func rows(_ k: Kind) -> [InboxRow] {
        guard uses(k) else { return [] }
        return shown(Array(sources[k]!.rows.values), k).sorted { $0.at == $1.at ? $0.id < $1.id : $0.at > $1.at }
    }

    /// What belongs in a tab: in the filter you chose, with someone it’s meant to show.
    func shown(_ all: [InboxRow], _ k: Kind) -> [InboxRow] {
        let people = store.inboxPeople ?? Set(store.contacts.map(\.id))
        return all.filter { r in
            (r.chat != nil) == (k == .chats) && (k == .mail || filter.isEmpty || r.service == filter) && r.contacts.contains(where: people.contains)
        }
    }

    /// Called every few seconds while the list shows.
    func poll() async {
        async let chats: Void = refresh(.chats, every: 20)
        async let mail: Void = refresh(.mail, every: 90)
        _ = await (chats, mail)
    }

    /// A quick look for the tab bar’s dot, when Messages isn’t showing. Only conversations
    /// count: reading an email here doesn’t mark it read in Gmail, so its dot would never go.
    func peek() async { await refresh(.chats, every: 50) }

    var hasUnread: Bool {
        let people = store.inboxPeople ?? Set(store.contacts.map(\.id))
        return uses(.chats) && sources[.chats]!.rows.values.contains { r in r.unread && r.contacts.contains(where: people.contains) }
    }

    func refresh() async {
        async let chats: Void = refresh(.chats, every: 0)
        async let mail: Void = refresh(.mail, every: 0)
        _ = await (chats, mail)
    }

    private func refresh(_ k: Kind, every seconds: TimeInterval) async {
        guard uses(k) else { return }
        let first = sources[k]!.at == nil
        if let at = sources[k]!.at, Date().timeIntervalSince(at) < seconds { return }
        await load(k)
        if first { await fill(k) }
    }

    /// A page can hold few of what you’re looking for, so look a little further if the list is short.
    func fill(_ k: Kind? = nil) async {
        let k = k ?? tab
        if sources[k]!.at != nil, rows(k).count < 10 { await older(k) }
    }

    /// Reads further back in one tab.
    func older(_ k: Kind? = nil) async {
        let k = k ?? tab
        let want = rows(k).count + 25
        for _ in 0..<6 where rows(k).count < want {
            guard !Task.isCancelled, uses(k), sources[k]!.next != nil, sources[k]!.error == nil, !sources[k]!.busy else { return }
            await load(k, older: true)
        }
    }

    private func load(_ k: Kind, older: Bool = false) async {
        guard !sources[k]!.busy else { return }
        let cursor = older ? sources[k]!.next : nil
        if older, cursor == nil { return }
        sources[k]!.busy = true
        defer { sources[k]!.busy = false }
        do {
            let found: [InboxRow]
            let next: String?
            let from: Double
            var errors: [String] = []
            if k == .chats {
                let page = try await store.chatInbox(before: cursor)
                found = page.chats.map { InboxRow(id: $0.id, at: $0.message.at, contacts: $0.contacts, chat: $0) }
                next = page.next
                from = page.from ?? 0
            } else {
                let page = try await store.mailInbox(page: cursor)
                found = page.messages.map { InboxRow(id: "\($0.accountId) \($0.threadId ?? $0.id)", at: $0.at, contacts: $0.contacts ?? [], mail: $0) }
                next = page.next
                from = page.from ?? 0
                errors = page.errors ?? []
            }
            var s = sources[k]!
            if !older { s.rows = s.rows.filter { $0.value.at < from } } // gone, or about to be put back
            // A conversation made of several threads may have been listed under one of them before.
            for row in found { for id in row.chat?.chats ?? [] where id != row.id { s.rows[id] = nil } }
            for row in found where (s.rows[row.id]?.at ?? -1) < row.at { s.rows[row.id] = row } // the latest in each email thread
            // A check for new ones leaves your place further back alone, unless there could be a gap.
            if older || s.at == nil || s.error != nil || Date().timeIntervalSince(s.at!) > 600 {
                if !older { s.rows = s.rows.filter { $0.value.at >= from } }
                s.next = next
                s.from = from
            }
            s.error = nil
            s.errors = errors
            s.at = .now
            sources[k] = s
        } catch is CancellationError {
            return
        } catch {
            if (error as? APIError)?.code == "signed_out" { store.handle(error) }
            sources[k]!.error = error.localizedDescription
            sources[k]!.at = .now
        }
    }

    /// Every message with these words, however far back, in both tabs. `shown` picks out one tab’s.
    func search(_ words: String) async -> (rows: [InboxRow], error: String?) {
        async let chats = chatHits(words)
        async let mail = mailHits(words)
        let (a, b) = await (chats, mail)
        return ((a.rows + b.rows).sorted { $0.at > $1.at }, a.error ?? b.error)
    }

    private func chatHits(_ words: String) async -> (rows: [InboxRow], error: String?) {
        guard uses(.chats) else { return ([], nil) }
        do {
            let found = try await store.searchChats(words)
            return (found.map { InboxRow(id: "hit \($0.message.id)", at: $0.message.at, contacts: $0.contacts, chat: $0, find: $0.message.id) }, nil)
        } catch is CancellationError {
            return ([], nil)
        } catch {
            return ([], error.localizedDescription)
        }
    }

    private func mailHits(_ words: String) async -> (rows: [InboxRow], error: String?) {
        guard uses(.mail) else { return ([], nil) }
        do {
            let found = try await store.searchMail(words)
            return (found.map { InboxRow(id: "hit \($0.accountId) \($0.id)", at: $0.at, contacts: $0.contacts ?? [], mail: $0) }, nil)
        } catch is CancellationError {
            return ([], nil)
        } catch {
            return ([], error.localizedDescription)
        }
    }

    /// Leaves it to come back to, on your phone and Mac too.
    func markUnread(_ row: InboxRow) async {
        guard let chat = sources[.chats]?.rows[row.id]?.chat, let contact = chat.contacts.first(where: { store.row($0) != nil }) else { return }
        sources[.chats]!.rows[row.id]!.chat!.unread = 1
        do { try await store.readChat(contact, chat: chat.id, unread: true) } catch { store.handle(error) }
    }

    /// Reads a conversation, on your phone and Mac too. Email stays as it is in Gmail.
    func markRead(_ row: InboxRow) async {
        guard let chat = sources[.chats]?.rows[row.id]?.chat, chat.unread > 0, let contact = chat.contacts.first(where: { store.row($0) != nil }) else { return }
        sources[.chats]!.rows[row.id]!.chat!.unread = 0
        // If it fails, the next look at the list shows it unread again.
        try? await store.readChat(contact, chat: chat.id)
    }
}
