import SwiftUI

/// One change to one person, as the AI read it (and as you’ve fixed it since).
struct LoggedChange: Codable, Identifiable, Hashable {
    var id = UUID()
    /// seen, note, field, company, title, phone, email, list or reminder
    let kind: String
    var value: String
    /// YYYY-MM-DD
    var date: String?
    /// HH:MM
    var time: String?
    var fieldId: String?
    var add: Bool?
    var listId: String?
    var listName: String?
    var on = true

    enum CodingKeys: String, CodingKey { case kind, value, date, time, fieldId, add, listId, listName }
}

struct LoggedPerson: Codable, Identifiable, Hashable {
    var id = UUID()
    /// Their name as you said it.
    let heard: String
    var contactId: String?
    var others: [String]
    var isNew: Bool
    var givenName: String
    var familyName: String
    var changes: [LoggedChange]
    var error: String?
    var finished = false

    enum CodingKeys: String, CodingKey { case heard, contactId, others, isNew, givenName, familyName, changes }

    var name: String { [givenName, familyName].map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ") }
    /// Knows who it’s for, and has something to do.
    var ready: Bool { (contactId != nil && changes.contains(where: \.on)) || (contactId == nil && isNew) }
}

struct LogReading: Decodable {
    let people: [LoggedPerson]
    let unclear: [String]
}

struct LogResult: Decodable {
    let contact: ContactDetail
    /// Positions of the changes that were made.
    let done: [Int]
    let error: String?
}

/// The AI services the server has, and which is in use.
struct AiSettings: Decodable, Hashable {
    struct Model: Decodable, Hashable, Identifiable { let id: String; let name: String }
    struct Service: Decodable, Hashable, Identifiable {
        let id: String
        let name: String
        /// Has a key.
        let ready: Bool
        var model: String
        let models: [Model]
    }
    var provider: String?
    var services: [Service]
    /// Models picked so far, by service.
    var chosen: [String: String]
}

/// Days and times as the server has them.
enum LogDay {
    private static let day = make("yyyy-MM-dd")
    private static let both = make("yyyy-MM-dd HH:mm")

    private static func make(_ format: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = format
        return f
    }

    static func string(_ d: Date) -> String { day.string(from: d) }
    static func time(_ d: Date) -> String { String(both.string(from: d).suffix(5)) }
    static func date(_ s: String?, _ time: String? = nil) -> Date? { s.flatMap { time == nil ? day.date(from: $0) : both.date(from: "\($0) \(time!)") } }
}

/// Log Updates: say or type what happened, check what Ligatures made of it, person by person,
/// then make the changes. The same steps as on the web.
struct LogUpdatesView: View {
    /// Where someone new goes: the account of the list you’re viewing.
    var accountId: String?

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var dictation = Dictation()
    @FocusState private var typing: Bool
    @State private var text = ""
    @State private var reading = false
    @State private var error: String?

    @State private var reviewing = false
    @State private var people: [LoggedPerson] = []
    @State private var unclear: [String] = []
    @State private var choosing: UUID?
    @State private var applying = false
    @State private var started = false
    @State private var done = 0
    @State private var total = 0
    @State private var reviewError: String?

    private var account: String? { accountId ?? store.accounts.first?.id }
    private var blank: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var ready: Int { people.filter(\.ready).count }

    /// Typing over what’s being heard stops the listening rather than losing what you typed.
    private var typed: Binding<String> {
        Binding(get: { text }, set: { v in
            guard v != text else { return }
            dictation.cancel()
            text = v
        })
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextEditor(text: typed)
                        .focused($typing)
                        .frame(minHeight: 180)
                        .overlay(alignment: .topLeading) {
                            if text.isEmpty {
                                Text(dictation.listening ? "Listening…"
                                     : "Saw Ava and Marco at the design meetup last night. Ava’s moving to Seattle in March. Remind me to send Marco the photos on Friday.")
                                    .foregroundStyle(.tertiary)
                                    .padding(.top, 8)
                                    .padding(.leading, 5)
                                    .allowsHitTesting(false)
                            }
                        }
                        .accessibilityLabel("What happened")
                        .accessibilityIdentifier("log-text")
                } header: {
                    Text("Say who you saw, where and when, and anything new about them. You’ll check it before anything changes.")
                        .textCase(nil)
                } footer: {
                    Text("An AI service reads this along with your contacts’ names and companies, and your field and list names.")
                }
                .disabled(reading)

                Section {
                    talkButton.frame(maxWidth: .infinity)
                }
                .listRowBackground(Color.clear)

                if let message = error ?? dictation.error {
                    Section { Text(message).foregroundStyle(.red) }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Log Updates")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if reading {
                        ProgressView()
                    } else {
                        Button("Review") { Task { await read() } }.disabled(blank)
                    }
                }
            }
            .navigationDestination(isPresented: $reviewing) { review }
        }
        .interactiveDismissDisabled(applying || !text.isEmpty)
        .task {
            // Opened with the microphone button, so it starts listening. The demo waits to be asked.
            if !store.demo { await talk() }
        }
        .onDisappear { dictation.cancel() }
        .onChange(of: scenePhase) { _, p in if p == .background { dictation.cancel() } }
    }

    private var talkButton: some View {
        Button {
            Task {
                if dictation.listening { await dictation.stop() } else { await talk() }
            }
        } label: {
            VStack(spacing: 8) {
                Image(systemName: dictation.listening ? "stop.fill" : "mic.fill")
                    .font(.system(size: 26, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 72, height: 72)
                    .background(Circle().fill(dictation.listening ? Theme.no : Theme.brand))
                Text(dictation.listening ? "Stop" : "Talk").font(.app(.subheadline, .medium)).foregroundStyle(.primary)
            }
        }
        .buttonStyle(.plain)
        .disabled(reading)
        .sensoryFeedback(.impact, trigger: dictation.listening)
        .accessibilityLabel(dictation.listening ? "Stop Listening" : "Talk")
    }

    // MARK: - Reading

    private func talk() async {
        typing = false
        error = nil
        SayAudio.shared.stopPlaying()
        // Names to listen for: whoever changed lately is likeliest to come up.
        let names = store.contacts.sorted { ($0.modified ?? "") > ($1.modified ?? "") }.prefix(100).map(\.displayName).filter { !$0.isEmpty }
        let before = text.trimmingCharacters(in: .whitespacesAndNewlines)
        await dictation.start(names: names) { heard in
            text = [before, heard].filter { !$0.isEmpty }.joined(separator: " ")
        }
    }

    private func read() async {
        reading = true
        error = nil
        typing = false
        defer { reading = false }
        await dictation.stop()
        do {
            let r = try await store.readLog(text, accountId: account)
            guard !r.people.isEmpty else {
                error = r.unclear.isEmpty ? "Didn’t find any updates in that. Try naming who you saw or what changed."
                    : "Couldn’t tell what to do with: " + r.unclear.map { "“\($0)”" }.joined(separator: ", ")
                return
            }
            people = r.people.map { p in
                var p = p
                p.others = p.others.filter { store.row($0) != nil }
                if let id = p.contactId, store.row(id) == nil { p.contactId = nil }
                return p
            }
            unclear = r.unclear
            reviewError = nil
            started = false
            reviewing = true
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    // MARK: - Review

    private var review: some View {
        List {
            ForEach($people) { $p in
                Section {
                    LoggedPersonHeader(person: $p, choose: { choosing = p.id }, drop: { people.removeAll { $0.id == p.id } })
                    ForEach($p.changes) { $c in
                        LoggedChangeRow(change: $c, contactId: p.contactId, shared: share)
                    }
                    if let e = p.error { Text(e).font(.app(.footnote)).foregroundStyle(.red) }
                }
            }
            if !unclear.isEmpty {
                Section("Not Logged") {
                    ForEach(unclear, id: \.self) { Text("“\($0)”").foregroundStyle(.secondary) }
                }
            }
            if let reviewError {
                Section { Text(reviewError).foregroundStyle(.red) }
            }
        }
        .disabled(applying)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(people.count == 1 ? "Check 1 Person" : "Check \(people.count) People")
        .navigationBarTitleDisplayMode(.inline)
        // Once some are made, going back to read the note again would make them twice.
        .navigationBarBackButtonHidden(applying || started)
        .toolbar {
            if started, !applying {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            ToolbarItem(placement: .confirmationAction) {
                if applying {
                    HStack(spacing: 6) {
                        ProgressView()
                        Text("\(min(done + 1, total)) of \(total)").monospacedDigit().foregroundStyle(.secondary)
                    }
                } else {
                    Button(ready == 0 ? "Update" : "Update \(ready)") { Task { await apply() } }
                        .disabled(ready == 0)
                        .accessibilityIdentifier("log-apply")
                }
            }
        }
        .sheet(isPresented: Binding(get: { choosing != nil }, set: { if !$0 { choosing = nil } })) {
            if let i = people.firstIndex(where: { $0.id == choosing }) { LoggedWhoPicker(person: $people[i]) }
        }
        .onChange(of: people.isEmpty) { _, empty in
            guard empty, !applying else { return }
            if started { dismiss() } else { reviewing = false }
        }
    }

    /// One event, several people: fixing its name or day for one fixes it for everyone it was the same for.
    private func share(_ old: LoggedChange, _ new: LoggedChange) {
        for i in people.indices {
            for j in people[i].changes.indices where people[i].changes[j].kind == "seen" && people[i].changes[j].id != new.id {
                guard people[i].changes[j].value == old.value, people[i].changes[j].date == old.date else { continue }
                people[i].changes[j].value = new.value
                people[i].changes[j].date = new.date
            }
        }
    }

    // MARK: - Making the changes

    /// Google turns away bursts of writes; wait and try again a few times.
    private func patiently<T>(_ work: () async throws -> T) async throws -> T {
        var attempt = 0
        while true {
            do {
                return try await work()
            } catch let e as APIError where (e.status == 429 || e.status == 503) && attempt < 3 {
                try await Task.sleep(for: .seconds(1.5 * pow(2, Double(attempt))))
                attempt += 1
            }
        }
    }

    private func body(_ c: LoggedChange, for p: LoggedPerson) -> [String: Any] {
        var out: [String: Any] = ["kind": c.kind, "value": c.value.trimmingCharacters(in: .whitespacesAndNewlines)]
        if let v = c.date { out["date"] = v }
        if let v = c.fieldId { out["fieldId"] = v }
        if let v = c.add { out["add"] = v }
        if let v = c.listId { out["listId"] = v }
        if c.kind == "reminder", let d = LogDay.date(c.date, c.time ?? "09:00") { out["at"] = Int64(d.timeIntervalSince1970 * 1000) }
        if !p.isNew, c.add != true, let was = c.current(p.contactId, store) { out["was"] = was }
        return out
    }

    private func apply() async {
        guard ready > 0, let account else { return }
        var blocked = false
        for i in people.indices where people[i].ready {
            people[i].error = nil
            if people[i].contactId == nil, people[i].name.isEmpty { people[i].error = "Give them a name." }
            let needText = ["note", "company", "title", "phone", "email"]
            if people[i].changes.contains(where: { $0.on && needText.contains($0.kind) && $0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
                people[i].error = "Something here is blank. Fill it in or untick it."
            }
            blocked = blocked || people[i].error != nil
        }
        guard !blocked else { return }
        reviewError = nil
        applying = true
        started = true
        done = 0
        let turn = people.filter(\.ready).map(\.id)
        total = turn.count
        let before = Set(store.contacts.map(\.id))
        var reminded = false
        for id in turn {
            guard let i = people.firstIndex(where: { $0.id == id }) else { continue }
            do {
                if people[i].contactId == nil {
                    let edit = ["givenName": people[i].givenName.trimmingCharacters(in: .whitespaces), "familyName": people[i].familyName.trimmingCharacters(in: .whitespaces)]
                    people[i].contactId = try await patiently { try await store.create(accountId: account, edit: edit, refresh: false) }.id
                }
                let on = people[i].changes.filter(\.on)
                if !on.isEmpty, let contactId = people[i].contactId {
                    let send = on.map { body($0, for: people[i]) }
                    let r = try await patiently { try await store.applyLog(contactId, send) }
                    let made = Set(r.done.filter { on.indices.contains($0) }.map { on[$0].id })
                    reminded = reminded || on.contains { $0.kind == "reminder" && made.contains($0.id) }
                    people[i].changes.removeAll { made.contains($0.id) }
                    people[i].error = r.error
                }
                people[i].finished = people[i].error == nil
            } catch {
                people[i].error = error.localizedDescription
                if let e = error as? APIError, e.status == 401 { break }
            }
            done += 1
        }
        await store.finishAdding()
        if reminded { await store.loggedReminders() }
        // An error can come back after Google already made the contact: use that one, not a second copy.
        for i in people.indices where people[i].isNew && people[i].contactId == nil {
            let name = people[i].name.lowercased()
            people[i].contactId = store.contacts.first { !before.contains($0.id) && $0.displayName.lowercased() == name }?.id
        }
        let made = people.filter(\.finished).count
        // Someone you still have to place, or whose changes didn’t all go through, stays.
        people.removeAll { $0.finished || ($0.error == nil && $0.ready == false && ($0.contactId != nil)) }
        applying = false
        if people.isEmpty {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss()
        } else if made > 0 {
            reviewError = "Updated \(made == 1 ? "1 person" : "\(made) people"). \(people.count == 1 ? "1 person is" : "\(people.count) people are") left."
        }
    }
}

extension LoggedChange {
    /// What’s there now that this replaces, if anything.
    @MainActor
    func current(_ contactId: String?, _ store: Store) -> String? {
        guard let contactId, let row = store.row(contactId) else { return nil }
        switch kind {
        case "company": return row.organization
        case "title": return row.title
        case "field": return fieldId.map { row.fields[$0] ?? "" }
        default: return nil
        }
    }
}

/// Who a set of changes is for.
private struct LoggedPersonHeader: View {
    @Binding var person: LoggedPerson
    let choose: () -> Void
    let drop: () -> Void
    @Environment(Store.self) private var store

    var body: some View {
        HStack(spacing: 10) {
            if let c = person.contactId.flatMap({ store.row($0) }) {
                Avatar(url: c.photoUrl, initials: c.initials, size: 32)
                VStack(alignment: .leading, spacing: 1) {
                    Text(c.displayName.isEmpty ? c.organization : c.displayName).font(.app(.body, .semibold))
                    if !c.organization.isEmpty, c.organization != c.displayName {
                        Text(c.organization).font(.app(.caption)).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            } else if person.isNew {
                Image(systemName: "person.crop.circle.badge.plus").font(.title2).foregroundStyle(.secondary).accessibilityLabel("New contact")
                TextField("First Name", text: $person.givenName).textContentType(.givenName)
                TextField("Last Name", text: $person.familyName).textContentType(.familyName)
            } else {
                Button(action: choose) {
                    Label("Who is “\(person.heard)”?", systemImage: "questionmark.circle.fill").font(.app(.body, .semibold))
                }
                .buttonStyle(.borderless)
            }
            Spacer(minLength: 4)
            Menu {
                Button(action: choose) { Label("Someone Else…", systemImage: "person.crop.circle.badge.questionmark") }
                Button(role: .destructive, action: drop) { Label("Leave Out", systemImage: "xmark") }
            } label: {
                Image(systemName: "ellipsis.circle").font(.title3)
            }
            .accessibilityLabel("Change who this is")
        }
    }
}

/// One change: untick it to leave it out, or fix it.
private struct LoggedChangeRow: View {
    @Binding var change: LoggedChange
    let contactId: String?
    /// The meeting changed; others at the same one change with it.
    let shared: (LoggedChange, LoggedChange) -> Void
    @Environment(Store.self) private var store

    private var field: FieldDef? { change.fieldId.flatMap { id in store.fields.first { $0.id == id } } }

    private var label: String {
        switch change.kind {
        case "seen": "Last seen"
        case "note": "Note"
        case "company": "Company"
        case "title": "Job title"
        case "phone": "Add phone"
        case "email": "Add email"
        case "list": "Add to list"
        case "reminder": "Remind me"
        default: (change.add == true && !(change.current(contactId, store) ?? "").isEmpty ? "Add to " : "") + (field?.label ?? "Field")
        }
    }

    private var hint: String? {
        func show(_ s: String) -> String { LogDay.date(s)?.formatted(date: .abbreviated, time: .omitted) ?? s }
        if change.kind == "seen" {
            guard let f = store.fields.first(where: { $0.key == "last_seen" }), let last = contactId.flatMap({ store.row($0) })?.fields[f.id],
                  last > (change.date ?? "") else { return nil }
            return "You’ve seen them since, so Last seen stays \(show(last))."
        }
        guard change.add != true, field?.type != "checkbox", let was = change.current(contactId, store),
              !was.isEmpty, was != change.value else { return nil }
        return field?.type == "date" ? "Replaces \(show(was))" : "Replaces “\(was.prefix(80))\(was.count > 80 ? "…" : "")”"
    }

    /// Edits what’s bound; a meeting’s edits are passed on.
    private func edit(_ set: (inout LoggedChange) -> Void) {
        let old = change
        var new = old
        set(&new)
        guard new != old else { return }
        change = new
        if new.kind == "seen" { shared(old, new) }
    }

    private var value: Binding<String> { Binding(get: { change.value }, set: { v in edit { $0.value = v } }) }

    private func day(time: Bool) -> Binding<Date> {
        Binding(get: { LogDay.date(change.date, time ? change.time ?? "09:00" : nil) ?? .now }, set: { d in
            edit {
                $0.date = LogDay.string(d)
                if time { $0.time = LogDay.time(d) }
            }
        })
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Button { change.on.toggle() } label: {
                Image(systemName: change.on ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(change.on ? Color.accentColor : Color.secondary)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(label)
            .accessibilityValue(change.on ? "On" : "Off")
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(label).font(.app(.subheadline)).foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    if change.kind == "seen" {
                        DatePicker("Day", selection: day(time: false), in: ...Date.now, displayedComponents: .date).labelsHidden()
                    } else if change.kind == "reminder" {
                        DatePicker("When", selection: day(time: true)).labelsHidden()
                    } else if field?.type == "date" {
                        DatePicker(label, selection: Binding(get: { LogDay.date(change.value) ?? .now }, set: { change.value = LogDay.string($0) }), displayedComponents: .date)
                            .labelsHidden()
                    }
                }
                if change.kind == "list" {
                    Text(change.listName ?? "")
                } else if field?.type == "checkbox" {
                    Text(change.value == "1" ? "Yes" : "No")
                } else if field?.type != "date" {
                    TextField(change.kind == "seen" ? "Where" : change.kind == "reminder" ? "What about" : label, text: value, axis: .vertical)
                        .accessibilityIdentifier("log-value-\(change.kind)")
                }
                if let hint { Text(hint).font(.app(.caption)).foregroundStyle(.secondary) }
            }
            .foregroundStyle(change.on ? .primary : .tertiary)
        }
    }
}

/// Pick who was meant: the likeliest first, anyone by searching, or someone new.
private struct LoggedWhoPicker: View {
    @Binding var person: LoggedPerson
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var shown: [ContactRow] {
        let terms = query.lowercased().split(separator: " ").map(String.init)
        if terms.isEmpty {
            let likely = ([person.contactId].compactMap { $0 } + person.others).compactMap { id in store.contacts.first { $0.id == id } }
            return likely + store.contacts.filter { c in !likely.contains { $0.id == c.id } }
        }
        return store.contacts.filter { c in terms.allSatisfy { c.displayName.lowercased().contains($0) || c.organization.lowercased().contains($0) } }
    }

    var body: some View {
        NavigationStack {
            List {
                Button {
                    if person.name.isEmpty {
                        let words = person.heard.split(separator: " ").map(String.init)
                        person.givenName = words.first ?? ""
                        person.familyName = words.dropFirst().joined(separator: " ")
                    }
                    pick(nil)
                } label: {
                    Label("New Contact “\(person.name.isEmpty ? person.heard : person.name)”", systemImage: "plus")
                }
                ForEach(shown) { c in
                    Button { pick(c.id) } label: {
                        HStack(spacing: 10) {
                            Avatar(url: c.photoUrl, initials: c.initials, size: 32)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(c.displayName.isEmpty ? c.organization : c.displayName).foregroundStyle(.primary)
                                if !c.organization.isEmpty { Text(c.organization).font(.app(.caption)).foregroundStyle(.secondary) }
                            }
                        }
                    }
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search Your Contacts")
            .navigationTitle("Who Is “\(person.heard)”?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }

    private func pick(_ id: String?) {
        person.contactId = id
        person.isNew = id == nil
        person.error = nil
        dismiss()
    }
}
