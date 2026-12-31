import AuthenticationServices
import PhotosUI
import QuickLook
import SwiftUI
import WebKit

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
    /// The attachments, in the order they’re asked for by number.
    var files: [MailFile]? = nil
    /// It has a design of its own, beyond the text.
    var formatted: Bool? = nil
    var cc: [MailAddress]? = nil
    /// Who a reply to everyone goes to. Nil if that’s only one person.
    var replyAll: MailReplyAll? = nil
}

struct MailFile: Codable, Hashable {
    let name: String
    let type: String
    let size: Double
}

struct MailReplyAll: Codable, Hashable {
    let to: [MailAddress]
    let cc: [MailAddress]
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
            MailComposeView(draft: MailDraft(contactId: id, to: emails.first.map { [MailAddress(name: name, email: $0)] } ?? [])) { await load() }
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
    @State private var writing: MailDraft?
    @State private var showDesign = false
    @State private var fetching: Int?
    @State private var preview: URL?
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(summary.title).font(.app(.title3, .semibold))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(summary.direction == "out" ? "You to \(summary.to.map(\.display).joined(separator: ", "))" : summary.from.display)
                            .font(.app(.subheadline, .medium))
                        if summary.direction == "in", let cc = message?.cc, !cc.isEmpty {
                            Text("Cc \(cc.map(\.display).joined(separator: ", "))").font(.app(.footnote)).foregroundStyle(.secondary)
                        }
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
                        if m.formatted == true {
                            Button("Show Original Design") { showDesign = true }.font(.app(.subheadline, .medium)).accessibilityIdentifier("email-design")
                        }
                        if let files = m.files, !files.isEmpty {
                            ForEach(Array(files.enumerated()), id: \.offset) { n, f in attachment(f, n) }
                        } else if !m.attachments.isEmpty {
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
                if let m = message { replyBar(m) }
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
        .quickLookPreview($preview)
        .sheet(isPresented: $showDesign) { MailDesignView(contactId: contactId, summary: summary) }
        .sheet(item: $writing) { d in
            MailComposeView(draft: d) {
                reply = ""
                dismiss()
                await onSent()
            }
        }
        .task {
            do { message = try await store.emailMessage(contactId, summary) } catch is CancellationError {} catch { self.error = error.localizedDescription }
        }
    }

    private func attachment(_ f: MailFile, _ n: Int) -> some View {
        Button {
            guard fetching == nil else { return }
            fetching = n
            error = nil
            Task {
                do { preview = try TemporaryFiles.save(try await store.mailFile(contactId, summary, n: n), name: f.name) } catch is CancellationError {} catch { self.error = error.localizedDescription }
                fetching = nil
            }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "paperclip")
                VStack(alignment: .leading, spacing: 1) {
                    Text(f.name.isEmpty ? "File" : f.name).font(.app(.subheadline, .medium)).lineLimit(1)
                    Text(fileSizeText(f.size)).font(.app(.caption)).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                if fetching == n { ProgressView() }
            }
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: 12).fill(Theme.card))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 0.5))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("email-file")
    }

    /// Reply here to one person, or open the menu for everyone, forwarding, Cc and attachments.
    private func replyBar(_ m: MailMessage) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                if let to = m.replyTo {
                    Text("Reply to \(to.name.isEmpty ? to.email : "\(to.name) (\(to.email))")")
                        .font(.app(.footnote)).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 8)
                Menu {
                    if let all = m.replyAll {
                        Button { write(m, to: all.to, cc: all.cc) } label: { Label("Reply All", systemImage: "arrowshape.turn.up.left.2") }
                    }
                    if let to = m.replyTo {
                        Button { write(m, to: [to]) } label: { Label("Add People or Files", systemImage: "paperclip") }
                    }
                    Button { write(m, to: [], forward: true) } label: { Label("Forward", systemImage: "arrowshape.turn.up.right") }
                } label: {
                    Text("More").font(.app(.footnote, .semibold)).frame(minHeight: 28).contentShape(Rectangle())
                }
                .disabled(sending)
                .accessibilityIdentifier("email-more")
            }
            if let to = m.replyTo { quickReply(to) }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func write(_ m: MailMessage, to: [MailAddress], cc: [MailAddress] = [], forward: Bool = false) {
        writing = MailDraft(contactId: contactId, about: summary, forward: forward, to: to, cc: cc, body: reply, originals: forward ? (m.files ?? []).count : 0)
    }

    private func quickReply(_ to: MailAddress) -> some View {
        Group {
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

/// The email the way its sender designed it. Scripts never run, and pictures from other servers,
/// which can tell the sender you’ve opened it, stay off until you ask.
private struct MailDesignView: View {
    let contactId: String
    let summary: MailSummary
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var page: String?
    @State private var images = false
    @State private var error: String?
    @State private var failed: String?

    var body: some View {
        NavigationStack {
            Group {
                if let page {
                    MailPageView(html: page) { failed = $0 }
                        .ignoresSafeArea(edges: .bottom)
                        .overlay { if let failed { Text(failed).font(.app(.subheadline)).foregroundStyle(.red).padding(24).accessibilityIdentifier("email-design-failed") } }
                } else if let error {
                    Text(error).font(.app(.subheadline)).foregroundStyle(.red).padding(24)
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .navigationTitle(summary.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                if !images { ToolbarItem(placement: .primaryAction) { Button("Show Pictures") { images = true } } }
            }
        }
        .task(id: images) {
            do { page = try await store.mailDesign(contactId, summary, images: images) } catch is CancellationError {} catch { self.error = error.localizedDescription }
        }
    }
}

private struct MailPageView: UIViewRepresentable {
    let html: String
    /// Says why it couldn’t be shown.
    let onFail: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFail) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        guard context.coordinator.shown != html else { return }
        context.coordinator.shown = html
        context.coordinator.expecting = true
        view.loadHTMLString(html, baseURL: nil)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var shown: String?
        /// The next page to load is the email itself.
        var expecting = false
        private let onFail: (String) -> Void
        private var restarted = false

        init(_ onFail: @escaping (String) -> Void) { self.onFail = onFail }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { onFail(error.localizedDescription) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { onFail(error.localizedDescription) }

        /// iOS stopped drawing it, to save memory, say. Try once more.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            guard !restarted, let shown else { return onFail("This email’s design couldn’t be shown.") }
            restarted = true
            expecting = true
            webView.loadHTMLString(shown, baseURL: nil)
        }

        /// Only the email itself loads here. Links you tap open outside.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            if action.navigationType == .linkActivated {
                open(action.request.url)
                return decisionHandler(.cancel)
            }
            decisionHandler(expecting ? .allow : .cancel)
            expecting = false
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if action.navigationType == .linkActivated { open(action.request.url) }
            return nil
        }

        private func open(_ url: URL?) {
            guard let url, ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") else { return }
            UIApplication.shared.open(url)
        }
    }
}

/// An email you’re starting: a new one, a reply, or a forward.
struct MailDraft: Identifiable {
    let id = UUID()
    let contactId: String
    /// What it answers or passes on. Nil for a new email.
    var about: MailSummary?
    var forward = false
    var to: [MailAddress] = []
    var cc: [MailAddress] = []
    var body = ""
    /// How many attachments the forwarded email brings along.
    var originals = 0

    var title: String { about == nil ? "New Email" : forward ? "Forward" : cc.isEmpty && to.count < 2 ? "Reply" : "Reply All" }
}

/// Everything about an email you’re writing, sent through Gmail to exactly the addresses shown.
struct MailComposeView: View {
    let draft: MailDraft
    let onSent: () async -> Void

    private enum Field: Hashable { case to, cc, bcc, subject, body }
    private static let most = 18 * 1024 * 1024

    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focus: Field?
    @State private var to = ""
    @State private var cc = ""
    @State private var bcc = ""
    @State private var subject = ""
    @State private var text = ""
    @State private var files: [FileDraft] = []
    @State private var started = false
    @State private var sending = false
    @State private var error: String?
    @State private var pickingFile = false
    @State private var pickingPhoto = false
    @State private var photo: PhotosPickerItem?

    private func blank(_ s: String) -> Bool { s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var ready: Bool { !blank(to) && (draft.about != nil || !blank(subject)) && (!blank(text) || !files.isEmpty || draft.forward) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    address("To", $to, .to)
                    address("Cc", $cc, .cc)
                    address("Bcc", $bcc, .bcc)
                }
                Section {
                    if draft.about == nil {
                        TextField("Subject", text: $subject).focused($focus, equals: .subject).accessibilityIdentifier("mail-subject")
                    }
                    TextField("Message", text: $text, axis: .vertical).lineLimit(8...20).focused($focus, equals: .body).accessibilityIdentifier("mail-body")
                } footer: {
                    if draft.forward {
                        Text("The original goes below what you write\(draft.originals == 0 ? "" : draft.originals == 1 ? ", with its attachment" : ", with its \(draft.originals) attachments").")
                    }
                }
                Section {
                    ForEach(files) { f in
                        HStack {
                            Label(f.name, systemImage: "paperclip").lineLimit(1)
                            Spacer()
                            Text(fileSizeText(Double(f.data.count))).foregroundStyle(.secondary)
                            Button { files.removeAll { $0.id == f.id } } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Remove \(f.name)")
                        }
                    }
                    Menu("Attach…") {
                        Button { pickingPhoto = true } label: { Label("Photo", systemImage: "photo") }
                        Button { pickingFile = true } label: { Label("File", systemImage: "folder") }
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .font(.app(.body))
            .disabled(sending)
            .scrollContentBackground(.hidden)
            .background(PaperBackground())
            .navigationTitle(draft.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(sending) }
                ToolbarItem(placement: .confirmationAction) {
                    if sending { ProgressView() } else { Button("Send") { Task { await send() } }.disabled(!ready) }
                }
            }
        }
        .interactiveDismissDisabled(sending || !blank(text) || !blank(subject) || !files.isEmpty)
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task {
                do {
                    guard let raw = try await item.loadTransferable(type: Data.self) else { throw FileDraft.problem("That photo can’t be opened here.") }
                    let p = try ChatPhotoDraft(raw)
                    add(FileDraft(kind: .file, name: p.type == "image/gif" ? "Photo.gif" : "Photo.jpg", type: p.type, data: p.data))
                } catch { self.error = error.localizedDescription }
            }
        }
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            do { for url in try result.get() { add(try FileDraft(url, most: Self.most)) } } catch { self.error = error.localizedDescription }
        }
        .onAppear {
            guard !started else { return }
            started = true
            to = draft.to.map(Self.written).joined(separator: ", ")
            cc = draft.cc.map(Self.written).joined(separator: ", ")
            text = draft.body
            focus = draft.to.isEmpty ? .to : draft.about == nil ? .subject : .body
        }
    }

    /// A row of addresses, with people from your contacts to pick as you type.
    @ViewBuilder
    private func address(_ label: String, _ value: Binding<String>, _ field: Field) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(.secondary).frame(width: 36, alignment: .leading)
            TextField(label, text: value, prompt: Text(field == .to ? "Names or addresses" : ""), axis: .vertical)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focus, equals: field)
                .accessibilityIdentifier("mail-\(label.lowercased())")
        }
        if focus == field {
            ForEach(suggestions(value.wrappedValue)) { c in
                Button {
                    let before = value.wrappedValue.split(separator: ",", omittingEmptySubsequences: false).dropLast().map { $0.trimmingCharacters(in: .whitespaces) }
                    value.wrappedValue = (before + [Self.written(MailAddress(name: c.displayName, email: c.email))]).joined(separator: ", ") + ", "
                } label: {
                    HStack {
                        Text(c.displayName.isEmpty ? c.email : c.displayName)
                        Spacer(minLength: 8)
                        Text(c.email).foregroundStyle(.secondary).lineLimit(1)
                    }
                    .font(.app(.subheadline))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func suggestions(_ value: String) -> [ContactRow] {
        let last = (value.split(separator: ",", omittingEmptySubsequences: false).last ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        guard last.count > 1, !last.contains("<") else { return [] }
        let words = last.split(separator: " ")
        return Array(store.contacts.lazy.filter { c in !c.email.isEmpty && c.email.lowercased() != last && words.allSatisfy { c.search.contains($0) } }.prefix(4))
    }

    /// “Name <address>”, without anything in the name that would split it.
    private static func written(_ a: MailAddress) -> String {
        let name = a.name.components(separatedBy: CharacterSet(charactersIn: ",;<>\"")).joined(separator: " ").split(separator: " ").joined(separator: " ")
        return name.isEmpty ? a.email : "\(name) <\(a.email)>"
    }

    private static func read(_ value: String) throws -> [MailAddress] {
        try value.components(separatedBy: CharacterSet(charactersIn: ",;\n")).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.map { one in
            var name = ""
            var email = one
            if let open = one.lastIndex(of: "<"), one.hasSuffix(">") {
                name = one[..<open].trimmingCharacters(in: .whitespaces)
                email = String(one[one.index(after: open)...].dropLast()).trimmingCharacters(in: .whitespaces)
            }
            guard email.range(of: #"^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$"#, options: .regularExpression) != nil else {
                throw FileDraft.problem("“\(one)” isn’t an email address.")
            }
            return MailAddress(name: name, email: email)
        }
    }

    private func add(_ f: FileDraft) {
        guard files.reduce(f.data.count, { $0 + $1.data.count }) <= Self.most else {
            error = "Attachments can be at most 18 MB together."
            return
        }
        error = nil
        files.append(f)
    }

    private func send() async {
        // A reply goes from the account that got the email.
        let account = draft.about?.accountId ?? (store.accounts.first(where: { $0.canReadEmail == true && $0.canEmail == true }) ?? store.accounts.first(where: { $0.canEmail == true }))?.id
        guard let account else {
            error = "Ligatures doesn’t have permission to send email from your Gmail."
            return
        }
        error = nil
        do {
            let people = (to: try Self.read(to), cc: try Self.read(cc), bcc: try Self.read(bcc))
            sending = true
            try await store.sendMail(draft.contactId, accountId: account, about: draft.about, forward: draft.forward, to: people.to, cc: people.cc, bcc: people.bcc,
                                     subject: subject, body: text, files: files)
            dismiss()
            await onSent()
        } catch {
            self.error = error.localizedDescription
        }
        sending = false
    }
}
