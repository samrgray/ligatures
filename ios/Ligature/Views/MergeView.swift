import SwiftUI

/// Merge the people you’ve ticked into one: where they differ (name, job, birthday, notes, photo,
/// your fields) you choose what to keep; every phone, email, address and list is combined.
/// The same as on the web; the server does the work.
struct MergeView: View {
    let ids: [String]
    /// After merging, with the contact that stayed.
    var done: (String) -> Void = { _ in }
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var preview: MergePreview?
    @State private var picks: [String: Int] = [:]
    @State private var failed: String?
    @State private var confirming = false
    @State private var merging = false

    var body: some View {
        NavigationStack {
            Group {
                if let preview {
                    form(preview)
                } else if let failed {
                    ContentUnavailableView("Can’t Merge", systemImage: "person.2.slash", description: Text(failed))
                } else {
                    ProgressView()
                }
            }
            .navigationTitle("Merge \(ids.count) People")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(merging)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if merging {
                        ProgressView()
                    } else {
                        Button("Merge") { confirming = true }
                            .bold()
                            .disabled(preview == nil)
                    }
                }
            }
            .confirmationDialog("Merge \(ids.count) people into one?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Merge", role: .destructive) { Task { await merge() } }
            } message: {
                Text(note)
            }
            .interactiveDismissDisabled(merging)
            .storeAlert()
        }
        .task { await load() }
    }

    private func form(_ p: MergePreview) -> some View {
        Form {
            if !p.choices.isEmpty {
                Section {
                } footer: {
                    Text("Choose what to keep where they differ. Everything else is combined.")
                }
            }
            ForEach(p.choices) { c in
                Section(c.label) {
                    Picker(c.label, selection: Binding(get: { picks[c.key] ?? c.default }, set: { picks[c.key] = $0 })) {
                        ForEach(c.options, id: \.index) { o in
                            option(o, long: c.key == "notes").tag(o.index)
                        }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                }
            }
            let c = p.combined
            let rows: [(String, [String])] = [("Phones", c.phones), ("Emails", c.emails), ("Addresses", c.addresses), ("Websites", c.urls), ("Lists", c.lists)]
                .filter { !$0.1.isEmpty }
            if !rows.isEmpty {
                Section {
                    ForEach(rows.indices, id: \.self) { i in
                        LabeledContent(rows[i].0) {
                            Text(rows[i].1.joined(separator: "\n"))
                                .multilineTextAlignment(.trailing)
                                .foregroundStyle(.primary)
                        }
                    }
                } header: {
                    Text("Combined")
                } footer: {
                    Text(note)
                }
            } else {
                Section {
                } footer: {
                    Text(note)
                }
            }
        }
    }

    @ViewBuilder
    private func option(_ o: MergePreview.Option, long: Bool) -> some View {
        if let photo = o.photo, !photo.isEmpty {
            HStack(spacing: 12) {
                Avatar(url: photo, initials: "", size: 40)
                Text(o.text)
            }
        } else if long {
            Text(o.text).lineLimit(3)
        } else {
            Text(o.text)
        }
    }

    private var note: String {
        guard let p = preview else { return "" }
        let others = p.people.indices.filter { $0 != p.keep }
        let rest = others.count == 1 ? "the other is" : "the other \(others.count) are"
        let google = others.contains { !p.people[$0].draft }
            ? "One contact stays in Google Contacts with all of this, and \(rest) deleted from it. Google keeps deleted contacts in its Trash for 30 days."
            : "One contact stays with all of this, and \(rest) folded into it."
        return google + " Your fields, reminders, relationships and recordings move over."
    }

    private func load() async {
        do {
            let p = try await store.mergePreview(ids)
            picks = Dictionary(uniqueKeysWithValues: p.choices.map { ($0.key, $0.default) })
            preview = p
        } catch {
            failed = error.localizedDescription
        }
    }

    private func merge() async {
        guard let p = preview else { return }
        merging = true
        defer { merging = false }
        do {
            let r = try await store.merge(p, picks: picks)
            if !r.changed.isEmpty {
                store.alert("Partly Merged", "\(r.changed.count == 1 ? "One person" : "\(r.changed.count) people") changed in Google while merging, so \(r.changed.count == 1 ? "they were" : "they were") left as they were.")
            }
            dismiss()
            done(r.id)
        } catch let e as APIError where e.code == "conflict" {
            // Someone changed meanwhile: show what’s there now.
            preview = nil
            await load()
            store.alert("Look It Over Again", "Someone here changed since you started merging.")
        } catch {
            store.handle(error)
        }
    }
}
