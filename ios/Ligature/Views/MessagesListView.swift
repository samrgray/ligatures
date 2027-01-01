import SwiftUI

/// Every recent conversation with anyone in Ligatures, the latest first, with a tab for messages and one for email.
/// Signal, iMessage and texts come live from your Mac, and email from Gmail.
struct MessagesListView: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var chat: InboxRow?
    @State private var mail: InboxRow?
    @State private var search = ""
    @State private var hits: [InboxRow] = []
    @State private var hitError: String?
    @State private var searching = false
    @State private var writing = false
    /// Someone picked in New Message, to write to.
    @State private var someone: ContactRow?
    /// Whose card is open over this.
    @State private var card: String?

    var body: some View {
        let inbox = store.inbox
        let rows = matching(inbox.rows)
        let above = Set(rows.map { $0.chat?.message.id ?? $0.mail?.id ?? "" })
        let found = inbox.shown(hits, inbox.tab)
        let more = found.filter { !above.contains($0.chat?.message.id ?? $0.mail?.id ?? "") }
        NavigationStack {
            List {
                kinds
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                ForEach(inbox.errors, id: \.self) { e in
                    Text(e).font(.app(.subheadline)).foregroundStyle(.red)
                }
                ForEach(rows) { r in
                    Button { show(r) } label: { row(r) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("inbox-row")
                        .listRowBackground(Color.clear)
                        .swipeActions(edge: .leading) {
                            if r.chat != nil {
                                Button { Task { if r.unread { await inbox.markRead(r) } else { await inbox.markUnread(r) } } } label: {
                                    r.unread ? Label("Mark Read", systemImage: "envelope.open") : Label("Mark Unread", systemImage: "envelope.badge")
                                }
                                .tint(Color.accentColor)
                            }
                        }
                        .swipeActions(edge: .trailing) {
                            if let id = people(r).first?.id {
                                Button { openCard(id) } label: { Label("Card", systemImage: "person.crop.circle") }
                            }
                        }
                }
                if !more.isEmpty {
                    Section(rows.isEmpty ? "In Messages" : "Also in Messages") {
                        ForEach(more) { r in
                            Button { show(r) } label: { row(r) }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("inbox-hit")
                                .listRowBackground(Color.clear)
                        }
                    }
                }
                if searching, !rows.isEmpty || !more.isEmpty {
                    HStack(spacing: 8) { ProgressView(); Text("Searching all messages…") }
                        .font(.app(.subheadline)).foregroundStyle(.secondary).listRowBackground(Color.clear)
                }
                if let hitError {
                    Text(hitError).font(.app(.subheadline)).foregroundStyle(.red).listRowBackground(Color.clear)
                }
                if inbox.hasOlder, !rows.isEmpty || !inbox.loading, !(searching && rows.isEmpty) {
                    Button { Task { await inbox.older() } } label: {
                        if inbox.loading { ProgressView() } else { Text("Show Older").font(.app(.body, .medium)) }
                    }
                    .disabled(inbox.loading)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(PaperBackground())
            .overlay {
                if rows.isEmpty, more.isEmpty, hitError == nil, inbox.errors.isEmpty {
                    if !inbox.available {
                        ContentUnavailableView(inbox.tab == .mail ? "No Email" : "No Messages", systemImage: inbox.tab == .mail ? "envelope" : "bubble.left.and.bubble.right",
                                               description: Text(inbox.tab == .mail ? "Connect Gmail from any contact with an email address." : "Connect a Mac in Ligatures on the web for Signal, iMessage and texts."))
                    } else if inbox.loading || searching {
                        ProgressView()
                    } else if !search.isEmpty {
                        ContentUnavailableView {
                            Label("No Matches", systemImage: "magnifyingglass")
                        } actions: {
                            if elsewhere { Button(inbox.tab == .mail ? "Look in Messages" : "Look in Emails") { inbox.tab = other } }
                        }
                    } else {
                        ContentUnavailableView(nothing, systemImage: inbox.tab == .mail ? "envelope" : "bubble.left.and.bubble.right", description: Text("Nothing recent with \(store.viewingName.map { "anyone in \($0)" } ?? "your contacts")."))
                    }
                }
            }
            .refreshable { await inbox.refresh() }
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search messages")
            .task(id: search) { await look() }
            .task(id: Showing(tab: inbox.tab, filter: inbox.filter, people: store.inboxPeople)) { await inbox.fill() }
            .navigationTitle("Messages")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) { ListSwitcher(title: "Messages") }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { writing = true } label: { Image(systemName: "square.and.pencil") }
                        .accessibilityLabel("New Message")
                        .accessibilityIdentifier("new-message")
                }
            }
            .tabBar(shown: card == nil)
            .sheet(isPresented: $writing) {
                NewMessageView { id in
                    // Without a Mac, their card has the other ways to reach them.
                    if store.macMessages == "on" { someone = store.row(id) } else { openCard(id) }
                }
            }
            .navigationDestination(item: $someone) { c in
                ChatScreen(model: store.chatModel(c.id), name: name(c))
            }
            .navigationDestination(item: $chat) { r in
                if let c = r.chat, let person = people(r).first {
                    ChatScreen(model: model(c, person.id), name: title(r), find: r.find)
                        .toolbar {
                            ToolbarItem(placement: .primaryAction) {
                                if c.group, people(r).count > 1 {
                                    Menu {
                                        ForEach(people(r)) { p in Button(name(p)) { openCard(p.id) } }
                                    } label: { Image(systemName: "person.2.crop.square.stack") }
                                        .accessibilityLabel("Open a card")
                                } else {
                                    Button { openCard(person.id) } label: { Image(systemName: "person.crop.circle") }
                                        .accessibilityLabel("Open \(name(person))’s card")
                                }
                            }
                        }
                }
            }
            .sheet(item: $mail) { r in
                if let m = r.mail, let person = people(r).first {
                    EmailMessageView(contactId: person.id, summary: m) { await inbox.refresh() }
                }
            }
        }
        .personCard($card)
        .task(id: phase == .active) {
            while phase == .active, !Task.isCancelled {
                await inbox.poll()
                // What comes in while you’re reading a conversation is read.
                if let open = chat { await inbox.markRead(open) }
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    /// Looks through the messages themselves, once you’ve stopped typing.
    private func look() async {
        hits = []
        hitError = nil
        let words = search.trimmingCharacters(in: .whitespacesAndNewlines)
        searching = words.count > 1 && store.inbox.searchable
        guard searching else { return }
        try? await Task.sleep(for: .milliseconds(500))
        guard !Task.isCancelled else { return }
        let found = await store.inbox.search(words)
        guard !Task.isCancelled else { return }
        hits = found.rows
        hitError = found.error
        searching = false
    }

    private func show(_ r: InboxRow) {
        if let c = r.chat {
            if !c.group, let person = people(r).first, let target = c.target { store.chatModel(person.id).pick(target) }
            chat = r
            Task { await store.inbox.markRead(r) }
        } else {
            mail = r
        }
    }

    private func model(_ c: InboxChat, _ contact: String) -> ChatModel { store.chatModel(contact, group: c.asGroup) }

    private func openCard(_ id: String) { card = id }

    // MARK: - Tabs and filters

    /// A change to any of these can leave the list short.
    private struct Showing: Equatable {
        let tab: InboxModel.Kind
        let filter: String
        let people: Set<String>?
    }

    private var other: InboxModel.Kind { store.inbox.tab == .mail ? .chats : .mail }
    private var elsewhere: Bool { !matching(store.inbox.rows(other)).isEmpty || !store.inbox.shown(hits, other).isEmpty }
    private var nothing: String {
        if store.inbox.tab == .mail { return "No Email" }
        return ["signal": "No Signal Conversations", "imessage": "No Texts"][store.inbox.filter] ?? "No Messages"
    }

    private var kinds: some View {
        @Bindable var inbox = store.inbox
        return VStack(alignment: .leading, spacing: 10) {
            Picker("Show", selection: $inbox.tab) {
                Text("Messages").tag(InboxModel.Kind.chats)
                Text("Emails").tag(InboxModel.Kind.mail)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("inbox-tabs")
            if inbox.tab == .chats, inbox.available {
                HStack(spacing: 8) {
                    filter("", "All")
                    filter("signal", "Signal")
                    filter("imessage", "Texts")
                }
            }
        }
    }

    private func filter(_ id: String, _ name: String) -> some View {
        let on = store.inbox.filter == id
        return Button { store.inbox.filter = id } label: {
            HStack(spacing: 6) {
                if !id.isEmpty { ServiceIcon(service: id, size: 15) }
                Text(name).font(.app(.subheadline, on ? .semibold : .regular)).foregroundStyle(on ? Color.primary : Color.secondary)
            }
            .padding(.horizontal, 13).padding(.vertical, 7)
            .overlay { Capsule().strokeBorder(on ? Theme.ink : Theme.line, lineWidth: 1) }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("inbox-filter-\(id.isEmpty ? "all" : id)")
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    // MARK: - Rows

    private func people(_ r: InboxRow) -> [ContactRow] { r.contacts.compactMap { store.row($0) } }
    private func name(_ c: ContactRow) -> String { c.displayName.isEmpty ? "No Name" : c.displayName }

    private func names(_ r: InboxRow) -> String {
        let all = people(r).map(name)
        return all.count > 3 ? "\(all.prefix(2).joined(separator: ", ")) and \(all.count - 2) more" : all.joined(separator: ", ")
    }

    private func title(_ r: InboxRow) -> String {
        guard let c = r.chat, c.group else { return names(r) }
        return c.name.isEmpty ? "Group" : c.name
    }

    private func said(_ r: InboxRow) -> String {
        guard let m = r.chat?.message else { return (r.mail?.direction == "out" ? "You: " : "") + (r.mail?.snippet ?? "") }
        let by = m.mine ? "You: " : r.chat?.group == true && !(m.sender ?? "").isEmpty ? "\(m.sender!): " : ""
        return by + m.summary
    }

    private func matching(_ rows: [InboxRow]) -> [InboxRow] {
        let words = search.lowercased().split(separator: " ")
        guard !words.isEmpty else { return rows }
        return rows.filter { r in
            let text = ([title(r), r.mail?.subject ?? "", said(r)] + people(r).map(\.search)).joined(separator: " ").lowercased()
            return words.allSatisfy { text.contains($0) }
        }
    }

    private func row(_ r: InboxRow) -> some View {
        let person = people(r).first
        let several = r.chat?.group == true || people(r).count > 1
        return HStack(alignment: .top, spacing: 12) {
            Group {
                if several {
                    Image(systemName: "person.2")
                        .font(.system(size: 18))
                        .foregroundStyle(.secondary)
                        .frame(width: 44, height: 44)
                        .background(Theme.line, in: Circle())
                        .accessibilityHidden(true)
                } else {
                    Avatar(url: person?.photoUrl ?? "", initials: person?.initials ?? "?", size: 44)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if let c = r.chat {
                    ServiceIcon(service: c.service, size: 17)
                        .padding(2)
                        .background(Theme.paper, in: Circle())
                        .offset(x: 6, y: 5)
                        .accessibilityLabel(chatServiceName(c.service))
                }
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(title(r)).font(.app(.body, r.unread ? .bold : .medium)).lineLimit(1)
                    Spacer(minLength: 8)
                    if r.unread { Circle().fill(Color.accentColor).frame(width: 9, height: 9).accessibilityLabel("Unread") }
                    Text(Reminder.whenText(r.date)).font(.app(.caption)).foregroundStyle(.secondary)
                }
                if let m = r.mail { Text(m.title).font(.app(.subheadline)).lineLimit(1) }
                Text(said(r)).font(.app(.subheadline)).foregroundStyle(.secondary).lineLimit(2)
                if r.chat?.group == true { Text("Group with \(names(r))").font(.app(.caption)).foregroundStyle(.secondary).lineLimit(1) }
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// Signal’s mark, or a green bubble for iMessage and texts.
private struct ServiceIcon: View {
    let service: String
    let size: CGFloat

    var body: some View {
        Group {
            if service == "signal" {
                // From Simple Icons (CC0).
                Image("Signal").resizable().renderingMode(.template).foregroundStyle(Color(red: 0.227, green: 0.463, blue: 0.941))
            } else {
                Image(systemName: "bubble.left.fill").resizable().foregroundStyle(Color(red: 0.184, green: 0.659, blue: 0.31))
            }
        }
        .scaledToFit()
        .frame(width: size, height: size)
    }
}

/// Someone to write to, or several people to start a group with.
private struct NewMessageView: View {
    /// One person picked: write to them.
    let one: (String) -> Void

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var people: [String] = []
    @State private var phones: [String: String] = [:]
    @State private var service = "imessage"
    @State private var title = ""
    @State private var text = ""
    @State private var sending = false
    @State private var error: String?
    @State private var request: (key: String, id: String)?

    private var group: Bool { people.count > 1 }
    private var ready: Bool { group ? store.macMessages == "on" && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : people.count == 1 }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    NavigationLink {
                        PeoplePicker(selection: $people)
                    } label: {
                        LabeledContent("To") {
                            Text(people.isEmpty ? "Choose People" : people.compactMap { store.row($0)?.displayName }.joined(separator: ", ")).multilineTextAlignment(.trailing)
                        }
                    }
                    .accessibilityIdentifier("new-message-to")
                } footer: {
                    if !group { Text("Choose one person to write to them, or several to start a group.") }
                }
                if group {
                    if store.macMessages == "on" {
                        Section {
                            Picker("Send with", selection: $service) {
                                Text("iMessage or Text").tag("imessage")
                                Text("Signal").tag("signal")
                            }
                            .pickerStyle(.segmented)
                            if service == "signal" { TextField("Group Name (Optional)", text: $title) }
                            ForEach(people.filter { numbers($0).count > 1 }, id: \.self) { id in
                                Picker(store.row(id)?.displayName ?? "", selection: Binding(get: { phones[id] ?? usual(id) }, set: { phones[id] = $0 })) {
                                    ForEach(numbers(id)) { p in Text([p.label, p.value].filter { !$0.isEmpty }.joined(separator: " ")).tag(p.value) }
                                }
                            }
                        }
                        Section {
                            TextField("Message", text: $text, axis: .vertical).lineLimit(4...12).accessibilityIdentifier("new-message-text")
                        }
                    } else {
                        Text("Groups go through your Mac. Connect one in Ligatures on the web.").foregroundStyle(.secondary)
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .font(.app(.body))
            .disabled(sending)
            .scrollContentBackground(.hidden)
            .background(PaperBackground())
            .navigationTitle("New Message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(sending) }
                ToolbarItem(placement: .confirmationAction) {
                    if sending { ProgressView() } else { Button(group ? "Send" : "Continue") { Task { await go() } }.disabled(!ready) }
                }
            }
        }
        .interactiveDismissDisabled(sending || !text.isEmpty)
        .task(id: people) {
            guard group else { return }
            for id in people where store.details[id] == nil { await store.loadDetail(id) }
        }
    }

    private func numbers(_ id: String) -> [Labeled] { store.details[id]?.card.phones ?? [] }
    private func usual(_ id: String) -> String {
        let all = numbers(id)
        return (all.first { $0.label.range(of: "mobile|cell|iphone", options: [.regularExpression, .caseInsensitive]) != nil } ?? all.first)?.value ?? ""
    }

    private func go() async {
        guard ready else { return }
        guard group else {
            dismiss()
            let id = people[0]
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { one(id) }
            return
        }
        // If the connection drops, trying again reuses the same request, so it can’t start two.
        let picked = Dictionary(uniqueKeysWithValues: people.compactMap { id in phones[id].map { (id, $0) } })
        let key = ([service, title, text] + people + people.map { picked[$0] ?? "" }).joined(separator: "\n")
        let id = request.flatMap { $0.key == key ? $0.id : nil } ?? UUID().uuidString
        request = (key, id)
        sending = true
        error = nil
        do {
            try await store.startGroup(people, phones: picked, service: service, title: service == "signal" ? title : "", text: text, requestId: id)
            dismiss()
        } catch {
            let code = (error as? APIError)?.code
            // The group is there, or may be. Trying again would start another.
            if code == "started" || code == "unsure" {
                store.alert("Check the Group", error.localizedDescription)
                dismiss()
            }
            if let e = error as? APIError, e.status != 0 { request = nil }
            self.error = error.localizedDescription
        }
        sending = false
        await store.inbox.refresh()
    }
}
