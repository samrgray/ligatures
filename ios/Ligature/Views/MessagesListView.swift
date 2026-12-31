import SwiftUI

/// Every recent conversation with anyone in Ligatures, whichever way it came, the latest first.
/// Signal, iMessage and texts come live from your Mac, and email from Gmail.
struct MessagesListView: View {
    /// Opens someone’s card (the sheet closes first).
    var open: (String) -> Void

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var chat: InboxRow?
    @State private var mail: InboxRow?
    @State private var search = ""

    var body: some View {
        let inbox = store.inbox
        let rows = matching(inbox.rows)
        NavigationStack {
            List {
                ForEach(inbox.errors, id: \.self) { e in
                    Text(e).font(.app(.subheadline)).foregroundStyle(.red)
                }
                ForEach(rows) { r in
                    Button { show(r) } label: { row(r) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("inbox-row")
                        .listRowBackground(Color.clear)
                        .swipeActions(edge: .leading) {
                            if r.unread, r.chat != nil {
                                Button { Task { await inbox.markRead(r) } } label: { Label("Mark Read", systemImage: "envelope.open") }
                                    .tint(Color.accentColor)
                            }
                        }
                        .swipeActions(edge: .trailing) {
                            if let id = people(r).first?.id {
                                Button { openCard(id) } label: { Label("Card", systemImage: "person.crop.circle") }
                            }
                        }
                }
                if inbox.hasOlder, !rows.isEmpty || !inbox.loading {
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
                if rows.isEmpty, inbox.errors.isEmpty {
                    if !inbox.available {
                        ContentUnavailableView("No Messages", systemImage: "bubble.left.and.bubble.right",
                                               description: Text("Connect a Mac in Ligatures on the web for Signal, iMessage and texts. Connect Gmail from any contact with an email address."))
                    } else if inbox.loading {
                        ProgressView()
                    } else if !search.isEmpty {
                        ContentUnavailableView("No Matches", systemImage: "magnifyingglass")
                    } else {
                        ContentUnavailableView("No Messages", systemImage: "bubble.left.and.bubble.right", description: Text("No recent conversations with your contacts."))
                    }
                }
            }
            .refreshable { await inbox.refresh() }
            .searchable(text: $search, prompt: "Search recent conversations")
            .navigationTitle("Messages")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .navigationDestination(item: $chat) { r in
                if let c = r.chat, let person = people(r).first {
                    ChatScreen(model: model(c, person.id), name: title(r))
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
        .task(id: phase == .active) {
            while phase == .active, !Task.isCancelled {
                await inbox.poll()
                // What comes in while you’re reading a conversation is read.
                if let open = chat { await inbox.markRead(open) }
                try? await Task.sleep(for: .seconds(3))
            }
        }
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

    private func openCard(_ id: String) {
        dismiss()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { open(id) }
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

    private func about(_ r: InboxRow) -> String {
        guard let c = r.chat else { return "Email" }
        return c.group ? "\(chatServiceName(c.service)) group with \(names(r))" : chatServiceName(c.service)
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
        return HStack(alignment: .top, spacing: 12) {
            Avatar(url: person?.photoUrl ?? "", initials: person?.initials ?? "?", size: 44)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(title(r)).font(.app(.body, r.unread ? .bold : .medium)).lineLimit(1)
                    Spacer(minLength: 8)
                    if r.unread { Circle().fill(Color.accentColor).frame(width: 9, height: 9).accessibilityLabel("Unread") }
                    Text(Reminder.whenText(r.date)).font(.app(.caption)).foregroundStyle(.secondary)
                }
                if let m = r.mail { Text(m.title).font(.app(.subheadline)).lineLimit(1) }
                Text(said(r)).font(.app(.subheadline)).foregroundStyle(.secondary).lineLimit(2)
                Text(about(r)).font(.app(.caption)).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
