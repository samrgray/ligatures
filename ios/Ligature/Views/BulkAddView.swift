import SwiftUI
import UniformTypeIdentifiers

/// One person found in pasted text, as the server read them (and as you’ve fixed them since).
struct BulkPerson: Codable, Identifiable, Hashable {
    var id = UUID()
    var givenName: String
    var familyName: String
    var organization: String
    var title: String
    var emails: [String]
    var phones: [String]
    var urls: [String]
    var notes: String
    var matches: [BulkMatch]
    /// Left out: you may already have them.
    var skip = false
    var added = false
    var error: String?

    enum CodingKeys: String, CodingKey { case givenName, familyName, organization, title, emails, phones, urls, notes, matches }

    var name: String { [givenName, familyName].filter { !$0.isEmpty }.joined(separator: " ") }
    var hasName: Bool { !(givenName + familyName + organization).trimmingCharacters(in: .whitespaces).isEmpty }
}

struct BulkMatch: Codable, Hashable {
    let id: String
    /// email, phone or name
    let reason: String
}

struct BulkParse: Decodable {
    /// The optional fields anyone has: emails, phones, organization, title, urls, notes.
    let fields: [String]
    let people: [BulkPerson]
}

/// Bulk Add: paste a pile of people (or open a file of them), check what Ligatures made of it,
/// decide about anyone you may already have, then add them, by default to a new list.
/// The same steps as on the web.
struct BulkAddView: View {
    /// The list you’re looking at; new people join it, as with New Contact.
    var list: ListRef?
    /// Called once they’re added, with the new list (if one was made).
    var onAdded: (ListRef?) -> Void = { _ in }

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss

    private enum Source: Hashable { case paste, file }
    @State private var source: Source = .paste
    @State private var text = ""
    @State private var fileName: String?
    @State private var fileText = ""
    @State private var choosingFile = false
    @State private var reading = false
    @State private var error: String?

    @State private var reviewing = false
    @State private var people: [BulkPerson] = []
    @State private var fields: [String] = []
    @State private var editing: UUID?
    @State private var listOn = true
    @State private var listName = ""
    @State private var createdList: ContactList?
    @State private var adding = false
    @State private var done = 0
    @State private var total = 0
    @State private var reviewError: String?

    private var accountId: String? { list?.accountId ?? store.accounts.first?.id }
    private var toAdd: [BulkPerson] { people.filter { !$0.skip } }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Add from", selection: $source) {
                        Text("Paste Text").tag(Source.paste)
                        Text("Open File").tag(Source.file)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())

                if source == .paste {
                    Section {
                        TextEditor(text: $text)
                            .frame(minHeight: 220)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .overlay(alignment: .topLeading) {
                                if text.isEmpty {
                                    Text("Names, emails, phone numbers, companies…")
                                        .foregroundStyle(.tertiary)
                                        .padding(.top, 8)
                                        .padding(.leading, 5)
                                        .allowsHitTesting(false)
                                }
                            }
                            .accessibilityLabel("People to add")
                        if text.isEmpty {
                            PasteButton(payloadType: String.self) { strings in
                                text = strings.joined(separator: "\n")
                            }
                            .buttonBorderShape(.capsule)
                        }
                    } footer: {
                        Text("Any layout works: one person per line, rows copied from a spreadsheet, or an email’s To line.")
                    }
                } else {
                    Section {
                        Button {
                            choosingFile = true
                        } label: {
                            Label(fileName ?? "Choose a CSV or Text File", systemImage: "doc")
                        }
                    } footer: {
                        Text("A spreadsheet saved as CSV, or Google Contacts’ export, works best.")
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Bulk Add")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if reading {
                        ProgressView()
                    } else {
                        Button("Review") { Task { await read() } }
                            .disabled((source == .paste ? text : fileText).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
            .fileImporter(isPresented: $choosingFile, allowedContentTypes: [.commaSeparatedText, .tabSeparatedText, .plainText, .text]) { result in
                guard case let .success(url) = result else { return }
                let open = url.startAccessingSecurityScopedResource()
                defer { if open { url.stopAccessingSecurityScopedResource() } }
                guard let data = try? Data(contentsOf: url), data.count <= 2_000_000 else {
                    error = "Couldn’t open that file. Try a CSV or text file under 2 MB."
                    return
                }
                fileName = url.lastPathComponent
                fileText = String(decoding: data, as: UTF8.self)
                error = nil
                Task { await read() }
            }
            .navigationDestination(isPresented: $reviewing) { review }
        }
        .interactiveDismissDisabled(adding || !text.isEmpty)
        .onAppear {
            if listName.isEmpty { listName = defaultListName() }
        }
    }

    // MARK: - Reading

    private func read() async {
        let input = source == .paste ? text : fileText
        guard !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        reading = true
        error = nil
        defer { reading = false }
        do {
            let r = try await store.parseBulk(input)
            guard !r.people.isEmpty else {
                error = "Couldn’t find anyone in that. Try one person per line, with a name, email or phone number."
                return
            }
            fields = r.fields
            people = r.people.map { p in
                var p = p
                p.matches = p.matches.filter { store.row($0.id) != nil }
                // Someone you may already have is left out unless you say otherwise.
                p.skip = !p.matches.isEmpty
                return p
            }
            reviewError = nil
            reviewing = true
        } catch {
            self.error = error.localizedDescription
        }
    }

    // MARK: - Review

    private var review: some View {
        List {
            Section {
                ForEach($people) { $p in
                    BulkPersonRow(person: $p, fields: fields) { editing = p.id }
                }
                .onDelete { people.remove(atOffsets: $0) }
            } header: {
                let dupes = people.filter { !$0.matches.isEmpty }.count
                Text(dupes == 0 ? "Tap anyone to fix what Ligatures got wrong."
                     : "\(dupes == 1 ? "1 looks" : "\(dupes) look") like someone you already have. Tap anyone to fix what Ligatures got wrong.")
                    .textCase(nil)
            }
            Section {
                Toggle("Add to a New List", isOn: $listOn)
                if listOn {
                    TextField("List Name", text: $listName)
                        .accessibilityLabel("New list’s name")
                }
            }
            if let reviewError {
                Section { Text(reviewError).foregroundStyle(.red) }
            }
        }
        .disabled(adding)
        .navigationTitle(people.count == 1 ? "Review 1 Person" : "Review \(people.count) People")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(adding)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if adding {
                    HStack(spacing: 6) {
                        ProgressView()
                        Text("\(min(done + 1, total)) of \(total)").monospacedDigit().foregroundStyle(.secondary)
                    }
                } else {
                    Button(toAdd.count == 1 ? "Add 1" : "Add \(toAdd.count)") { Task { await add() } }
                        .disabled(toAdd.isEmpty || (listOn && listName.trimmingCharacters(in: .whitespaces).isEmpty))
                }
            }
        }
        .navigationDestination(item: $editing) { id in
            if let i = people.firstIndex(where: { $0.id == id }) {
                BulkPersonEditor(person: $people[i], fields: fields)
            }
        }
        .onChange(of: people.isEmpty) { _, empty in if empty { reviewing = false } }
    }

    // MARK: - Adding

    private func defaultListName() -> String {
        let base = "Imported " + Date().formatted(.dateTime.month(.abbreviated).day().year())
        let taken = Set((accountId.map { store.lists(for: $0) } ?? []).map { $0.name.lowercased() })
        if !taken.contains(base.lowercased()) { return base }
        var i = 2
        while taken.contains("\(base) (\(i))".lowercased()) { i += 1 }
        return "\(base) (\(i))"
    }

    private func edit(_ p: BulkPerson, groups: [String]) -> [String: Any] {
        func labeled(_ list: [String], _ label: String) -> [[String: String]] { list.map { ["value": $0, "label": label] } }
        let trim = { (s: String) in s.trimmingCharacters(in: .whitespacesAndNewlines) }
        return [
            "givenName": trim(p.givenName), "familyName": trim(p.familyName),
            "organization": trim(p.organization), "title": trim(p.title),
            "emails": labeled(p.emails, "other"), "phones": labeled(p.phones, "mobile"), "urls": labeled(p.urls, "homepage"),
            "notes": trim(p.notes), "groups": groups,
        ]
    }

    /// Google turns away bursts of writes; wait and try again a few times.
    private func create(_ edit: [String: Any], accountId: String) async throws {
        var attempt = 0
        while true {
            do {
                try await store.create(accountId: accountId, edit: edit, refresh: false)
                return
            } catch let e as APIError where (e.status == 429 || e.status == 503) && attempt < 4 {
                try await Task.sleep(for: .seconds(1.5 * pow(2, Double(attempt))))
                attempt += 1
            }
        }
    }

    private func add() async {
        guard let accountId, !toAdd.isEmpty else { return }
        if toAdd.contains(where: { !$0.hasName }) {
            reviewError = "Everyone needs a name or a company. Tap the ones without to fill them in, or swipe to remove them."
            return
        }
        reviewError = nil
        adding = true
        done = 0
        total = toAdd.count
        defer { adding = false }

        var made = createdList
        if listOn && made == nil {
            guard let g = await store.createList(listName.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression), accountId: accountId) else { return }
            made = g
            createdList = g
        }
        let groups = [made?.id, list?.id].compactMap { $0 }
        let before = Set(store.contacts.map(\.id))
        for i in people.indices where !people[i].skip {
            do {
                try await create(edit(people[i], groups: groups), accountId: accountId)
                people[i].added = true
                people[i].error = nil
            } catch {
                people[i].error = error.localizedDescription
            }
            done += 1
        }
        await store.finishAdding()
        // An error can come back after Google already made the contact. Anyone who’s now in your
        // contacts counts as added, so trying again can’t make a second copy.
        func norm(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        for i in people.indices where !people[i].skip && !people[i].added {
            let p = people[i]
            let emails = p.emails.map(norm)
            let there = store.contacts.contains { c in
                !before.contains(c.id) && c.accountId == accountId && norm(c.givenName) == norm(p.givenName)
                    && norm(c.familyName) == norm(p.familyName) && norm(c.organization) == norm(p.organization)
                    && (emails.isEmpty || emails.contains(norm(c.email)))
            }
            if there {
                people[i].added = true
                people[i].error = nil
            }
        }

        let added = people.filter(\.added).count
        let failed = people.filter { !$0.skip && !$0.added }
        if failed.isEmpty {
            onAdded(made.map { ListRef(accountId: accountId, id: $0.id) })
            dismiss()
            return
        }
        // Keep only who didn’t make it, to fix and try again.
        people = failed
        let into = made.map { " to “\($0.name)”" } ?? ""
        reviewError = added > 0
            ? "Added \(added == 1 ? "1 person" : "\(added) people")\(into). \(failed.count == 1 ? "1 person" : "\(failed.count) people") couldn’t be added."
            : "Couldn’t add \(failed.count == 1 ? "this person" : "these people")."
    }
}

/// A person in the review: what was found, and, if they look like someone you have, who and
/// whether to add them anyway.
private struct BulkPersonRow: View {
    @Binding var person: BulkPerson
    let fields: [String]
    let edit: () -> Void
    @Environment(Store.self) private var store

    private var details: String {
        var bits: [String] = []
        bits += person.emails
        bits += person.phones
        bits.append([person.title, person.organization].filter { !$0.isEmpty }.joined(separator: ", "))
        bits += person.urls
        return bits.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button(action: edit) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(person.name.isEmpty ? (person.organization.isEmpty ? "No Name" : person.organization) : person.name)
                            .font(.app(.body, .semibold))
                            .foregroundStyle(person.skip ? Color.secondary : person.hasName ? Color.primary : Color.red)
                            .strikethrough(person.skip)
                        if !details.isEmpty {
                            Text(details)
                                .font(.app(.subheadline))
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                                .strikethrough(person.skip)
                        }
                    }
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Edit")

            if let m = person.matches.first, let c = store.row(m.id) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        Avatar(url: c.photoUrl, initials: c.initials, size: 28)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(reason(m.reason)).font(.app(.caption)).foregroundStyle(.secondary)
                            Text(c.displayName.isEmpty ? (c.email.isEmpty ? c.phone : c.email) : c.displayName)
                                .font(.app(.subheadline, .medium))
                            let sub = [c.email, c.phone, c.subtitle].filter { !$0.isEmpty }.joined(separator: " · ")
                            if !sub.isEmpty {
                                Text(sub).font(.app(.caption)).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }
                    }
                    Picker("What to do", selection: $person.skip) {
                        Text("Ignore").tag(true)
                        Text("Add Anyway").tag(false)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 10).fill(Color(.systemGroupedBackground)))
            }
            if let e = person.error {
                Text(e).font(.app(.footnote)).foregroundStyle(.red)
            }
        }
        .padding(.vertical, 2)
    }

    private func reason(_ r: String) -> String {
        switch r {
        case "email": "Same email as"
        case "phone": "Same phone number as"
        case "name": "Same name as"
        default: "Looks like"
        }
    }
}

/// Fix one person: their name, plus whichever fields turned up in what you pasted.
private struct BulkPersonEditor: View {
    @Binding var person: BulkPerson
    let fields: [String]

    private func joined(_ path: WritableKeyPath<BulkPerson, [String]>) -> Binding<String> {
        Binding(
            get: { person[keyPath: path].joined(separator: ", ") },
            set: { person[keyPath: path] = $0.split(whereSeparator: { $0 == "," || $0 == ";" }).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } }
        )
    }

    var body: some View {
        Form {
            Section {
                TextField("First Name", text: $person.givenName).textContentType(.givenName)
                TextField("Last Name", text: $person.familyName).textContentType(.familyName)
            }
            Section {
                ForEach(fields, id: \.self) { f in
                    switch f {
                    case "emails":
                        TextField("Email", text: joined(\.emails))
                            .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    case "phones":
                        TextField("Phone", text: joined(\.phones)).keyboardType(.phonePad)
                    case "organization":
                        TextField("Company", text: $person.organization)
                    case "title":
                        TextField("Job Title", text: $person.title)
                    case "urls":
                        TextField("Website", text: joined(\.urls))
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    case "notes":
                        TextField("Notes", text: $person.notes, axis: .vertical).lineLimit(2...8)
                    default:
                        EmptyView()
                    }
                }
            } footer: {
                if fields.contains(where: { ["emails", "phones", "urls"].contains($0) }) {
                    Text("Separate more than one with commas.")
                }
            }
            if !person.matches.isEmpty {
                Section {
                    Toggle("Add Even Though They May Be a Duplicate", isOn: Binding(get: { !person.skip }, set: { person.skip = !$0 }))
                }
            }
        }
        .navigationTitle(person.name.isEmpty ? "Person" : person.name)
        .navigationBarTitleDisplayMode(.inline)
    }
}
