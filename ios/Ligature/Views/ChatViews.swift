import PhotosUI
import QuickLook
import SwiftUI

// Recent Signal, iMessage and text messages with a contact, and sending from here. The models are
// in Chats.swift.

/// The latest messages, in a card’s Messages tab. Tap for the whole conversation.
struct ChatSection: View {
    let id: String
    let name: String

    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var model: ChatModel?
    @State private var open = false
    @State private var group: ChatGroup?

    var body: some View {
        CardSection(note: "Signal, iMessage and texts, live from your Mac. Ligatures doesn’t keep a copy.", line: false) {
            if let model {
                let recent = Array(model.shown.suffix(8))
                if !recent.isEmpty {
                    Button { open = true } label: {
                        ChatBubbles(messages: recent, contactId: id)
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
            let m = store.chatModel(id)
            model = m
            // New messages turn up while you’re looking.
            while phase == .active, !Task.isCancelled {
                await m.poll()
                try? await Task.sleep(for: .seconds(3))
            }
        }
        .sheet(isPresented: $open) {
            if let model { ChatView(model: model, name: name) }
        }
        .sheet(item: $group) { ChatView(model: store.chatModel(id, group: $0), name: $0.title) }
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
            Text("\(who): \(m.summary)")
                .font(.app(.subheadline)).foregroundStyle(.secondary).lineLimit(2)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// A conversation in a sheet of its own, from a contact’s card.
struct ChatView: View {
    let model: ChatModel
    let name: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ChatScreen(model: model, name: name)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() }.disabled(model.sending) }
                }
        }
        .interactiveDismissDisabled(model.sending)
    }
}

/// The conversation, with a box to write in. Hold a message for what you can do with it.
struct ChatScreen: View {
    @Bindable var model: ChatModel
    let name: String
    /// A message to go to, from a search.
    var find: String?

    @Environment(\.scenePhase) private var phase
    @FocusState private var typing: Bool
    @State private var pickerItem: PhotosPickerItem?
    @State private var pickingPhoto = false
    @State private var pickingFile = false
    @State private var addingPhoto = false
    @State private var unsending: ChatMessage?
    @State private var recorder = VoiceRecorder()
    @State private var preview: URL?

    var body: some View {
        ScrollViewReader { proxy in
            scroll
                .task(id: find) {
                    guard let find else { return model.forgetFound() }
                    let there = await model.goTo(find)
                    guard !Task.isCancelled else { return }
                    if there {
                        try? await Task.sleep(for: .milliseconds(300)) // so it’s drawn
                        withAnimation(.snappy) { proxy.scrollTo(find, anchor: .center) }
                    } else if model.error == nil {
                        model.sendError = "That message is further back than Ligatures can go."
                    }
                }
        }
        .quickLookPreview($preview)
    }

    private var scroll: some View {
        ScrollView {
            VStack(spacing: 14) {
                if model.next != nil {
                    Button { Task { await model.older() } } label: {
                        if model.loadingOlder { ProgressView() } else { Text("Show Earlier").font(.app(.subheadline, .medium)) }
                    }
                    .disabled(model.loadingOlder)
                }
                if model.shown.isEmpty {
                    if model.loaded {
                        Text(model.group == nil ? "No recent messages with them." : "No recent messages.").font(.app(.subheadline)).foregroundStyle(.secondary)
                    } else if model.error == nil {
                        ProgressView().padding(.vertical, 20)
                    }
                }
                ChatBubbles(messages: model.shown, contactId: model.contactId, actions: ChatActions(
                    react: { m, e in Task { await model.react(m, e) } },
                    reply: { m in
                        model.startReply(m)
                        typing = true
                    },
                    edit: { m in
                        model.startEditing(m)
                        typing = true
                    },
                    unsend: { unsending = $0 },
                    open: { preview = $0 }
                ), found: model.found)
                if !model.typists.isEmpty {
                    Text("Typing on \(model.typists.map { $0 == "signal" ? "Signal" : "iMessage" }.joined(separator: " and "))…")
                        .font(.app(.footnote)).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 4)
                }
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
        .task(id: phase == .active) {
            while phase == .active, !Task.isCancelled {
                await model.poll()
                await model.typingTick()
                try? await Task.sleep(for: .seconds(3))
            }
        }
        .onChange(of: model.text) { Task { await model.wrote() } }
        .onDisappear {
            recorder.cancel()
            VoicePlayer.shared.stop()
            Task { await model.stoppedTyping() }
        }
        .photosPicker(isPresented: $pickingPhoto, selection: $pickerItem, matching: .any(of: [.images, .videos]))
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.item]) { result in
            model.addFile { try FileDraft(try result.get()) }
        }
        .onChange(of: pickerItem) { _, item in
            guard let item else { return }
            pickerItem = nil
            addingPhoto = true
            Task {
                if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
                    let movie = try? await item.loadTransferable(type: PickedMovie.self)
                    model.addFile {
                        guard let movie else { throw FileDraft.problem("That video can’t be opened here.") }
                        defer { try? FileManager.default.removeItem(at: movie.url) }
                        return try FileDraft(movie.url, kind: .video)
                    }
                } else if let data = try? await item.loadTransferable(type: Data.self) {
                    model.addPhoto(data)
                } else {
                    model.sendError = "That photo can’t be opened here."
                }
                addingPhoto = false
            }
        }
        .confirmationDialog("Unsend this message?", isPresented: Binding(get: { unsending != nil }, set: { if !$0 { unsending = nil } }),
                            titleVisibility: .visible, presenting: unsending) { m in
            Button("Unsend", role: .destructive) { Task { await model.unsend(m) } }
        } message: { _ in
            Text("It’s removed for everyone, on phones that support it. They may already have seen it.")
        }
    }

    private var bar: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let e = model.sendError ?? recorder.problem ?? model.error {
                Text(e).font(.app(.footnote)).foregroundStyle(.red)
            }
            if model.sendsTo != nil {
                HStack(spacing: 8) {
                if model.group != nil {
                    Text("Goes to everyone in the group").font(.app(.footnote)).foregroundStyle(.secondary)
                } else if let target = model.target {
                    if model.targets.count > 1 {
                        Picker("Send with", selection: Binding(get: { target.id }, set: { model.pick($0) })) {
                            ForEach(model.targets) { Text(label($0)).tag($0.id) }
                        }
                        .pickerStyle(.menu)
                        .labelsHidden()
                        .font(.app(.footnote))
                        .disabled(model.sending || model.editing != nil)
                        .accessibilityIdentifier("chat-target")
                    } else {
                        Text(label(target)).font(.app(.footnote)).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
                if let timer = model.timer { timerMenu(timer) }
                }
                if model.editing != nil {
                    about("Editing your message", nil, cancel: "Stop editing") { model.stopEditing() }
                } else if let r = model.replying {
                    about(r.mine ? "Replying to yourself" : "Replying to \((r.sender ?? "").isEmpty ? name : r.sender!)", r.summary, cancel: "Don’t reply to it") { model.stopReply() }
                }
                if let photo = model.photo, model.editing == nil {
                    Image(uiImage: photo.image)
                        .resizable().scaledToFill()
                        .frame(width: 84, height: 84)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                        .accessibilityLabel("Photo to send")
                        .overlay(alignment: .topTrailing) {
                            Button { model.photo = nil } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.system(size: 22))
                                    .symbolRenderingMode(.palette)
                                    .foregroundStyle(Theme.card, Theme.ink)
                                    .padding(4)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(model.sending)
                            .accessibilityLabel("Remove photo")
                        }
                }
                if let file = model.file, model.editing == nil { attached(file) }
                if recorder.recording {
                    recording
                } else {
                HStack(alignment: .bottom, spacing: 10) {
                    if model.editing == nil {
                        Menu {
                            Button { pickingPhoto = true } label: { Label("Photo or Video", systemImage: "photo") }
                            Button { pickingFile = true } label: { Label("File", systemImage: "folder") }
                        } label: {
                            Group {
                                if addingPhoto { ProgressView() } else { Image(systemName: "plus").font(.system(size: 20, weight: .medium)) }
                            }
                            .frame(width: 36, height: 44)
                            .contentShape(Rectangle())
                        }
                        .disabled(model.sending || addingPhoto)
                        .accessibilityLabel("Add a photo or file")
                        .accessibilityIdentifier("chat-add")
                    }
                    TextField(model.group == nil ? "Message" : "Message \(name)", text: $model.text, axis: .vertical)
                        .lineLimit(1...8)
                        .font(.app(.body))
                        .focused($typing)
                        .disabled(model.sending)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(RoundedRectangle(cornerRadius: 20).fill(Theme.card))
                        .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(Theme.line, lineWidth: 0.5))
                        .accessibilityIdentifier("chat-text")
                    if model.text.isEmpty, !model.hasAttachment, model.editing == nil, !model.sending, !addingPhoto {
                        Button { record() } label: {
                            Image(systemName: "mic").font(.system(size: 20)).frame(width: 40, height: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(Color.accentColor)
                        .accessibilityLabel("Record a voice message")
                        .accessibilityIdentifier("chat-record")
                    } else {
                        Button { Task { await model.send() } } label: {
                            if model.sending { ProgressView() } else { Text(model.editing == nil ? "Send" : "Save") }
                        }
                        .buttonStyle(TactileButtonStyle(kind: .primary))
                        .disabled(!model.canSend || addingPhoto)
                    }
                }
                }
            } else if model.group != nil || model.only != nil, model.loaded {
                Text(model.group == nil ? "You can only read this conversation here." : "You can only read this group here.").font(.app(.footnote)).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func record() {
        typing = false
        Task { await recorder.start { take($0) } }
    }

    private func take(_ made: FileDraft?) {
        guard let made else { return }
        model.addFile { made }
    }

    /// While you’re recording a voice message. You can listen before sending it.
    private var recording: some View {
        HStack(spacing: 12) {
            Image(systemName: "mic.fill").foregroundStyle(Theme.no).symbolEffect(.pulse, options: .repeating)
            Text(clockText(recorder.elapsed)).font(.app(.body, .medium)).monospacedDigit()
            Spacer()
            Button("Cancel") { recorder.cancel() }.buttonStyle(TactileButtonStyle())
            Button("Stop") { take(recorder.stop()) }.buttonStyle(TactileButtonStyle(kind: .primary))
        }
    }

    /// A voice message, video or file ready to send.
    private func attached(_ f: FileDraft) -> some View {
        HStack(spacing: 10) {
            if f.kind == .voice {
                let on = VoicePlayer.shared.playing == f.id
                Button {
                    do { try VoicePlayer.shared.toggle(f.id, f.data) } catch { model.sendError = "That can’t be played here." }
                } label: {
                    Label(on ? clockText(VoicePlayer.shared.elapsed) : "Voice message · \(clockText(f.duration))", systemImage: on ? "stop.fill" : "play.fill")
                        .font(.app(.subheadline, .medium)).monospacedDigit()
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color.accentColor)
            } else {
                Label(f.name, systemImage: f.kind == .video ? "video" : "doc").font(.app(.subheadline, .medium)).lineLimit(1)
                Text(fileSizeText(Double(f.data.count))).font(.app(.footnote)).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Button {
                VoicePlayer.shared.stop()
                model.file = nil
            } label: {
                Image(systemName: "xmark").font(.system(size: 13, weight: .semibold)).frame(width: 32, height: 32).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(model.sending)
            .accessibilityLabel("Remove it")
        }
    }

    /// Disappearing messages, where the service has them.
    private func timerMenu(_ t: ChatTimer) -> some View {
        Menu {
            Picker("Disappearing Messages", selection: Binding(get: { t.expires }, set: { s in Task { await model.setTimer(s) } })) {
                ForEach(t.choices) { Text($0.label).tag($0.seconds) }
            }
            .pickerStyle(.inline)
        } label: {
            Label(t.expires == 0 ? "" : t.label, systemImage: "timer")
                .labelStyle(TimerLabel(on: t.expires != 0))
                .frame(minWidth: 32, minHeight: 28)
                .contentShape(Rectangle())
        }
        .disabled(model.settingTimer || model.sending)
        .accessibilityLabel("Disappearing messages, \(t.label)")
        .accessibilityIdentifier("chat-timer")
    }

    /// What the next message answers or changes, and a way out.
    private func about(_ title: String, _ text: String?, cancel: String, _ stop: @escaping () -> Void) -> some View {
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 1.5).fill(Theme.brand).frame(width: 3)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.app(.footnote, .semibold))
                if let text { Text(text).font(.app(.footnote)).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer(minLength: 0)
            Button(action: stop) {
                Image(systemName: "xmark").font(.system(size: 13, weight: .semibold))
                    .frame(width: 32, height: 32).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(model.sending)
            .accessibilityLabel(cancel)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func label(_ t: ChatTarget) -> String {
        let same = model.targets.filter { $0.service == t.service }.count
        return same > 1 ? "\(chatServiceName(t.service)), \(t.address)" : chatServiceName(t.service)
    }
}

private struct TimerLabel: LabelStyle {
    let on: Bool

    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) {
            configuration.icon
            if on { configuration.title }
        }
        .font(.app(.footnote))
        .foregroundStyle(on ? Color.accentColor : Color.secondary)
    }
}

/// What holding a message offers.
struct ChatActions {
    let react: (ChatMessage, String) -> Void
    let reply: (ChatMessage) -> Void
    let edit: (ChatMessage) -> Void
    let unsend: (ChatMessage) -> Void
    /// Shows a file that’s been fetched.
    let open: (URL) -> Void
}

/// Messages as bubbles, oldest first, with the day and service above each run.
struct ChatBubbles: View {
    let messages: [ChatMessage]
    let contactId: String
    /// Nil on the card, where a tap anywhere opens the conversation.
    var actions: ChatActions?
    /// The one a search found.
    var found: String?

    @State private var reacting: String?
    @State private var viewing: ChatPhotoTarget?

    var body: some View {
        // Only the latest one they’ve read says so, as in Messages.
        let read = messages.last { $0.mine && $0.seen == true }?.id
        VStack(spacing: 3) {
            ForEach(Array(messages.enumerated()), id: \.element.id) { i, m in
                let before = i > 0 ? messages[i - 1] : nil
                let after = i + 1 < messages.count ? messages[i + 1] : nil
                VStack(spacing: 3) {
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
                    line(m)
                    if endsRun(m, before: after) || m.id == read || m.edited == true {
                        Text(note(m, read: m.id == read))
                            .font(.app(.caption))
                            .foregroundStyle(m.status == "failed" ? Color.red : Color.secondary)
                            .frame(maxWidth: .infinity, alignment: m.mine ? .trailing : .leading)
                            .padding(.horizontal, 4).padding(.bottom, 5)
                    }
                }
            }
        }
        .fullScreenCover(item: $viewing) { ChatPhotoViewer(target: $0) }
    }

    private func note(_ m: ChatMessage, read: Bool) -> String {
        if m.status == "failed" { return "Not sent" }
        if m.status == "sending" { return "Sending…" }
        return [m.date.formatted(date: .omitted, time: .shortened), m.edited == true ? "Edited" : "", read ? "Read" : ""]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func startsRun(_ m: ChatMessage, after before: ChatMessage?) -> Bool {
        guard let before else { return true }
        return before.service != m.service || !Calendar.current.isDate(before.date, inSameDayAs: m.date)
    }

    private func endsRun(_ m: ChatMessage, before after: ChatMessage?) -> Bool {
        guard let after, m.status != "failed", m.status != "sending" else { return true }
        return after.direction != m.direction || after.service != m.service || after.sender != m.sender || after.at - m.at > 600_000
    }

    private func line(_ m: ChatMessage) -> some View {
        VStack(alignment: m.mine ? .trailing : .leading, spacing: 3) {
            if let actions {
                bubble(m)
                    .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 16))
                    .contextMenu { menu(m, actions) }
                    .onTapGesture(count: 2) { if m.canReact { reacting = m.id } }
                    .popover(isPresented: Binding(get: { reacting == m.id }, set: { if !$0, reacting == m.id { reacting = nil } })) {
                        ReactionPicker(message: m) { emoji in
                            reacting = nil
                            actions.react(m, emoji)
                        }
                        .presentationCompactAdaptation(.popover)
                    }
            } else {
                bubble(m)
            }
            if let all = m.reactions, !all.isEmpty { reactions(all, m) }
        }
        .padding(m.mine ? .leading : .trailing, 48)
        .frame(maxWidth: .infinity, alignment: m.mine ? .trailing : .leading)
    }

    @ViewBuilder
    private func menu(_ m: ChatMessage, _ actions: ChatActions) -> some View {
        if m.canReact {
            // After the menu has closed, or the reactions wouldn’t open.
            Button { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { reacting = m.id } } label: { Label("React…", systemImage: "face.smiling") }
        }
        if m.canReply { Button { actions.reply(m) } label: { Label("Reply", systemImage: "arrowshape.turn.up.left") } }
        if !m.text.isEmpty { Button { UIPasteboard.general.string = m.text } label: { Label("Copy", systemImage: "doc.on.doc") } }
        if m.canEdit { Button { actions.edit(m) } label: { Label("Edit", systemImage: "pencil") } }
        if m.canUnsend { Button(role: .destructive) { actions.unsend(m) } label: { Label("Unsend…", systemImage: "arrow.uturn.backward") } }
    }

    private func bubble(_ m: ChatMessage) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let r = m.reply {
                HStack(alignment: .top, spacing: 7) {
                    RoundedRectangle(cornerRadius: 1).fill(Color.secondary).frame(width: 2)
                    VStack(alignment: .leading, spacing: 1) {
                        let who = r.mine == true ? "You" : r.sender ?? ""
                        if !who.isEmpty { Text(who).font(.app(.caption, .semibold)) }
                        Text(r.text.isEmpty ? "An earlier message" : r.text).font(.app(.footnote)).lineLimit(2)
                    }
                    .foregroundStyle(.secondary)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(m.photos ?? [], id: \.self) { n in
                let target = ChatPhotoTarget(contactId: contactId, message: m.id, n: n)
                ChatPhotoView(target: target, open: actions == nil ? nil : { viewing = target })
            }
            ForEach(m.files ?? [], id: \.n) { f in
                ChatFileView(contactId: contactId, message: m.id, file: f, open: actions?.open)
            }
            if !m.text.isEmpty {
                Text(actions != nil ? EmailMessageView.linked(m.text) : AttributedString(m.text))
                    .font(.app(.body))
                    .lineLimit(actions != nil ? nil : 4)
            }
            if !m.otherAttached.isEmpty {
                Text(m.otherAttached).font(.app(.body)).italic().foregroundStyle(.secondary)
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 16).fill(m.mine ? Theme.chatMine : Theme.chatTheirs))
        .overlay { if m.id == found { RoundedRectangle(cornerRadius: 16).strokeBorder(Color.accentColor, lineWidth: 2) } }
        .accessibilityElement(children: actions != nil && m.files?.isEmpty == false ? .contain : .combine)
        .accessibilityLabel("\(m.who): \([m.text, m.attached].filter { !$0.isEmpty }.joined(separator: ", "))")
        .accessibilityIdentifier("chat-bubble")
    }

    private func reactions(_ all: [ChatReaction], _ m: ChatMessage) -> some View {
        HStack(spacing: 4) {
            ForEach(all, id: \.emoji) { r in
                let chip = Text(r.count > 1 ? "\(r.emoji) \(r.count)" : r.emoji)
                    .font(.app(.footnote))
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Capsule().fill(r.mine ? Theme.chatMine : Theme.card))
                    .overlay(Capsule().strokeBorder(r.mine ? Color.accentColor : Theme.line, lineWidth: r.mine ? 1 : 0.5))
                    .accessibilityLabel("\(r.emoji), \(r.count)\(r.mine ? ", including you" : "")")
                if let actions, m.canReact, r.mine || m.can?.emoji?.contains(r.emoji) ?? true {
                    Button { actions.react(m, r.emoji) } label: { chip }
                        .buttonStyle(.plain)
                        .accessibilityHint(r.mine ? "Removes your reaction" : "Reacts the same way")
                } else {
                    chip
                }
            }
        }
    }

    private func day(_ d: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(d) { return "Today" }
        if cal.isDateInYesterday(d) { return "Yesterday" }
        let sameYear = cal.component(.year, from: d) == cal.component(.year, from: .now)
        return sameYear ? d.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()) : d.formatted(.dateTime.month(.abbreviated).day().year())
    }
}

/// The usual reactions in a row, and any other emoji where the service allows it.
private struct ReactionPicker: View {
    let message: ChatMessage
    let pick: (String) -> Void
    @State private var other = ""

    private static let usual = ["❤️", "👍", "👎", "😂", "😮", "😢", "‼️", "❓"]

    var body: some View {
        let allowed = message.can?.emoji
        let mine = Set((message.reactions ?? []).filter(\.mine).map(\.emoji))
        VStack(spacing: 8) {
            HStack(spacing: 0) {
                ForEach(Self.usual.filter { allowed?.contains($0) ?? true }, id: \.self) { e in
                    Button { pick(e) } label: {
                        Text(e).font(.system(size: 25))
                            .frame(width: 38, height: 40)
                            .background(Circle().fill(mine.contains(e) ? Theme.chatMine : Color.clear))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(mine.contains(e) ? .isSelected : [])
                }
            }
            if allowed == nil {
                TextField("Another emoji", text: $other)
                    .font(.app(.body))
                    .multilineTextAlignment(.center)
                    .autocorrectionDisabled()
                    .onChange(of: other) { _, now in
                        guard let c = now.last else { return }
                        // Letters and digits aren’t reactions.
                        if c.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || $0.value == 0xFE0F }) { pick(String(c)) } else { other = "" }
                    }
            }
        }
        .padding(12)
    }
}

/// One photo in one message.
struct ChatPhotoTarget: Identifiable, Hashable {
    let contactId: String
    let message: String
    let n: Int
    var id: String { "\(message) \(n)" }
}

private struct ChatPhotoView: View {
    let target: ChatPhotoTarget
    let open: (() -> Void)?

    @Environment(Store.self) private var store
    @State private var image: UIImage?
    @State private var missing: String?

    var body: some View {
        Group {
            if let image {
                let picture = Image(uiImage: image)
                    .resizable().scaledToFit()
                    .frame(maxWidth: 240, maxHeight: 300)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                if let open {
                    picture.onTapGesture(perform: open).accessibilityAddTraits(.isButton)
                } else {
                    picture
                }
            } else {
                if let missing {
                    Text("Photo didn’t load. \(missing)")
                        .font(.app(.footnote)).foregroundStyle(.secondary)
                        .padding(10).frame(maxWidth: 240, alignment: .leading)
                        .background(Theme.line, in: RoundedRectangle(cornerRadius: 10))
                } else {
                    RoundedRectangle(cornerRadius: 10).fill(Theme.line)
                        .frame(width: 180, height: 130)
                        .overlay { ProgressView() }
                }
            }
        }
        .task(id: target) {
            image = store.chatPhotos.object(forKey: target.id as NSString)
            while image == nil, missing == nil, !Task.isCancelled {
                do {
                    image = try await store.chatPhoto(target)
                } catch let e as APIError where ["gone", "no_photo"].contains(e.code ?? "") {
                    missing = e.message
                } catch {
                    // Try again later if the Mac was out of reach.
                    try? await Task.sleep(for: .seconds(60))
                }
            }
        }
    }
}

/// A voice message that plays in place, or a video or file that opens. Fetched from the Mac when you ask.
private struct ChatFileView: View {
    let contactId: String
    let message: String
    let file: ChatFile
    /// Nil on the card, where a tap anywhere opens the conversation.
    let open: ((URL) -> Void)?

    @Environment(Store.self) private var store
    @State private var data: Data?
    @State private var loading = false
    @State private var problem: String?

    private var id: String { "\(message) \(file.n)" }

    var body: some View {
        if open == nil {
            label.foregroundStyle(.secondary)
        } else {
            Button { Task { await tap() } } label: { label.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .foregroundStyle(Color.accentColor)
                .disabled(loading)
                .accessibilityIdentifier("chat-file")
        }
    }

    private var label: some View {
        let on = VoicePlayer.shared.playing == id
        let icon = on ? "stop.fill" : file.isSound || file.kind == "video" ? "play.fill" : "doc"
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                if loading { ProgressView().frame(width: 18) } else { Image(systemName: icon).frame(width: 18) }
                Text(on ? clockText(VoicePlayer.shared.elapsed) : [file.title, file.detail].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.app(.body, .medium)).monospacedDigit()
            }
            if let problem { Text(problem).font(.app(.footnote)).foregroundStyle(.red) }
        }
        .padding(.vertical, 2)
    }

    private func tap() async {
        problem = nil
        do {
            let bytes: Data
            if let data {
                bytes = data
            } else {
                loading = true
                defer { loading = false }
                bytes = try await store.chatFile(contactId, message: message, file)
                data = bytes
            }
            if file.isSound {
                do { return try VoicePlayer.shared.toggle(id, bytes) } catch {} // one that can’t play here may still open
            }
            let name = file.kind == "video" ? "Video.mp4" : file.isSound ? "Audio.m4a" : file.title
            open?(try TemporaryFiles.save(bytes, name: name))
        } catch is CancellationError {
        } catch {
            problem = error.localizedDescription
        }
    }
}

private struct ChatPhotoViewer: View {
    let target: ChatPhotoTarget
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var zoom: CGFloat = 1
    @GestureState private var pinch: CGFloat = 1

    var body: some View {
        let image = store.chatPhotos.object(forKey: target.id as NSString)
        NavigationStack {
            GeometryReader { geo in
                ScrollView([.horizontal, .vertical]) {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFit()
                            .frame(width: geo.size.width * zoom * pinch, height: geo.size.height * zoom * pinch)
                    }
                }
                .scrollBounceBehavior(.basedOnSize, axes: [.horizontal, .vertical])
                .gesture(MagnifyGesture()
                    .updating($pinch) { v, state, _ in state = max(1 / zoom, v.magnification) }
                    .onEnded { zoom = min(5, max(1, zoom * $0.magnification)) })
                .onTapGesture(count: 2) { withAnimation(.snappy) { zoom = zoom > 1 ? 1 : 2.5 } }
            }
            .background(Color.black.ignoresSafeArea())
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                if let image {
                    ToolbarItem(placement: .primaryAction) {
                        ShareLink(item: Image(uiImage: image), preview: SharePreview("Photo", image: Image(uiImage: image)))
                    }
                }
            }
            .toolbarColorScheme(.dark, for: .navigationBar)
        }
    }
}
