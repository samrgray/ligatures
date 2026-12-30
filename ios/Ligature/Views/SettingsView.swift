import SwiftUI

struct SettingsView: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @AppStorage("sortByFirst") private var sortByFirst = false
    @AppStorage("appearance") private var appearance = Appearance.auto.rawValue
    @State private var confirmSignOut = false
    @State private var showFields = false
    @State private var ai: AiSettings?
    @State private var aiError: String?

    /// Which AI reads Log Updates, and which of its models.
    @ViewBuilder private var aiSection: some View {
        Section {
            if let ai {
                if let on = ai.services.first(where: { $0.id == ai.provider }) {
                    Picker("Service", selection: Binding(get: { on.id }, set: { id in pickAi { $0.provider = id } })) {
                        ForEach(ai.services.filter(\.ready)) { Text($0.name).tag($0.id) }
                    }
                    Picker("Model", selection: Binding(get: { on.model }, set: { m in
                        pickAi { s in
                            s.chosen[on.id] = m
                            if let i = s.services.firstIndex(where: { $0.id == on.id }) { s.services[i].model = m }
                        }
                    })) {
                        ForEach(on.models) { Text($0.name).tag($0.id) }
                    }
                } else {
                    Text("No AI service has a key yet").foregroundStyle(.secondary)
                }
            } else if let aiError {
                Text(aiError).foregroundStyle(.secondary)
            } else {
                ProgressView()
            }
        } header: {
            Text("AI")
        } footer: {
            let missing = ai?.services.filter { !$0.ready }.map(\.name) ?? []
            Text("Reads what you say or type in Log Updates. It gets your note, your contacts’ names and companies, and your field and list names. Bigger models are better at working out who you mean, and cost more. Also used on the web."
                 + (missing.isEmpty ? "" : " To use \(missing.joined(separator: " or ")), add its API key in Cloudflare."))
        }
        .task {
            do { ai = try await store.loadAi() } catch is CancellationError {} catch { aiError = error.localizedDescription }
        }
    }

    private func pickAi(_ change: (inout AiSettings) -> Void) {
        guard var next = ai else { return }
        change(&next)
        ai = next
        Task { await store.saveAi(next) }
    }

    var body: some View {
        NavigationStack {
            Form {
                if store.demo {
                    Section {
                        Button("Exit Demo") { switchDemo(false) }
                    } header: {
                        Text("Demo")
                    } footer: {
                        Text("You’re looking at made-up contacts, kept only on this iPhone. Nothing you do here reaches Google or your real contacts.")
                    }
                } else {
                    Section {
                        LabeledContent("Server", value: store.server.replacingOccurrences(of: "https://", with: ""))
                        HStack {
                            Text("Last synced")
                            Spacer()
                            if store.syncing {
                                ProgressView()
                            } else if let t = store.lastSynced {
                                Text(t, style: .relative).foregroundStyle(.secondary) + Text(" ago").foregroundStyle(.secondary)
                            } else {
                                Text("Never").foregroundStyle(.secondary)
                            }
                        }
                        Button("Sync Now") { Task { await store.refresh(sync: true) } }
                            .disabled(store.syncing)
                    } header: {
                        Text("Google")
                    } footer: {
                        Text("Edits go to Google Contacts and reach your iPhone and Mac. Your own fields stay in Ligatures.")
                    }
                }
                Section("Appearance") {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases) { a in Text(a.title).tag(a.rawValue) }
                    }
                    .pickerStyle(.segmented)
                }
                Section("Contacts") {
                    NavigationLink {
                        FontPicker()
                    } label: {
                        LabeledContent("Font", value: store.font)
                    }
                    Toggle("Sort by first name", isOn: $sortByFirst)
                    Button("Your Fields…") { showFields = true }
                }
                Section {
                    Picker("Open Places In", selection: Binding(get: { store.mapsApp }, set: { app in Task { await store.setMapsApp(app) } })) {
                        ForEach(MapsApp.allCases) { a in Text(a.title).tag(a) }
                    }
                } header: {
                    Text("Maps")
                } footer: {
                    Text("Where the directions button on a contact’s map takes you. Also used on the web.")
                }
                if !store.demo, store.macMessages != "off" {
                    Section {
                        LabeledContent("Mac", value: store.macMessages == "on" ? "Connected" : "None")
                    } header: {
                        Text("Signal, iMessage and Texts")
                    } footer: {
                        Text("Shows your messages on each contact, through a Mac that stays on. Connect or disconnect it on the web, in Settings.")
                    }
                }
                aiSection
                if !store.demo {
                    Section {
                        Button("Demo Mode") { switchDemo(true) }
                    } footer: {
                        Text("Shows made-up contacts instead of yours, to try things or show Ligatures to someone. Nothing reaches Google.")
                    }
                }
                Section {
                    if !store.demo {
                        NavigationLink("Devices") { DevicesView() }
                        Button("Sign Out", role: .destructive) { confirmSignOut = true }
                        NavigationLink("Delete Account…") { DeleteAccountView(done: { dismiss() }) }
                    }
                } footer: {
                    Text("Ligatures \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""))")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog("Sign out of Ligatures?", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("Sign Out", role: .destructive) {
                    Task {
                        dismiss()
                        await store.signOut()
                    }
                }
            } message: {
                Text("Your contacts stay in Google. This iPhone forgets them until you sign in again.")
            }
        }
        .sheet(isPresented: $showFields) { FieldsView() }
        .storeAlert()
    }

    private func switchDemo(_ on: Bool) {
        dismiss()
        Task { await store.setDemo(on) }
    }
}

/// Deleting your account: what goes, what stays, and typing “delete” to confirm.
struct DeleteAccountView: View {
    @Environment(Store.self) private var store
    let done: () -> Void
    @State private var word = ""
    @State private var deleting = false
    @State private var error: String?

    private var confirmed: Bool { word.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "delete" }

    var body: some View {
        Form {
            Section {
                Text("This deletes everything Ligatures keeps for you: your fields, notes, relationships, reminders, pins and recordings. Drafts and archived contacts exist only in Ligatures, so they’ll be gone too. It can’t be undone.")
                Text("Your contacts in Google stay as they are, and Ligatures loses access to them.")
            } footer: {
                Text("To keep a copy, download a backup first. It’s on the web, in Settings › Data.")
            }
            Section {
                TextField("Type “delete” to confirm", text: $word)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .disabled(deleting)
                Button(role: .destructive) {
                    Task { await delete() }
                } label: {
                    HStack {
                        Text(deleting ? "Deleting…" : "Delete Account")
                        if deleting { Spacer(); ProgressView() }
                    }
                }
                .disabled(!confirmed || deleting)
            } footer: {
                if let error { Text(error).foregroundStyle(.red) }
            }
        }
        .navigationTitle("Delete Account")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(deleting)
        .interactiveDismissDisabled(deleting)
    }

    private func delete() async {
        deleting = true
        error = nil
        do {
            try await store.deleteAccount()
            done()
        } catch {
            self.error = error.localizedDescription
            deleting = false
        }
    }
}

/// Choose the font for all text, each shown in itself. The app redraws in it when Settings closes.
struct FontPicker: View {
    @Environment(Store.self) private var store

    var body: some View {
        List {
            Section {
                ForEach(AppFont.families, id: \.self) { f in
                    Button {
                        Task { await store.setFont(f) }
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(f).font(.custom(AppFont.name(.semibold, family: f), size: 17, relativeTo: .body))
                                Text("Ava Chen · (503) 555-0117")
                                    .font(.custom(AppFont.name(.regular, family: f), size: 15, relativeTo: .subheadline))
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if store.font == f {
                                Image(systemName: "checkmark").foregroundStyle(Color.accentColor).fontWeight(.semibold)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(store.font == f ? [.isButton, .isSelected] : .isButton)
                }
            } footer: {
                Text("Also used on the web.")
            }
        }
        .navigationTitle("Font")
        .navigationBarTitleDisplayMode(.inline)
    }
}
