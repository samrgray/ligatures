import SwiftUI

// Recent Signal, iMessage and text messages with a contact, and sending from here. They come
// live from your Mac each time (see public/mac/helper.mjs). Nothing is saved on the server or
// the iPhone.

struct ChatMessage: Codable, Identifiable, Hashable {
    let id: String
    /// "signal" or "imessage" (which covers SMS and RCS too).
    let service: String
    /// "in" from them, "out" from you.
    let direction: String
    let text: String
    /// What came with it: "photo", "voice message"…
    let attachments: [String]
    /// Milliseconds since 1970.
    let at: Double
    /// For yours: sent, sending or failed.
    let status: String?
    /// Who wrote it, in a group.
    var sender: String? = nil

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
    var mine: Bool { direction == "out" }
    var attached: String { attachments.map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: ", ") }
}

/// Somewhere a message can go: a conversation you have, or a number to start one with.
struct ChatTarget: Codable, Identifiable, Hashable {
    let id: String
    let service: String
    let address: String
    let existing: Bool
}

/// A group chat they’re in with you, and your latest message there (or theirs, if you’ve said nothing lately).
struct ChatGroup: Codable, Identifiable, Hashable {
    let id: String
    let service: String
    let name: String
    let count: Int
    let message: ChatMessage

    var title: String { name.isEmpty ? "Group" : name }
}

struct ChatGroupPage: Codable {
    let messages: [ChatMessage]
}

struct ChatPage: Codable {
    let connected: Bool
    let messages: [ChatMessage]
    let targets: [ChatTarget]
    let next: String?
    /// How far back `messages` is complete: anything before this may have gaps.
    let from: Double?
    var groups: [ChatGroup]? = nil
}

func chatServiceName(_ service: String) -> String { service == "signal" ? "Signal" : "iMessage or text" }

/// One contact’s messages, shared by the card and the conversation opened from it.
@MainActor
@Observable
final class ChatModel {
    let contactId: String
    private let store: Store

    private(set) var messages: [ChatMessage] = []
    private(set) var targets: [ChatTarget] = []
    private(set) var groups: [ChatGroup] = []
    private(set) var next: String?
    private(set) var loaded = false
    private(set) var loading = false
    private(set) var loadingOlder = false
    private(set) var sending = false
    private(set) var error: String?
    var sendError: String?
    var text = ""
    var picked: String?
    private var from: Double = 0
    private var hasOlder = false
    private var loadedAt = Date.distantPast
    private var request: (key: String, id: String)?

    init(contactId: String, store: Store) {
        self.contactId = contactId
        self.store = store
    }

    /// Oldest first, leaving out anything older than a gap.
    var shown: [ChatMessage] { messages.filter { $0.at >= from }.sorted { $0.at < $1.at } }
    var target: ChatTarget? { targets.first { $0.id == picked } ?? targets.first }
    var canSend: Bool { !sending && target != nil && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let page = try await store.chats(contactId, page: nil)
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
            // Keep sending the way the last message came, unless you’ve picked another.
            if !targets.contains(where: { $0.id == picked }) { picked = targets.first?.id }
            loadedAt = .now
            loaded = true
            error = nil
        } catch is CancellationError {
            return
        } catch {
            show(error)
        }
    }

    func older() async {
        guard let cursor = next, !loadingOlder else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        do {
            let page = try await store.chats(contactId, page: cursor)
            let have = Set(messages.map(\.id))
            messages += page.messages.filter { !have.contains($0.id) }
            next = page.next
            from = page.from ?? 0
            hasOlder = true
        } catch is CancellationError {
            return
        } catch {
            show(error)
        }
    }

    func send() async {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSend, let target else { return }
        // If the connection drops, trying again reuses the same request, so it can’t send twice.
        let key = target.id + "\n" + body
        let id = request.flatMap { $0.key == key ? $0.id : nil } ?? UUID().uuidString
        request = (key, id)
        sending = true
        sendError = nil
        do {
            try await store.sendChat(contactId, target: target, text: body, requestId: id)
            text = ""
            request = nil
        } catch is CancellationError {
            sendError = "Ligatures lost track of this message. Check the conversation before sending it again."
        } catch {
            // The server answered, so another try is a new message.
            if let e = error as? APIError, e.status != 0 { request = nil }
            if (error as? APIError)?.code == "signed_out" { store.handle(error) }
            sendError = error.localizedDescription
        }
        sending = false
        await load()
    }

    private func show(_ error: Error) {
        if (error as? APIError)?.code == "signed_out" { return store.handle(error) }
        self.error = error.localizedDescription
    }
}

/// The latest few messages on a contact’s card. Tap for the whole conversation.
struct ChatSection: View {
    let id: String
    let name: String

    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var model: ChatModel?
    @State private var open = false
    @State private var group: ChatGroup?

    var body: some View {
        CardSection(title: "Messages", note: "Signal, iMessage and texts, live from your Mac. Ligatures doesn’t keep a copy.") {
            if let model {
                let recent = Array(model.shown.suffix(3))
                if !recent.isEmpty {
                    Button { open = true } label: {
                        ChatBubbles(messages: recent, links: false)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-recent")
                    .cardRow(first: true)
                } else if model.loaded {
                    Text(model.targets.isEmpty ? "No way to message them from your Mac. They need a phone number, and Signal or Messages connected in Beeper." : "No recent messages with them.")
                        .font(.app(.subheadline)).foregroundStyle(.secondary).cardRow(first: true)
                } else if model.error == nil {
                    ProgressView().cardRow(first: true)
                }
                if let error = model.error {
                    Text(error).font(.app(.subheadline)).foregroundStyle(.red).cardRow()
                    Button("Try Again") { Task { await model.load() } }
                        .buttonStyle(.plain).foregroundStyle(Color.accentColor).cardRow()
                }
                if !model.targets.isEmpty {
                    Button { open = true } label: {
                        Label("Message", systemImage: "bubble").font(.app(.body, .medium))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color.accentColor)
                    .accessibilityIdentifier("chat-open")
                    .cardRow()
                }
                if !model.groups.isEmpty {
                    Text("In groups with them")
                        .font(.app(.subheadline, .semibold))
                        .cardRow()
                    ForEach(model.groups) { g in
                        Button { group = g } label: { groupRow(g) }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("chat-group")
                            .cardRow()
                    }
                }
            }
        }
        .task(id: "\(id) \(phase == .active)") {
            let m = model?.contactId == id ? model! : ChatModel(contactId: id, store: store)
            model = m
            // New messages turn up while you’re looking.
            while phase == .active, !Task.isCancelled {
                if !m.sending { await m.load() }
                try? await Task.sleep(for: .seconds(m.error == nil ? 15 : 60))
            }
        }
        .sheet(isPresented: $open) {
            if let model { ChatView(model: model, name: name) }
        }
        .sheet(item: $group) { ChatGroupView(contactId: id, group: $0) }
    }

    private func groupRow(_ g: ChatGroup) -> some View {
        let m = g.message
        let who = m.mine ? "You" : (m.sender ?? "").isEmpty ? "Someone" : m.sender!
        return VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(g.title).font(.app(.body, .medium)).lineLimit(1)
                Spacer(minLength: 8)
                Text(Reminder.whenText(m.date)).font(.app(.caption)).foregroundStyle(.secondary)
            }
            Text("\(chatServiceName(g.service)) · \(g.count) people").font(.app(.footnote)).foregroundStyle(.secondary)
            Text("\(who): \([m.text, m.attached].filter { !$0.isEmpty }.joined(separator: " · "))")
                .font(.app(.subheadline)).foregroundStyle(.secondary).lineLimit(2)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// The conversation, with a box to write in.
struct ChatView: View {
    @Bindable var model: ChatModel
    let name: String

    @Environment(\.dismiss) private var dismiss
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if model.next != nil {
                        Button { Task { await model.older() } } label: {
                            if model.loadingOlder { ProgressView() } else { Text("Show Earlier").font(.app(.subheadline, .medium)) }
                        }
                        .disabled(model.loadingOlder)
                    }
                    if model.shown.isEmpty, model.loaded {
                        Text("No recent messages with them.").font(.app(.subheadline)).foregroundStyle(.secondary)
                    }
                    ChatBubbles(messages: model.shown, links: true)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) { bar }
            .background(PaperBackground())
            .navigationTitle(name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() }.disabled(model.sending) }
            }
        }
        .interactiveDismissDisabled(model.sending)
    }

    private var bar: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let e = model.sendError ?? model.error {
                Text(e).font(.app(.footnote)).foregroundStyle(.red)
            }
            if let target = model.target {
                if model.targets.count > 1 {
                    Picker("Send with", selection: Binding(get: { target.id }, set: { model.picked = $0 })) {
                        ForEach(model.targets) { Text(label($0)).tag($0.id) }
                    }
                    .pickerStyle(.menu)
                    .labelsHidden()
                    .font(.app(.footnote))
                    .disabled(model.sending)
                    .accessibilityIdentifier("chat-target")
                } else {
                    Text(label(target)).font(.app(.footnote)).foregroundStyle(.secondary)
                }
                HStack(alignment: .bottom, spacing: 10) {
                    TextField("Message", text: $model.text, axis: .vertical)
                        .lineLimit(1...8)
                        .font(.app(.body))
                        .focused($typing)
                        .disabled(model.sending)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(RoundedRectangle(cornerRadius: 20).fill(Theme.card))
                        .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(Theme.line, lineWidth: 0.5))
                        .accessibilityIdentifier("chat-text")
                    Button { Task { await model.send() } } label: {
                        if model.sending { ProgressView() } else { Text("Send") }
                    }
                    .buttonStyle(TactileButtonStyle(kind: .primary))
                    .disabled(!model.canSend)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func label(_ t: ChatTarget) -> String {
        let same = model.targets.filter { $0.service == t.service }.count
        return same > 1 ? "\(chatServiceName(t.service)), \(t.address)" : chatServiceName(t.service)
    }
}

/// The latest in a group chat they’re in. Only for reading: messages go to one person at a time.
struct ChatGroupView: View {
    let contactId: String
    let group: ChatGroup

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var messages: [ChatMessage]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if let messages {
                        ChatBubbles(messages: messages, links: true)
                    } else if let error {
                        Text(error).font(.app(.subheadline)).foregroundStyle(.red)
                    } else {
                        ProgressView().padding(.vertical, 20)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .background(PaperBackground())
            .navigationTitle(group.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
        .task {
            do {
                messages = try await store.chatGroup(contactId, group: group.id).sorted { $0.at < $1.at }
            } catch is CancellationError {
                return
            } catch {
                if (error as? APIError)?.code == "signed_out" { store.handle(error) }
                self.error = error.localizedDescription
            }
        }
    }
}

/// Messages as bubbles, oldest first, with the day and service above each run.
struct ChatBubbles: View {
    let messages: [ChatMessage]
    /// Whether web addresses can be tapped (not on the card, where a tap opens the conversation).
    let links: Bool

    var body: some View {
        VStack(spacing: 3) {
            ForEach(Array(messages.enumerated()), id: \.element.id) { i, m in
                let before = i > 0 ? messages[i - 1] : nil
                let after = i + 1 < messages.count ? messages[i + 1] : nil
                if startsRun(m, after: before) {
                    Text("\(day(m.date)) · \(chatServiceName(m.service))")
                        .font(.app(.caption)).foregroundStyle(.secondary)
                        .padding(.top, i == 0 ? 0 : 8).padding(.bottom, 4)
                }
                if let sender = m.sender, !sender.isEmpty, startsRun(m, after: before) || before?.sender != sender || before?.direction != m.direction {
                    Text(sender)
                        .font(.app(.caption)).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 4).padding(.top, 4)
                }
                bubble(m)
                if endsRun(m, before: after) {
                    Text(m.status == "failed" ? "Not sent" : m.status == "sending" ? "Sending…" : m.date.formatted(date: .omitted, time: .shortened))
                        .font(.app(.caption))
                        .foregroundStyle(m.status == "failed" ? Color.red : Color.secondary)
                        .frame(maxWidth: .infinity, alignment: m.mine ? .trailing : .leading)
                        .padding(.horizontal, 4).padding(.bottom, 5)
                }
            }
        }
    }

    private func startsRun(_ m: ChatMessage, after before: ChatMessage?) -> Bool {
        guard let before else { return true }
        return before.service != m.service || !Calendar.current.isDate(before.date, inSameDayAs: m.date)
    }

    private func endsRun(_ m: ChatMessage, before after: ChatMessage?) -> Bool {
        guard let after, m.status != "failed", m.status != "sending" else { return true }
        return after.direction != m.direction || after.service != m.service || after.sender != m.sender || after.at - m.at > 600_000
    }

    private func bubble(_ m: ChatMessage) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if !m.text.isEmpty {
                Text(links ? EmailMessageView.linked(m.text) : AttributedString(m.text))
                    .font(.app(.body))
                    .lineLimit(links ? nil : 4)
            }
            if !m.attached.isEmpty {
                Text(m.attached).font(.app(.body)).italic().foregroundStyle(.secondary)
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 16).fill(m.mine ? Theme.chatMine : Theme.chatTheirs))
        .padding(m.mine ? .leading : .trailing, 48)
        .frame(maxWidth: .infinity, alignment: m.mine ? .trailing : .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(m.mine ? "You" : (m.sender ?? "").isEmpty ? "Them" : m.sender!): \([m.text, m.attached].filter { !$0.isEmpty }.joined(separator: ", "))")
    }

    private func day(_ d: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(d) { return "Today" }
        if cal.isDateInYesterday(d) { return "Yesterday" }
        let sameYear = cal.component(.year, from: d) == cal.component(.year, from: .now)
        return sameYear ? d.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()) : d.formatted(.dateTime.month(.abbreviated).day().year())
    }
}
