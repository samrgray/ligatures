import AuthenticationServices
import SwiftUI

// Recent email with a contact, fetched live from Gmail each time the card opens. Nothing is
// saved on the server or the iPhone.

struct MailAddress: Codable, Hashable {
    let name: String
    let email: String
    var display: String { name.isEmpty ? email : name }
}

struct MailSummary: Codable, Identifiable, Hashable {
    let id: String
    let accountId: String
    /// "in" from them, "out" from you.
    let direction: String
    let from: MailAddress
    let to: [MailAddress]
    let subject: String
    let snippet: String
    /// Milliseconds since 1970.
    let at: Double
    let unread: Bool
    // For the Messages list: its Gmail thread, and which contacts it’s with.
    var threadId: String? = nil
    var contacts: [String]? = nil

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
    var title: String { subject.isEmpty ? "No subject" : subject }
}

struct MailMessage: Codable, Hashable {
    let from: MailAddress
    let to: [MailAddress]
    let text: String
    /// Earlier messages quoted below the text.
    let quoted: String
    let attachments: [String]
    let replyTo: MailAddress?
    let url: String
}

struct MailPage: Codable {
    let connected: Bool
    let messages: [MailSummary]
    let next: String?
    let errors: [String]
}

struct EmailSection: View {
    let id: String
    let name: String
    let emails: [String]

    @Environment(Store.self) private var store
    @Environment(\.webAuthenticationSession) private var webAuth
    @State private var messages: [MailSummary] = []
    @State private var next: String?
    @State private var shown = 3
    @State private var loading = false
    @State private var loaded = false
    @State private var errors: [String] = []
    @State private var needsConnecting = false
    @State private var opened: MailSummary?
    @State private var writing = false

    private var account: Account? { store.accounts.first { $0.provider == "google" } }
    private var connected: Bool { store.accounts.contains { $0.canReadEmail == true } }

    var body: some View {
        CardSection(title: "Email", note: connected ? "Live from Gmail. Ligatures doesn’t keep a copy." : nil) {
            if !connected {
                Text("See recent email with them here, and reply. Google will ask you to let Ligatures read and send your Gmail.")
                    .font(.app(.subheadline))
                    .foregroundStyle(.secondary)
                    .cardRow(first: true)
                connectButton
            } else {
                ForEach(Array(messages.prefix(shown).enumerated()), id: \.element.id) { i, m in
                    Button { opened = m } label: { row(m) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("email-row")
                        .cardRow(first: i == 0)
                }
                if messages.isEmpty, loading {
                    ProgressView().cardRow(first: true)
                } else if messages.isEmpty, loaded, errors.isEmpty {
                    Text(next == nil ? "No email with them." : "Nothing in the most recent matches.")
                        .font(.app(.subheadline)).foregroundStyle(.secondary).cardRow(first: true)
                }
                ForEach(errors, id: \.self) { e in
                    Text(e).font(.app(.subheadline)).foregroundStyle(.red).cardRow()
                }
                if needsConnecting {
                    connectButton
                } else if !errors.isEmpty, messages.isEmpty {
                    Button("Try Again") { Task { await load() } }
                        .buttonStyle(.plain).foregroundStyle(Color.accentColor).cardRow()
                }
                HStack {
                    Button { writing = true } label: {
                        Label("New Email", systemImage: "plus").font(.app(.body, .medium))
                    }
                    Spacer()
                    if messages.count > shown || next != nil {
                        Button { Task { await more() } } label: {
                            if loading { ProgressView() } else { Text("Show More").font(.app(.body, .medium)) }
                        }
                        .disabled(loading)
                    }
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color.accentColor)
                .cardRow()
            }
        }
        .task(id: "\(id) \(connected) \(emails)") { await load() }
        .sheet(item: $opened) { m in
            EmailMessageView(contactId: id, summary: m) { await load() }
        }
        .sheet(isPresented: $writing) {
            NewEmailView(contactId: id, name: name, emails: emails) { await load() }
        }
    }

    private var connectButton: some View {
        Button("Connect Gmail") { Task { await connect() } }
            .buttonStyle(TactileButtonStyle(compact: true))
            .cardRow()
    }

    private func row(_ m: MailSummary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(m.direction == "out" ? "You" : m.from.display).font(.app(.body, .medium)).lineLimit(1)
                Spacer(minLength: 8)
                Text(Reminder.whenText(m.date)).font(.app(.caption)).foregroundStyle(.secondary)
            }
            Text(m.title).font(.app(.subheadline, m.unread ? .semibold : .regular)).lineLimit(2)
            if !m.snippet.isEmpty {
                Text(m.snippet).font(.app(.subheadline)).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func load() async {
        guard connected else { return }
        loading = true
        defer { loading = false }
        do {
            let page = try await store.emailHistory(id, page: nil)
            messages = page.messages
            next = page.next
            errors = page.errors
            needsConnecting = false
            loaded = true
        } catch is CancellationError {
            return
        } catch {
            show(error)
        }
    }

    private func more() async {
        shown += 10
        guard let cursor = next, messages.count < shown else { return }
        loading = true
        defer { loading = false }
        do {
            let page = try await store.emailHistory(id, page: cursor)
            let have = Set(messages.map(\.id))
            messages = (messages + page.messages.filter { !have.contains($0.id) }).sorted { $0.at > $1.at }
            next = page.next
            errors = page.errors
        } catch is CancellationError {
            return
        } catch {
            show(error)
        }
    }

    /// Shown here rather than as an alert: opening a card shouldn’t interrupt you.
    private func show(_ error: Error) {
        let code = (error as? APIError)?.code
        if code == "signed_out" { return store.handle(error) }
        needsConnecting = code == "gmail_read_scope" || code == "reauth"
        errors = [error.localizedDescription]
    }

    private func connect() async {
        guard let account else { return }
        do {
            let url = try await store.gmailConsentURL(accountId: account.id, read: true)
            let callback = try await webAuth.authenticate(using: url, callbackURLScheme: "ligature", preferredBrowserSession: .ephemeral)
            let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
            if let e = items.first(where: { $0.name == "error" })?.value { store.alert("Gmail Not Connected", e) }
            await store.reloadSession()
            await load()
        } catch let e as ASWebAuthenticationSessionError where e.code == .canceledLogin {
            return
        } catch {
            store.alert("Gmail Not Connected", error.localizedDescription)
        }
    }
}

/// One email in full, with a reply that stays in the same Gmail thread.
struct EmailMessageView: View {
    let contactId: String
    let summary: MailSummary
    let onSent: () async -> Void

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var message: MailMessage?
    @State private var error: String?
    @State private var showQuoted = false
    @State private var reply = ""
    @State private var sending = false
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(summary.title).font(.app(.title3, .semibold))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(summary.direction == "out" ? "You to \(summary.to.map(\.display).joined(separator: ", "))" : summary.from.display)
                            .font(.app(.subheadline, .medium))
                        Text(Reminder.whenText(summary.date)).font(.app(.footnote)).foregroundStyle(.secondary)
                    }
                    if let m = message {
                        Text(Self.linked(m.text.isEmpty ? "No text in this email." : m.text))
                            .font(.app(.body))
                            .textSelection(.enabled)
                        if !m.quoted.isEmpty {
                            Button(showQuoted ? "Hide Earlier Messages" : "Show Earlier Messages") { showQuoted.toggle() }
                                .font(.app(.subheadline, .medium))
                            if showQuoted {
                                Text(Self.linked(m.quoted)).font(.app(.subheadline)).foregroundStyle(.secondary).textSelection(.enabled)
                            }
                        }
                        if !m.attachments.isEmpty {
                            Text("Attached: \(m.attachments.joined(separator: ", ")). Open in Gmail to see \(m.attachments.count == 1 ? "it" : "them").")
                                .font(.app(.footnote)).foregroundStyle(.secondary)
                        }
                    } else if error == nil {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 20)
                    }
                    if let error { Text(error).font(.app(.subheadline)).foregroundStyle(.red) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(24)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) {
                if let to = message?.replyTo { replyBar(to) }
            }
            .background(PaperBackground())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() }.disabled(sending) }
                if let link = message.flatMap({ URL(string: $0.url) }) {
                    ToolbarItem(placement: .primaryAction) { Button("Open in Gmail") { openURL(link) } }
                }
            }
        }
        // So a swipe can’t throw away what you’ve written.
        .interactiveDismissDisabled(sending || !reply.isEmpty)
        .task {
            do { message = try await store.emailMessage(contactId, summary) } catch is CancellationError {} catch { self.error = error.localizedDescription }
        }
    }

    private func replyBar(_ to: MailAddress) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Reply to \(to.name.isEmpty ? to.email : "\(to.name) (\(to.email))")")
                .font(.app(.footnote)).foregroundStyle(.secondary).lineLimit(1)
            HStack(alignment: .bottom, spacing: 10) {
                TextField("Reply", text: $reply, axis: .vertical)
                    .lineLimit(1...8)
                    .font(.app(.body))
                    .focused($typing)
                    .disabled(sending)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(RoundedRectangle(cornerRadius: 20).fill(Theme.card))
                    .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(Theme.line, lineWidth: 0.5))
                    .accessibilityIdentifier("email-reply")
                Button { Task { await send(to) } } label: {
                    if sending { ProgressView() } else { Text("Send") }
                }
                .buttonStyle(TactileButtonStyle(kind: .primary))
                .disabled(sending || reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func send(_ to: MailAddress) async {
        sending = true
        error = nil
        do {
            try await store.replyToEmail(contactId, summary, to: to.email, body: reply)
            reply = ""
            dismiss()
            await onSent()
        } catch {
            self.error = error.localizedDescription
        }
        sending = false
    }

    /// The text with its web addresses tappable.
    static func linked(_ text: String) -> AttributedString {
        var out = AttributedString(text)
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return out }
        for match in detector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let url = match.url, ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? ""),
                  let r = Range(match.range, in: text),
                  let from = AttributedString.Index(r.lowerBound, within: out),
                  let to = AttributedString.Index(r.upperBound, within: out) else { continue }
            out[from..<to].link = url
        }
        return out
    }
}

/// A new email to a contact, sent through Gmail.
struct NewEmailView: View {
    let contactId: String
    let name: String
    let emails: [String]
    let onSent: () async -> Void

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var to = ""
    @State private var subject = ""
    @State private var text = ""
    @State private var sending = false
    @State private var error: String?

    private func blank(_ s: String) -> Bool { s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if emails.count > 1 {
                        Picker("To", selection: $to) { ForEach(emails, id: \.self) { Text($0).tag($0) } }
                    } else {
                        LabeledContent("To", value: emails.first ?? "")
                    }
                    TextField("Subject", text: $subject)
                    TextField("Message", text: $text, axis: .vertical).lineLimit(8...20)
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .font(.app(.body))
            .disabled(sending)
            .scrollContentBackground(.hidden)
            .background(PaperBackground())
            .navigationTitle("New Email")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(sending) }
                ToolbarItem(placement: .confirmationAction) {
                    if sending { ProgressView() } else {
                        Button("Send") { Task { await send() } }.disabled(blank(subject) || blank(text))
                    }
                }
            }
        }
        .interactiveDismissDisabled(sending || !subject.isEmpty || !text.isEmpty)
        .onAppear { if to.isEmpty { to = emails.first ?? "" } }
    }

    private func send() async {
        guard let account = store.accounts.first(where: { $0.canReadEmail == true && $0.canEmail == true }) ?? store.accounts.first(where: { $0.canEmail == true }) else {
            error = "Ligatures doesn’t have permission to send email from your Gmail."
            return
        }
        sending = true
        error = nil
        do {
            try await store.sendEmail(accountId: account.id, group: false, bcc: false, recipients: [(id: contactId, email: to, name: name)], subject: subject, body: text)
            dismiss()
            await onSent()
        } catch {
            self.error = error.localizedDescription
        }
        sending = false
    }
}
