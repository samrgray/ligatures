import SwiftUI

/// One place you’re signed in to Ligatures.
struct SignedInDevice: Decodable, Identifiable {
    let id: String
    let device: String
    /// Milliseconds. Last used is only noted once an hour.
    let signedInAt: Double
    let lastUsedAt: Double
    let current: Bool

    var note: String {
        let signedIn = "Signed in \(Self.day(signedInAt))"
        if current { return "This iPhone · \(signedIn)" }
        let hours = Int((Date().timeIntervalSince1970 * 1000 - lastUsedAt) / 3_600_000)
        if hours < 1 { return "Used in the last hour · \(signedIn)" }
        if hours < 24 { return "Last used \(hours) hr ago · \(signedIn)" }
        return "Last used \(Self.day(lastUsedAt)) · \(signedIn)"
    }

    private static func day(_ ms: Double) -> String {
        Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.abbreviated).day())
    }
}

/// Where you’re signed in, and signing those devices out.
struct DevicesView: View {
    @Environment(Store.self) private var store
    @State private var devices: [SignedInDevice]?
    @State private var problem: String?
    @State private var ending: SignedInDevice?
    @State private var confirmAll = false
    @State private var busy = false

    var body: some View {
        List {
            Section {
                if let devices {
                    ForEach(devices) { d in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(d.device)
                                Text(d.note).font(.footnote).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if !d.current {
                                Button("Sign Out") { ending = d }
                                    .buttonStyle(.borderless)
                                    .accessibilityLabel("Sign out \(d.device)")
                            }
                        }
                    }
                } else if let problem {
                    Text(problem).foregroundStyle(.secondary)
                } else {
                    ProgressView()
                }
            } footer: {
                Text("Where you’re signed in to Ligatures. If you don’t recognize one, sign it out.")
            }
            if devices != nil {
                Section {
                    Button("Sign Out Everywhere", role: .destructive) { confirmAll = true }
                }
            }
        }
        .disabled(busy)
        .navigationTitle("Devices")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .alert("Sign out \(ending?.device ?? "this device")?", isPresented: Binding(get: { ending != nil }, set: { if !$0 { ending = nil } }), presenting: ending) { d in
            Button("Sign Out", role: .destructive) {
                run {
                    try await store.signOut(device: d)
                    await load()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("It will need to sign in with Google again. Reminders stop showing there.")
        }
        .alert("Sign out everywhere?", isPresented: $confirmAll) {
            Button("Sign Out Everywhere", role: .destructive) { run { try await store.signOutEverywhere() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Every browser and iPhone will need to sign in with Google again, including this one. Your contacts and everything else stay as they are.")
        }
    }

    private func load() async {
        do {
            devices = try await store.signedInDevices()
            problem = nil
        } catch is CancellationError {
        } catch {
            if (error as? APIError)?.code == "signed_out" { return store.handle(error) }
            if devices == nil { problem = error.localizedDescription }
        }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        busy = true
        Task {
            do { try await work() } catch { store.handle(error) }
            busy = false
        }
    }
}
