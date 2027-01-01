import SwiftUI

struct ContactDetailView: View {
    let id: String
    /// False for the cards beside the one you’re looking at: they don’t add toolbar buttons.
    var active = true
    /// Closes the card (back to the list). The carousel passes its own, since a card inside it
    /// can’t reliably dismiss the screen.
    var onClose: (() -> Void)? = nil
    /// For people shown together: everyone in the entry, who’s shown, and how to switch.
    var members: [ContactRow] = []
    var chosen: String? = nil
    var onChoose: ((String) -> Void)? = nil
    /// In a card that runs to the top of the screen: the status bar’s height, kept clear above its contents.
    var topInset: CGFloat = 0
    /// Shown as a card over the list, running to the top of the screen.
    var inCard = false
    @Environment(Store.self) private var store
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    @State private var editing = false
    @State private var pickingLists = false
    @State private var showPhoto = false
    /// The photo zooms out of its place on the card when you open it, and back when you close it with the button.
    @Namespace private var photoZoom
    @State private var editingRelationship: RelationshipEditTarget?
    @State private var editingReminder: ReminderEditTarget?

    private var row: ContactRow? { store.row(id) }
    private var archived: ContactDetail.Archived? { detail?.archived }
    @State private var confirmForget = false
    @State private var confirmUnmerge = false
    @State private var confirmUndo = false
    @State private var working = false
    private var detail: ContactDetail? { store.details[id] }
    @State private var pastOpen = false
    /// Which of their addresses the header’s map shows.
    @State private var placeKey: String?
    /// Where the photo and name sit in the card, for the map behind them.
    @State private var heroFrame: CGRect = .zero
    /// The middle of their photo: the place on the map is level with it.
    @State private var photoMidY: CGFloat = 0
    @State private var showPlaceMap = false
    private enum Tab { case details, messages }
    @State private var tab = Tab.details
    @State private var kind = InboxModel.Kind.chats

    /// What the Messages tab can show: messages, emails, both, or neither (so no tabs).
    private var kinds: [InboxModel.Kind] {
        guard let d = detail, d.archived == nil else { return [] }
        var kinds: [InboxModel.Kind] = []
        if store.macMessages == "on", !d.card.phones.isEmpty || !d.card.emails.isEmpty { kinds.append(.chats) }
        if !d.card.emails.isEmpty, store.accounts.contains(where: { $0.provider == "google" }) { kinds.append(.mail) }
        return kinds
    }

    /// Details, and messages and emails. The line under them is the next section’s own.
    private var tabs: some View {
        HStack(spacing: 22) {
            tabButton(.details, "Details")
            tabButton(.messages, "Messages")
            Spacer(minLength: 0)
        }
        .padding(.bottom, -22)
    }

    private func tabButton(_ t: Tab, _ name: String) -> some View {
        let on = tab == t
        return Button { tab = t } label: {
            Text(name)
                .font(.app(.body, on ? .semibold : .medium))
                .foregroundStyle(on ? Theme.ink : Color.secondary)
                .frame(minHeight: 44)
                .overlay(alignment: .bottom) { Rectangle().fill(on ? Theme.ink : Color.clear).frame(height: 2) }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier(t == .details ? "card-details" : "card-messages")
    }

    /// Messages and emails with them, split the way the Messages tab is.
    @ViewBuilder
    private func messagesTab(_ d: ContactDetail) -> some View {
        let shown = kinds.contains(kind) ? kind : kinds.first ?? .chats
        VStack(alignment: .leading, spacing: 18) {
            if kinds.count > 1 {
                Picker("Show", selection: $kind) {
                    Text("Messages").tag(InboxModel.Kind.chats)
                    Text("Emails").tag(InboxModel.Kind.mail)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("card-kinds")
            }
            if active {
                if shown == .chats {
                    ChatSection(id: id, name: d.card.displayName)
                } else {
                    EmailSection(id: id, name: d.card.displayName, emails: unique(d.card.emails).map(\.value))
                }
            }
        }
        .padding(.top, 20)
        .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 0.5) }
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    topBar
                    header
                    if !kinds.isEmpty { tabs }
                    if tab == .messages, !kinds.isEmpty, let d = detail {
                        messagesTab(d)
                    } else {
                        if let d = detail {
                            googleSections(d)
                        } else if row != nil {
                            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 20)
                        }
                        if let archived {
                            CardSection {
                                Text("Archived \(Date(timeIntervalSince1970: archived.at / 1000).formatted(date: .abbreviated, time: .omitted)). \(detail?.draft == true ? "Restore brings it back as a draft." : "Not in Google Contacts; everything is kept here. Restore puts them back in Google\(archived.groups.contains { $0 != "contactGroups/myContacts" } ? ", on the same lists" : "").")")
                                    .font(.app(.subheadline))
                                    .foregroundStyle(.secondary)
                                    .cardRow(first: true)
                            }
                        } else {
                            if let row { listsSection(row) }
                            if row != nil { RelationshipsSection(id: id, editing: $editingRelationship) }
                            if row != nil { RemindersSection(id: id, editing: $editingReminder) }
                        }
                        yourFields
                        if !pastFields.isEmpty { pastSection }
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, inCard ? topInset + 6 : 24)
                .padding(.bottom, 60)
                // Where they live (or work), faintly behind the top of the card down to their name,
                // with the place level with their photo and name.
                .background(alignment: .top) {
                    if let place = headerPlace, heroFrame.maxY > 0 {
                        HeaderMap(point: place.point, focusY: photoMidY)
                            .frame(height: heroFrame.maxY)
                            .id(place.id)
                            // Tap it for the full map.
                            .contentShape(Rectangle())
                            .onTapGesture { showPlaceMap = true }
                    }
                }
                .coordinateSpace(.named("detail"))
            }
            .scrollIndicators(.hidden)
            // A card that runs to the top of the screen sets its own room for the status bar.
            .ignoresSafeArea(edges: inCard ? .top : [])
            .onAppear {
                if store.demo, store.demoScreen == "fields" {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { proxy.scrollTo("fields", anchor: .top) }
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Delete this contact forever?", isPresented: $confirmForget, titleVisibility: .visible) {
            Button("Delete Forever", role: .destructive) {
                Task {
                    await store.archive(.forget, ids: [id])
                    close()
                }
            }
        } message: {
            Text("Their details, your fields and relationships are removed from Ligatures. This can’t be undone.")
        }
        .confirmationDialog("Undo the last edit?", isPresented: $confirmUndo, titleVisibility: .visible) {
            Button("Undo Edit") {
                working = true
                Task {
                    let kept = await store.undoEdit(id)
                    working = false
                    if let kept, !kept.isEmpty {
                        store.alert("Edit Undone", "Left as they are, because they changed again since: \(kept.formatted(.list(type: .and))).")
                    }
                }
            }
        } message: {
            if let e = detail?.lastEdit {
                let when = Date(timeIntervalSince1970: e.at / 1000).formatted(.dateTime.month(.abbreviated).day().hour().minute())
                Text("\(e.what.formatted(.list(type: .and))), edited \(when), \(e.what.count == 1 ? "goes" : "go") back to what \(e.what.count == 1 ? "it was" : "they were") before.")
            }
        }
        .confirmationDialog("Undo this merge?", isPresented: $confirmUnmerge, titleVisibility: .visible) {
            Button("Undo Merge", role: .destructive) {
                working = true
                Task {
                    let kept = await store.unmerge(id)
                    working = false
                    if kept == true {
                        store.alert("Merge Undone", "This contact changed after the merge, so it was left as it is now.")
                    }
                }
            }
        } message: {
            let names = detail?.merge?.names.map { $0.isEmpty ? "someone" : $0 } ?? []
            Text("\(names.formatted(.list(type: .and))) \(names.count == 1 ? "comes" : "come") back to Google Contacts as \(names.count == 1 ? "a separate contact" : "separate contacts"), with their own details, lists and your fields. This contact goes back to how it was before the merge, unless it changed since.")
        }
        .task(id: id) { await store.loadDetail(id) }
        .task(id: "\(id) \(store.mapLoaded) \(detail?.card.addresses.map(\.value) ?? [])") {
            if let d = detail { await store.lookUpPlaces(d) }
        }
        .sheet(isPresented: $editing) {
            if let d = detail {
                ContactEditView(mode: .edit(d), onDeleted: { close() })
            }
        }
        .sheet(isPresented: $pickingLists) {
            if let row { ListPickerView(ids: [row.id], accountId: row.accountId) }
        }
        .sheet(item: $editingRelationship) { t in
            RelationshipEditor(me: t.me, existing: t.existing)
        }
        .sheet(item: $editingReminder) { t in
            ReminderEditor(contactId: t.contactId, existing: t.existing)
        }
        .fullScreenCover(isPresented: $showPhoto) {
            PhotoViewer(url: detail?.card.photoUrl ?? row?.photoUrl ?? "")
                .navigationTransition(.zoom(sourceID: "photo", in: photoZoom))
        }
        .fullScreenCover(isPresented: $showPlaceMap) {
            if let row, !places.isEmpty {
                ContactPlaceMap(contact: row, places: places, current: $placeKey)
            }
        }
        .onAppear {
            guard store.demo else { return }
            if store.demoScreen == "edit" { editing = true }
            if store.demoScreen == "lists" { pickingLists = true }
            if store.demoScreen == "relate" { editingRelationship = RelationshipEditTarget(me: id, existing: store.relationships(of: id).first) }
        }
    }

    private func close() {
        if let onClose { onClose() } else { dismiss() }
    }

    /// Switch between people shown together, and the card’s actions: all on the card.
    /// (Close it with the button, or swipe the card to the right.)
    private var topBar: some View {
        HStack(spacing: 10) {
            if onClose != nil {
                Button { close() } label: { roundIcon("xmark") }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close")
                    .opacity(active ? 1 : 0)
                    .allowsHitTesting(active)
                    .accessibilityHidden(!active)
            }
            if members.count > 1 {
                HStack(spacing: 2) {
                    ForEach(members) { m in
                        let on = (chosen ?? id) == m.id
                        Button { onChoose?(m.id) } label: {
                            Text(m.givenName.isEmpty ? m.displayName : m.givenName)
                                .font(.app(.subheadline, .semibold))
                                .padding(.horizontal, 12)
                                .frame(height: 30)
                                .background(Capsule().fill(on ? Theme.card : Color.clear))
                                .shadow(color: Theme.shadow.opacity(on ? 0.12 : 0), radius: 2, y: 1)
                                .foregroundStyle(on ? Theme.ink : Color.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(3)
                .background(Capsule().fill(Theme.paper.opacity(0.8)))
            }
            Spacer(minLength: 0)
            Group {
                if archived != nil {
                    Menu {
                        Button(role: .destructive) { confirmForget = true } label: { Label("Delete Forever", systemImage: "trash") }
                    } label: { roundIcon("ellipsis") }
                    .accessibilityLabel("More")
                    Button("Restore") {
                        working = true
                        Task {
                            await store.archive(.restore, ids: [id])
                            await store.loadDetail(id)
                            working = false
                        }
                    }
                    .buttonStyle(TactileButtonStyle(kind: .primary, compact: true))
                    .disabled(working)
                } else {
                    if detail?.draft == true { draftBadge }
                    Menu {
                        Button {
                            working = true
                            Task {
                                let done = await store.archive(.archive, ids: [id], etags: [id: detail?.etag ?? ""])
                                working = false
                                if !done.isEmpty { close() }
                            }
                        } label: { Label("Archive", systemImage: "archivebox") }
                        if detail?.lastEdit != nil {
                            Button { confirmUndo = true } label: { Label("Undo Edit", systemImage: "arrow.uturn.backward") }
                        }
                        if detail?.merge != nil {
                            Button { confirmUnmerge = true } label: { Label("Undo Merge", systemImage: "arrow.uturn.backward") }
                        }
                    } label: { roundIcon("ellipsis") }
                    .accessibilityLabel("More")
                    .disabled(detail == nil || working)
                    Button("Edit") { editing = true }
                        .buttonStyle(TactileButtonStyle(compact: true))
                        .disabled(detail == nil)
                }
            }
            // The cards beside this one keep their layout but not their buttons.
            .opacity(active ? 1 : 0)
            .allowsHitTesting(active)
            .accessibilityHidden(!active)
        }
    }

    private func roundIcon(_ name: String) -> some View {
        Image(systemName: name)
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(Theme.ink)
            .frame(width: 36, height: 36)
            .background(Circle().fill(Theme.card))
            .overlay(Circle().strokeBorder(Theme.line, lineWidth: 0.5))
            .shadow(color: Theme.shadow.opacity(0.1), radius: 4, y: 2)
    }

    @State private var promoting = false
    @State private var promoteError: String?

    @State private var showDraftInfo = false

    /// Drafts are only in Ligatures: a small badge by Edit; tap it for what that means, and to
    /// make them real.
    private var draftBadge: some View {
        Button { showDraftInfo = true } label: {
            DraftTag()
                .padding(.vertical, 8)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Draft, only in Ligatures")
        .accessibilityHint("Shows how to add them to Google")
        .popover(isPresented: $showDraftInfo, arrowEdge: .top) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Only in Ligatures").font(.app(.subheadline, .semibold))
                Text("Not in Google Contacts, so not on your iPhone or Mac.")
                    .font(.app(.subheadline))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button {
                    promoting = true
                    Task {
                        do {
                            try await store.promote(id)
                            showDraftInfo = false
                        } catch {
                            promoteError = error.localizedDescription
                        }
                        promoting = false
                    }
                } label: {
                    if promoting { ProgressView().frame(maxWidth: .infinity) } else { Text("Add to Google").frame(maxWidth: .infinity) }
                }
                .buttonStyle(TactileButtonStyle(kind: .primary))
                .disabled(promoting)
            }
            .padding(16)
            .frame(width: 280)
            .presentationCompactAdaptation(.popover)
            .alert("Couldn’t Add to Google", isPresented: Binding(get: { promoteError != nil }, set: { if !$0 { promoteError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(promoteError ?? "")
            }
        }
    }

    // MARK: Header: photo, name, and message / call / email

    private var header: some View {
        let card = detail?.card
        let photo = card?.photoUrl ?? row?.photoUrl ?? ""
        let name = card?.displayName ?? row?.displayName ?? ""
        let subtitle = [card?.title ?? row?.title ?? "", card?.organization ?? row?.organization ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        let phones = unique(card?.phones ?? (row.map { $0.phone.isEmpty ? [] : [Labeled(value: $0.phone, label: "")] } ?? []))
        let emails = unique(card?.emails ?? (row.map { $0.email.isEmpty ? [] : [Labeled(value: $0.email, label: "")] } ?? []))
        let places = self.places
        let place = headerPlace
        return Group {
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 10) {
                    Button { if !photo.isEmpty { showPhoto = true } } label: {
                        Avatar(url: photo, initials: card?.initials ?? row?.initials ?? "?", size: 104)
                            .matchedTransitionSource(id: "photo", in: photoZoom) { $0.clipShape(RoundedRectangle(cornerRadius: 52)) }
                    }
                    .buttonStyle(.plain)
                    .disabled(photo.isEmpty)
                    .accessibilityLabel(photo.isEmpty ? "No photo" : "Enlarge photo")
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("detail")).midY } action: { photoMidY = $0 }
                    // With several addresses, which one the map shows: on the title’s line, or the
                    // name’s when there’s no title.
                    let picker = places.count > 1 ? placePicker(places, current: place?.id) : nil
                    HStack(alignment: .firstTextBaseline) {
                        Text(name.isEmpty ? "No Name" : name)
                            .font(.app(.title, .semibold))
                        if subtitle.isEmpty, let picker {
                            Spacer(minLength: 8)
                            picker
                        }
                    }
                    sayLine
                    if !subtitle.isEmpty {
                        HStack(alignment: .firstTextBaseline) {
                            Text(subtitle)
                                .font(.app(.subheadline))
                                .foregroundStyle(.secondary)
                            if let picker {
                                Spacer(minLength: 8)
                                picker
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.bottom, place == nil ? 0 : 14)
                // The map behind (drawn by the card) reaches down to here.
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("detail")) } action: { heroFrame = $0 }
                HStack(spacing: 8) {
                    ActionButton(title: "message", icon: "message.fill", options: phones) { Links.sms($0) }
                    ActionButton(title: "call", icon: "phone.fill", options: phones) { Links.tel($0) }
                    ActionButton(title: "mail", icon: "envelope.fill", options: emails) { Links.mail($0) }
                    if onSignal {
                        let user = signalUsername
                        if user.lowercased().hasPrefix("https://signal.me/#"), let u = URL(string: user) {
                            Button { openURL(u) } label: { ActionFace(title: "signal", icon: "bubble.left.and.bubble.right.fill", enabled: true) }
                                .buttonStyle(.plain)
                        } else if user.isEmpty && !phones.isEmpty {
                            ActionButton(title: "signal", icon: "bubble.left.and.bubble.right.fill", options: phones) { Address.signal($0) }
                        } else {
                            // A plain username can’t be linked to, so it (or their name) is copied for Signal’s search.
                            Button {
                                copyToClipboard(user.isEmpty ? name : user)
                                if let u = URL(string: "sgnl://") { openURL(u) }
                            } label: { ActionFace(title: "signal", icon: "bubble.left.and.bubble.right.fill", enabled: true) }
                            .buttonStyle(.plain)
                            .accessibilityHint("Copies their \(user.isEmpty ? "name" : "username") and opens Signal, so you can paste it into search")
                        }
                    }
                }
                .padding(.top, 6)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// The place the map behind the header shows.
    private var headerPlace: ContactPlace? {
        let places = self.places
        return places.first { $0.id == placeKey } ?? places.first
    }

    /// Their places on the map, one per address that could be found.
    private var places: [ContactPlace] {
        let points = store.mapPoints.filter { $0.id == id }
        let addresses = detail?.card.addresses ?? []
        var seen: [String: Int] = [:]
        return points.map { p in
            let n = (seen[p.type] ?? 0) + 1
            seen[p.type] = n
            let title = p.type.capitalized + (n > 1 ? " \(n)" : "")
            // Written out from their card when it can be matched (the nth address with this label),
            // else as it was looked up.
            let same = addresses.filter { a in
                let l = a.label.trimmingCharacters(in: .whitespaces).lowercased()
                return (l.isEmpty ? "other" : l) == p.type
            }
            let written = n <= same.count ? same[n - 1].value : p.text
            return ContactPlace(id: "\(p.type)-\(n)", title: title, point: p, address: written)
        }
        // Home first, as on the card.
        .sorted { ($0.point.type == "home" ? 0 : 1) < ($1.point.type == "home" ? 0 : 1) }
    }

    /// Which address the map shows: just its name and a caret, like their title, opening a menu.
    private func placePicker(_ places: [ContactPlace], current: String?) -> some View {
        Menu {
            Picker("Address", selection: Binding(get: { current ?? "" }, set: { k in withAnimation(.easeInOut(duration: 0.25)) { placeKey = k } })) {
                ForEach(places) { p in Text(p.title).tag(p.id) }
            }
        } label: {
            HStack(spacing: 3) {
                Text(places.first { $0.id == current }?.title ?? "")
                Image(systemName: "chevron.down").font(.app(.caption2, .semibold))
            }
            .font(.app(.subheadline))
            .foregroundStyle(.secondary)
        }
        .tint(.secondary)
        .accessibilityLabel("Address on the map")
    }

    private func ownValue(_ key: String) -> String {
        guard let f = store.fields.first(where: { $0.key == key }) else { return "" }
        return row?.fields[f.id] ?? detail?.fields[f.id] ?? ""
    }

    private var signalUsername: String { ownValue("signal_username").trimmingCharacters(in: .whitespaces) }

    /// Under their name: how to say it, and a button to hear it.
    @ViewBuilder private var sayLine: some View {
        let text = ownValue("pronunciation").trimmingCharacters(in: .whitespacesAndNewlines)
        let recorded = detail?.pronunciation != nil
        if !text.isEmpty || recorded {
            HStack(spacing: 2) {
                if !text.isEmpty {
                    Text(text)
                        .font(.app(.subheadline))
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
                if recorded { SayPlayButton(contactId: id, size: 14).padding(.vertical, -6) }
            }
            .padding(.top, -6)
        }
    }

    private var onSignal: Bool {
        detail?.archived == nil && (ownValue("signal") == "1" || !signalUsername.isEmpty)
    }

    private func unique(_ list: [Labeled]) -> [Labeled] {
        var seen = Set<String>()
        return list.filter { seen.insert($0.value.lowercased().filter { !$0.isWhitespace }).inserted }
    }

    // MARK: What Google has

    @ViewBuilder
    private func googleSections(_ d: ContactDetail) -> some View {
        let c = d.card
        if !c.phones.isEmpty {
            CardSection {
                ForEach(Array(c.phones.enumerated()), id: \.element.id) { i, p in
                    ValueRow(label: p.label.isEmpty ? "phone" : p.label, value: p.value, url: Links.tel(p.value), tapMenu: true) {
                        Button { if let u = Links.sms(p.value) { openURL(u) } } label: { Image(systemName: "message.fill") }
                            .buttonStyle(RoundIconStyle())
                            .accessibilityLabel("Message \(p.value)")
                    } menu: {
                        PhoneActions(number: p.value)
                    }
                    .cardRow(first: i == 0)
                }
            }
        }
        if !c.emails.isEmpty {
            CardSection {
                ForEach(Array(c.emails.enumerated()), id: \.element.id) { i, e in
                    ValueRow(label: e.label.isEmpty ? "email" : e.label, value: e.value, url: Links.mail(e.value)).cardRow(first: i == 0)
                }
            }
        }
        if !c.addresses.isEmpty {
            CardSection {
                ForEach(Array(c.addresses.enumerated()), id: \.element.id) { i, a in
                    ValueRow(label: a.label.isEmpty ? "address" : a.label, value: a.value, url: Links.maps(a.value), tinted: false).cardRow(first: i == 0)
                }
            }
        }
        if !c.urls.isEmpty {
            CardSection {
                ForEach(Array(c.urls.enumerated()), id: \.element.id) { i, u in
                    ValueRow(label: u.label.isEmpty ? "website" : u.label, value: u.value, url: Links.web(u.value)).cardRow(first: i == 0)
                }
            }
        }
        let dates: [(String, String)] = (c.birthday.isEmpty ? [] : [("birthday", c.birthday)])
            + c.events.map { ($0.label.isEmpty ? "date" : $0.label, $0.value) }
            + c.relations.map { ($0.label.isEmpty ? "related" : $0.label, $0.value) }
        if !dates.isEmpty {
            CardSection {
                ForEach(Array(dates.enumerated()), id: \.offset) { i, x in
                    ValueRow(label: x.0, value: x.1, url: nil, tinted: false).cardRow(first: i == 0)
                }
            }
        }
        if !c.notes.isEmpty {
            CardSection { NotesRow(notes: c.notes, known: detail?.mentions(in: "notes") ?? []).cardRow(first: true) }
        }
    }

    // MARK: Lists

    private func listsSection(_ row: ContactRow) -> some View {
        let lists = store.lists(for: row.accountId).filter { row.groups.contains($0.id) && $0.id != "contactGroups/myContacts" }
        return CardSection {
            Button { pickingLists = true } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("lists").font(.app(.caption)).foregroundStyle(.secondary)
                        if lists.isEmpty {
                            Text("Add to a List").foregroundStyle(Color.accentColor)
                        } else {
                            ListBadges(lists: lists, accountId: row.accountId, large: true)
                                .accessibilityLabel(lists.map(\.name).joined(separator: ", "))
                        }
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.app(.footnote, .semibold)).foregroundStyle(Color(.tertiaryLabel))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .cardRow(first: true)
        }
    }

    // MARK: Your fields

    private var contactAccount: String? { row?.accountId ?? detail?.account.id }
    private var contactGroups: [String] { row?.groups ?? detail?.card.groups ?? [] }
    private func stored(_ f: FieldDef) -> String { row?.fields[f.id] ?? detail?.fields[f.id] ?? "" }

    /// Every-contact fields, plus the fields of lists they’re on.
    private var currentFields: [FieldDef] {
        store.fields.filter { $0.applies(accountId: contactAccount, groups: contactGroups) }
    }

    /// Values in a list’s fields they’re no longer on, or whose list was deleted.
    private var pastFields: [FieldDef] {
        store.fields.filter { !$0.applies(accountId: contactAccount, groups: contactGroups) && !stored($0).isEmpty }
    }

    private func listName(_ f: FieldDef) -> (name: String, deleted: Bool) {
        if let accountId = f.accountId, let l = store.lists(for: accountId).first(where: { $0.id == f.listId }) { return (l.name, false) }
        return (f.listName ?? "a list", true)
    }

    @ViewBuilder
    private var yourFields: some View {
        let own = currentFields.filter { $0.listId == nil }
        CardSection(title: "Your fields", note: "Only in Ligatures. Never synced to Google, iPhone or Mac.") {
            if store.fields.isEmpty {
                Text("No fields yet. Add them in Ligatures on the web.").foregroundStyle(.secondary).cardRow(first: true)
            }
            ForEach(Array(own.enumerated()), id: \.element.id) { i, f in
                FieldEditor(contactId: id, field: f, stored: stored(f)).cardRow(first: i == 0)
            }
        }
        .id("fields")
        // A list’s own fields, under the list’s name.
        ForEach(listFieldGroups, id: \.listId) { group in
            CardSection(title: group.name) {
                ForEach(Array(group.fields.enumerated()), id: \.element.id) { i, f in
                    FieldEditor(contactId: id, field: f, stored: stored(f)).cardRow(first: i == 0)
                }
            }
        }
    }

    private var listFieldGroups: [(listId: String, name: String, fields: [FieldDef])] {
        var order: [String] = []
        var byList: [String: [FieldDef]] = [:]
        for f in currentFields {
            guard let l = f.listId else { continue }
            if byList[l] == nil { order.append(l) }
            byList[l, default: []].append(f)
        }
        return order.map { l in (l, listName(byList[l]![0]).name, byList[l]!) }
    }

    private var pastGroups: [(key: String, name: String, deleted: Bool, fields: [FieldDef])] {
        var order: [String] = []
        var byList: [String: [FieldDef]] = [:]
        for f in pastFields {
            let k = "\(f.accountId ?? "")|\(f.listId ?? "")"
            if byList[k] == nil { order.append(k) }
            byList[k, default: []].append(f)
        }
        return order.map { k in
            let l = listName(byList[k]![0])
            return (k, l.name, l.deleted, byList[k]!)
        }
    }

    /// Collapsed until you open it; values grouped under the list they came from.
    private var pastSection: some View {
        CardSection(note: "From lists they’re no longer on, or that were deleted.") {
            Button { withAnimation(.snappy) { pastOpen.toggle() } } label: {
                HStack {
                    Image(systemName: "chevron.right")
                        .font(.app(.footnote, .semibold))
                        .rotationEffect(.degrees(pastOpen ? 90 : 0))
                        .foregroundStyle(.secondary)
                    Text("Past Fields").font(.app(.body, .medium))
                    Spacer()
                    Text("\(pastFields.count)").foregroundStyle(.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .cardRow(first: true)
            if pastOpen {
                ForEach(pastGroups, id: \.key) { group in
                    HStack(spacing: 6) {
                        Text(group.name).font(.app(.subheadline, .semibold))
                        Text(group.deleted ? "Deleted list" : "Not on this list").font(.app(.subheadline)).foregroundStyle(.secondary)
                    }
                    .cardRow()
                    ForEach(group.fields) { f in
                        HStack(alignment: .firstTextBaseline) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(f.label).font(.app(.caption)).foregroundStyle(.secondary)
                                Text(pastValue(f)).textSelection(.enabled)
                            }
                            Spacer()
                            Button { Task { await store.saveField(id, fieldId: f.id, value: "") } } label: { Image(systemName: "xmark") }
                                .buttonStyle(RoundIconStyle())
                                .accessibilityLabel("Remove \(f.label)")
                        }
                        .cardRow()
                    }
                }
            }
        }
    }

    private func pastValue(_ f: FieldDef) -> String {
        let v = stored(f)
        switch f.type {
        case "checkbox": return Tri.label(v)
        case "date": return FieldEditor.day.date(from: v)?.formatted(date: .abbreviated, time: .omitted) ?? v
        default: return v
        }
    }
}

/// Message, call or mail. With more than one number or address, a menu to pick one.
struct ActionButton: View {
    let title: String
    let icon: String
    let options: [Labeled]
    let link: (String) -> URL?
    @Environment(\.openURL) private var openURL

    var body: some View {
        Group {
            if options.count > 1 {
                Menu {
                    ForEach(options) { o in
                        Button { if let u = link(o.value) { openURL(u) } } label: {
                            Text(o.value)
                            if !o.label.isEmpty { Text(o.label) }
                        }
                    }
                } label: { face }
            } else {
                Button { if let v = options.first?.value, let u = link(v) { openURL(u) } } label: { face }
                    .disabled(options.isEmpty)
            }
        }
        .buttonStyle(.plain)
        .contextMenu {
            ForEach(options) { o in
                Button { copyToClipboard(o.value) } label: { Label("Copy \(o.value)", systemImage: "doc.on.doc") }
            }
        }
    }

    private var face: some View { ActionFace(title: title, icon: icon, enabled: !options.isEmpty) }
}

struct ActionFace: View {
    let title: String
    let icon: String
    let enabled: Bool

    var body: some View {
        VStack(spacing: 4) {
            Image(systemName: icon).font(.system(size: 18, weight: .medium))
            Text(title).font(.app(.caption2, .medium))
        }
        .foregroundStyle(enabled ? Color.accentColor : Color.secondary)
        .frame(maxWidth: .infinity, minHeight: 60)
        .softCard(radius: 16)
        .opacity(enabled ? 1 : 0.6)
    }
}

/// A labelled value. Tapping opens it (call, mail, map); long-press to copy.
struct ValueRow<Trailing: View, Extra: View>: View {
    let label: String
    let value: String
    let url: URL?
    var tinted = true
    /// A tap opens the menu (a phone number’s Message, Call, Copy) instead of the link.
    var tapMenu = false
    @ViewBuilder var trailing: () -> Trailing
    @ViewBuilder var menu: () -> Extra
    @Environment(\.openURL) private var openURL

    var body: some View {
        HStack {
            if tapMenu {
                Menu { menu() } label: { content }
                    .menuStyle(.button)
                    .buttonStyle(.plain)
            } else if let url {
                Button { openURL(url) } label: { content }
                    .buttonStyle(.plain)
            } else {
                content
            }
            trailing()
        }
        .contextMenu {
            menu()
            if !tapMenu { Button { copyToClipboard(value) } label: { Label("Copy", systemImage: "doc.on.doc") } }
        }
    }
}

extension ValueRow {
    fileprivate var content: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.app(.caption)).foregroundStyle(.secondary)
            Text(value)
                .foregroundStyle(tinted && url != nil ? Color.accentColor : Color.primary)
                .multilineTextAlignment(.leading)
                .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

extension ValueRow where Trailing == EmptyView, Extra == EmptyView {
    init(label: String, value: String, url: URL?, tinted: Bool = true) {
        self.init(label: label, value: value, url: url, tinted: tinted, trailing: { EmptyView() }, menu: { EmptyView() })
    }
}

/// One of your own fields, edited in place. Saves when you leave it or press return.
struct FieldEditor: View {
    let contactId: String
    let field: FieldDef
    let stored: String
    @Environment(Store.self) private var store
    @State private var text = ""
    @FocusState private var focused: Bool

    @State private var pickingDate = false
    @State private var pickedDate = Date()

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if field.type != "checkbox" {
                Text(field.label).font(.app(.caption)).foregroundStyle(.secondary)
            }
            switch field.type {
            case "checkbox":
                // Yes / no / maybe: tap to go to the next.
                Button {
                    text = Tri.next(text)
                    save()
                } label: {
                    HStack(spacing: 10) {
                        Text(field.label).foregroundStyle(Theme.ink)
                        Spacer()
                        if text.isEmpty {
                            Text("Not set").foregroundStyle(.secondary)
                        } else {
                            Text(Tri.label(text)).foregroundStyle(.secondary)
                            TriMark(value: text)
                        }
                    }
                    .frame(minHeight: 30)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.selection, trigger: text)
                .accessibilityValue(text.isEmpty ? "Not set" : Tri.label(text))
                .accessibilityHint("Changes to the next of Yes, No, Maybe and Not set")
            case "date": dateEditor
            case "longtext":
                TextField("Add", text: $text, axis: .vertical)
                    .lineLimit(1...10)
                    .focused($focused)
                    .fieldWell(focused: focused)
                mentions
            default:
                HStack(spacing: 4) {
                    textField
                    // Pronunciation: a recording of their name to go with how it’s written.
                    if field.key == "pronunciation" { SayControls(contactId: contactId) }
                }
                mentions
            }
        }
        .onAppear { text = stored }
        .onChange(of: stored) { _, v in if !focused { text = v } }
        .onChange(of: focused) { _, isFocused in if !isFocused { save() } }
    }

    private var textField: some View {
        TextField(field.type == "url" ? "https://" : field.key == "pronunciation" ? "How to say it" : "Add", text: $text)
            .keyboardType(field.type == "url" ? .URL : .default)
            .textInputAutocapitalization(field.type == "url" || field.key == "signal_username" || field.key == "pronunciation" ? .never : .sentences)
            .autocorrectionDisabled(field.type == "url" || field.key == "signal_username" || field.key == "pronunciation")
            .focused($focused)
            .submitLabel(.done)
            .onSubmit(save)
            .fieldWell(focused: focused)
    }

    /// Tagging people: suggestions while typing “@”, links to them otherwise.
    @ViewBuilder private var mentions: some View {
        if field.type == "text" || field.type == "longtext", field.key == nil {
            if focused { MentionSuggestions(text: $text) } else { MentionLinks(text: text, known: store.details[contactId]?.mentions(in: "f:\(field.id)") ?? []) }
        }
    }

    /// The date in a well; tap for a calendar.
    private var dateEditor: some View {
        let date = Self.day.date(from: text)
        return Button {
            pickedDate = date ?? Date()
            pickingDate = true
        } label: {
            HStack {
                Text(date?.formatted(date: .abbreviated, time: .omitted) ?? "Add Date")
                    .foregroundStyle(date == nil ? Color.secondary : Color.primary)
                Spacer()
                Image(systemName: "calendar").foregroundStyle(.secondary)
            }
            .fieldWell()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(field.label): \(date?.formatted(date: .abbreviated, time: .omitted) ?? "empty")")
        .sheet(isPresented: $pickingDate) {
            VStack(spacing: 16) {
                HStack {
                    Button("Clear") { text = ""; save(); pickingDate = false }
                        .buttonStyle(TactileButtonStyle(compact: true))
                    Spacer()
                    Text(field.label).font(.app(.headline))
                    Spacer()
                    Button("Done") { text = Self.day.string(from: pickedDate); save(); pickingDate = false }
                        .buttonStyle(TactileButtonStyle(kind: .primary, compact: true))
                }
                DatePicker(field.label, selection: $pickedDate, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .labelsHidden()
            }
            .padding(20)
            .presentationDetents([.medium])
            .presentationBackground { PaperBackground() }
        }
    }

    private func save() {
        guard text != stored else { return }
        let value = text
        Task { await store.saveField(contactId, fieldId: field.id, value: value) }
    }

    static let day: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
}

/// The photo, full screen. Flick it away to close, or use the close button (it zooms back into the card).
struct PhotoViewer: View {
    let url: String
    @Environment(\.dismiss) private var dismiss
    /// How far the photo has been dragged; flick it down (or up) to close.
    @State private var drag: CGSize = .zero
    @State private var closing = false

    var body: some View {
        GeometryReader { geo in
            let height = geo.size.height + geo.safeAreaInsets.top + geo.safeAreaInsets.bottom
            let progress = min(1, abs(drag.height) / 400)
            ZStack(alignment: .topTrailing) {
                // The card shows through as the photo is pulled away.
                Color.black.opacity(1 - progress * 0.9).ignoresSafeArea()
                AsyncImage(url: Photo.url(url, px: 1200)) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFit()
                    } else {
                        ProgressView().tint(.white)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .scaleEffect(1 - progress * 0.2)
                .offset(drag)
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 36, height: 36)
                        .background(Circle().fill(.white.opacity(0.18)))
                }
                .padding()
                .opacity(1 - progress)
                .accessibilityLabel("Close")
            }
            .contentShape(Rectangle())
            // Follows your finger from the first touch.
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { v in if !closing { drag = v.translation } }
                    .onEnded { v in
                        let flung = abs(v.predictedEndTranslation.height) > 300 || abs(v.translation.height) > 140
                        if flung {
                            close(down: v.predictedEndTranslation.height >= 0, height: height)
                        } else {
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) { drag = .zero }
                        }
                    }
            )
        }
        .presentationBackground(.clear)
        // The flick above closes it; the zoom’s own pull-to-close would fight it.
        .interactiveDismissDisabled()
    }

    /// Sends the photo off the screen the way it was going, then closes without the cover’s own slide.
    private func close(down: Bool, height: CGFloat) {
        guard !closing else { return }
        closing = true
        withAnimation(.easeOut(duration: 0.2)) { drag = CGSize(width: drag.width, height: down ? height : -height) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            var t = Transaction()
            t.disablesAnimations = true
            withTransaction(t) { dismiss() }
        }
    }
}
