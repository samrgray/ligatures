import SwiftUI

enum ListFilter: Hashable {
    case all
    case list(accountId: String, id: String)
}

struct ContactsListView: View {
    @Environment(Store.self) private var store
    @Environment(\.openURL) private var openURL
    @AppStorage("sortByFirst") private var sortByFirst = false
    /// How big photos are in the list and table (and so how tall rows are). Pinch to change it.
    /// The list and the table each keep their own size.
    @AppStorage("photoSize") private var photoSize = 36.0
    @AppStorage("tablePhotoSize") private var tablePhotoSize = 36.0
    @State private var pinchBase: Double?

    private var pinch: some Gesture {
        MagnifyGesture()
            .onChanged { v in
                let current = showTable ? tablePhotoSize : photoSize
                if pinchBase == nil { pinchBase = current }
                let next = min(110, max(28, (pinchBase ?? current) * v.magnification))
                if showTable { tablePhotoSize = next } else { photoSize = next }
            }
            .onEnded { _ in pinchBase = nil }
    }
    @Namespace private var cardZoom
    /// Lists you’ve chosen to show with their sublists’ people (off by default), as “account|list” lines.
    @AppStorage("withSublists") private var withSublists = ""

    /// Views where you’ve hidden drafts (they show by default), as lines: “all” or “account|list”.
    @AppStorage("hiddenDrafts") private var hiddenDrafts = ""

    private func viewKey(_ f: ListFilter) -> String {
        if case let .list(accountId, id) = f { return "\(accountId)|\(id)" }
        return "all"
    }

    private func hidesDrafts(_ f: ListFilter) -> Bool {
        hiddenDrafts.split(separator: "\n").contains { $0 == viewKey(f) }
    }

    private func setHidesDrafts(_ f: ListFilter, _ hide: Bool) {
        var keys = hiddenDrafts.split(separator: "\n").map(String.init).filter { $0 != viewKey(f) }
        if hide { keys.append(viewKey(f)) }
        hiddenDrafts = keys.joined(separator: "\n")
    }

    /// The view showing only its drafts, if one is. Not saved: it ends when you go to another view.
    @State private var onlyDraftsIn: ListFilter?

    /// Once the last draft here is gone, everyone comes back.
    private func onlyDrafts(_ f: ListFilter) -> Bool { onlyDraftsIn == f && hasDrafts(f) }

    /// Everyone in a view, before search and the drafts choice.
    private func people(in f: ListFilter) -> [ContactRow] {
        guard case let .list(accountId, id) = f else { return store.contacts }
        let ids = [id] + (includesSublists(f) ? store.descendants(of: ListRef(accountId: accountId, id: id)) : [])
        return store.contacts.filter { c in c.accountId == accountId && ids.contains { c.groups.contains($0) } }
    }

    /// Whether this view has drafts at all (shown or hidden).
    private func hasDrafts(_ f: ListFilter) -> Bool { people(in: f).contains { $0.isDraft } }

    private func includesSublists(_ f: ListFilter) -> Bool {
        guard case let .list(accountId, id) = f else { return false }
        return withSublists.split(separator: "\n").contains { $0 == "\(accountId)|\(id)" }
    }

    private func setIncludesSublists(_ f: ListFilter, _ on: Bool) {
        guard case let .list(accountId, id) = f else { return }
        var keys = withSublists.split(separator: "\n").map(String.init).filter { $0 != "\(accountId)|\(id)" }
        if on { keys.append("\(accountId)|\(id)") }
        withSublists = keys.joined(separator: "\n")
    }
    @State private var query = ""
    /// Search is a button in the top row; tapped, its field takes the top bar’s place.
    @State private var searching = false
    @FocusState private var searchFocused: Bool
    @State private var filter: ListFilter = .all
    @State private var path: [String] = []
    /// The contact cards on top of the list, when open.
    @State private var opened: OpenedCards?

    /// Whose card is showing, to mark their photo in the list.
    @State private var shownId: String?

    private struct OpenedCards: Identifiable {
        var id = UUID()
        let start: String
        let order: [[String]]
    }

    /// Opens someone’s card over the list, with everyone in the list you’re viewing beside it.
    /// With a card already open, it switches to them instead.
    private func open(_ id: String) {
        opened = OpenedCards(id: opened?.id ?? UUID(), start: id, order: entries(visible).map { $0.members.map(\.id) })
    }

    /// How much of the list shows left of an open card: the photos, and the ticks while selecting.
    private var cardInset: CGFloat {
        if showMap { return 0 }
        // Exactly the photo column (and ticks), so none of the names show beside the card.
        if showTable { return max(28, CGFloat(tablePhotoSize) * 0.85) + 20 + (selecting ? 38 : 0) }
        return 20 + CGFloat(photoSize) + 12 + (selecting ? 40 : 0)
    }
    @State private var showNew = false
    @State private var showBulkAdd = false
    @State private var showLog = false
    @State private var showReminders = false
    @State private var showMessages = false
    @State private var snoozing: ReminderEditTarget?
    @State private var showSettings = false
    @State private var showLists = false
    @State private var comparing = false
    @State private var editMode: EditMode = .inactive
    @State private var selection = Set<String>()
    @State private var compose: ComposeTarget?
    @State private var bulkLists: ComposeTarget?
    @State private var exporting: ComposeTarget?
    @State private var merging: ComposeTarget?
    @State private var tabDrag: TabDragState?
    @State private var chipFrames: [ListFilter: CGRect] = [:]
    @State private var stripPosition = ScrollPosition()
    @State private var stripOffset: CGFloat = 0
    @State private var stripViewport: CGFloat = 0
    @State private var stripContent: CGFloat = 0
    @State private var newTabName: String?
    /// A tab’s menu, from holding it and letting go without dragging.
    @State private var tabMenu: ListEntry?
    @State private var renamingTab: ListEntry?
    @State private var renameText = ""
    @State private var stylingTab: ListEntry?
    @State private var deletingTab: ListEntry?
    /// List, table or map.
    @AppStorage("layout") private var layout = "list"
    private var showMap: Bool {
        get { layout == "map" }
        nonmutating set { layout = newValue ? "map" : "list" }
    }
    private var showTable: Bool { layout == "table" }
    @State private var mapTypes: Set<String> = []
    @State private var mapSpot: MapSpot?
    @State private var addingPin = false
    @State private var openPin: Pin?
    @State private var showArchive = false
    @State private var showColumns = false
    @State private var showFields = false

    private struct MapSpot: Identifiable {
        let id = UUID()
        let ids: [String]
    }

    /// A pinned tab being dragged. Positions are in the row’s own coordinates.
    private struct TabDragState {
        let ref: ListRef
        var order: [ListRef]
        let widths: [ListRef: CGFloat]
        /// Where the first pinned slot starts.
        let slotStart: CGFloat
        let startX: CGFloat
        let y: CGFloat
        var translation: CGFloat = 0
        /// How far the row has auto-scrolled since the drag began.
        var scrolled: CGFloat = 0
        var settling = false
        /// Moved far enough to count as a drag; a hold and let go opens the tab’s menu instead.
        var moved = false

        var x: CGFloat { startX + translation + scrolled }
        var width: CGFloat { widths[ref] ?? 0 }

        /// Left edge of each slot for an order.
        func slots(_ order: [ListRef]) -> [ListRef: CGFloat] {
            var out: [ListRef: CGFloat] = [:]
            var x = slotStart
            for r in order {
                out[r] = x
                x += (widths[r] ?? 0) + 8
            }
            return out
        }
    }

    private struct ComposeTarget: Identifiable {
        let id = UUID()
        let ids: [String]
    }

    private var selecting: Bool { editMode.isEditing }

    /// No “Contacts” header: only a list’s name, when there are no tabs to show it.
    private var title: String {
        tabs.count > 1 || filter == .all ? "" : tabName(filter)
    }

    private func tabName(_ f: ListFilter) -> String {
        switch f {
        case .all: return filter == .all && tabs.count == 1 ? "Contacts" : "All"
        case let .list(accountId, id):
            let emoji = store.style(ListRef(accountId: accountId, id: id)).emoji.map { "\($0) " } ?? ""
            return emoji + (store.listName(id, accountId: accountId) ?? "List")
        }
    }

    /// The list you’re looking at, if it’s one.
    private var currentRef: ListRef? {
        guard case let .list(accountId, id) = filter else { return nil }
        return ListRef(accountId: accountId, id: id)
    }

    /// All and your pinned lists. In a list, its space instead: its top-level list and the lists inside that one.
    private var tabs: [ListFilter] {
        if let currentRef {
            var out: [ListFilter] = [.all] + store.spaceTree(of: currentRef).map { ListFilter.list(accountId: $0.entry.ref.accountId, id: $0.entry.ref.id) }
            if !out.contains(filter) { out.append(filter) }
            return out
        }
        let pinned = tabDrag?.order ?? store.pinnedLists.map { $0.ref }
        return [.all] + pinned.map { ListFilter.list(accountId: $0.accountId, id: $0.id) }
    }

    private var visible: [ContactRow] { visible(for: filter) }

    private func visible(for filter: ListFilter) -> [ContactRow] {
        var items = people(in: filter)
        if onlyDrafts(filter) {
            items = items.filter(\.isDraft)
        } else if hidesDrafts(filter) {
            items = items.filter { !$0.isDraft }
        }
        let terms = query.lowercased().split(separator: " ").map(String.init)
        if !terms.isEmpty {
            items = items.filter { c in terms.allSatisfy { c.search.contains($0) } }
        }
        return items.sorted { $0.sortKey(byFirst: sortByFirst).localizedStandardCompare($1.sortKey(byFirst: sortByFirst)) == .orderedAscending }
    }

    /// A row of the list: one person, or people shown together.
    private struct Entry: Identifiable {
        let members: [ContactRow]
        var id: String { members[0].id }
        var lead: ContactRow { members[0] }
    }

    /// People shown together share one row wherever the first of them sorts. A list or search
    /// only shows the members it matches.
    private func entries(_ items: [ContactRow]) -> [Entry] {
        let groups = store.together
        guard !groups.isEmpty else { return items.map { Entry(members: [$0]) } }
        let shown = Set(items.map(\.id))
        var done = Set<String>()
        var out: [Entry] = []
        for c in items where !done.contains(c.id) {
            let members = (groups[c.id] ?? [c]).filter { shown.contains($0.id) }
            done.formUnion(members.map(\.id))
            out.append(Entry(members: members))
        }
        return out
    }

    /// Where search is typed, in place of the top bar while searching.
    private var searchBar: some View {
        HStack(spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search", text: $query)
                    .focused($searchFocused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                if !query.isEmpty {
                    Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Clear")
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 36)
            .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10))
            Button("Cancel") { stopSearching() }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .background(.bar)
    }

    /// Says why most people are missing, with the way back.
    private var onlyDraftsBar: some View {
        HStack {
            Text("Only drafts").foregroundStyle(.secondary)
            Spacer()
            Button("Show Everyone") {
                withAnimation(.snappy) {
                    onlyDraftsIn = nil
                    setHidesDrafts(filter, false)
                }
            }
        }
        .font(.app(.subheadline))
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    private func startSearching() {
        withAnimation(.snappy(duration: 0.25)) { searching = true }
        searchFocused = true
    }

    private func stopSearching() {
        searchFocused = false
        query = ""
        withAnimation(.snappy(duration: 0.25)) { searching = false }
    }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if showMap {
                    VStack(spacing: 0) {
                        if tabs.count > 1 { tabStrip }
                        if onlyDrafts(filter) { onlyDraftsBar }
                        mapPage
                    }
                } else {
                    VStack(spacing: 0) {
                        if tabs.count > 1 { tabStrip }
                        if onlyDrafts(filter) { onlyDraftsBar }
                        if showTable {
                            ContactsTable(items: visible, filter: filter, selecting: selecting, selection: $selection,
                                          current: opened == nil ? nil : shownId,
                                          startSelecting: startSelecting, showColumns: $showColumns) { open($0) }
                                .contentMargins(.bottom, showsTalk ? 76 : 0, for: .scrollContent)
                                .simultaneousGesture(pinch)
                                .environment(\.cardZoomNamespace, cardZoom)
                                .id(filter)
                        } else {
                            page(filter)
                                .contentMargins(.bottom, showsTalk ? 76 : 0, for: .scrollContent)
                                .simultaneousGesture(pinch)
                        }
                    }
                }
            }
            .overlay(alignment: .bottom) { if showsTalk { talkButton } }
            .background(PaperBackground())
            .environment(\.photoSize, CGFloat(showTable ? tablePhotoSize : photoSize))
            .environment(\.editMode, $editMode)
            .onChange(of: filter) { onlyDraftsIn = nil }
            .navigationTitle(selecting ? (selection.isEmpty ? "Select People" : "\(selectedIDs.count) Selected") : title)
            .navigationBarTitleDisplayMode(.inline)
            // While selecting, the bar stays for Done (search sits below it).
            .toolbar(searching && !selecting ? .hidden : .visible, for: .navigationBar)
            .safeAreaInset(edge: .top, spacing: 0) {
                if searching { searchBar.transition(.move(edge: .top).combined(with: .opacity)) }
            }
            .toolbar {
                if selecting {
                    ToolbarItem(placement: .topBarLeading) {
                        if showMap {
                            let ids = Set(mappedPoints.map(\.id))
                            let all = !ids.isEmpty && ids.isSubset(of: selection)
                            Button(all ? "Deselect All" : "Select All") {
                                selection = all ? [] : ids
                            }
                        } else {
                            let ids = visible.map(\.id)
                            let all = !ids.isEmpty && ids.allSatisfy { selection.contains($0) }
                            Button(all ? "Deselect All" : "Select All") {
                                selection = all ? [] : Set(ids)
                            }
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") { endSelecting() }.bold()
                    }
                    ToolbarItemGroup(placement: .bottomBar) {
                        Button("Lists") { bulkLists = ComposeTarget(ids: selectedIDs) }
                            .disabled(selection.isEmpty)
                        Spacer()
                        Button("Merge") { merging = ComposeTarget(ids: selectedIDs) }
                            .disabled(!(2...10).contains(selectedIDs.count) || Set(selectedIDs.compactMap { id in store.contacts.first { $0.id == id }?.accountId }).count > 1)
                        Spacer()
                        Button("Archive") {
                            let ids = selectedIDs
                            Task {
                                await store.archive(.archive, ids: ids)
                                endSelecting()
                            }
                        }
                        .disabled(selection.isEmpty)
                        Spacer()
                        Button("Export") { exporting = ComposeTarget(ids: selectedIDs) }
                            .disabled(selection.isEmpty)
                        Spacer()
                        Button(selection.isEmpty ? "Message" : "Message \(selectedIDs.count)") { compose = ComposeTarget(ids: selectedIDs) }
                            .bold()
                            .disabled(selection.isEmpty)
                    }
                } else {
                    ToolbarItem(placement: .topBarLeading) { listsMenu }
                    ToolbarItem(placement: .topBarLeading) { AppearanceButton() }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Picker("Layout", selection: Binding(get: { layout }, set: { v in withAnimation { layout = v } })) {
                                Label("List", systemImage: "list.bullet").tag("list")
                                Label("Table", systemImage: "tablecells").tag("table")
                                Label("Map", systemImage: "map").tag("map")
                            }
                            Section {
                                // In the table, your fields are managed with its columns.
                                if showTable {
                                    Button { showColumns = true } label: { Label("Columns & Fields…", systemImage: "rectangle.split.3x1") }
                                } else {
                                    Button { showFields = true } label: { Label("Your Fields…", systemImage: "list.bullet.rectangle") }
                                }
                            }
                        } label: {
                            Image(systemName: showMap ? "map" : showTable ? "tablecells" : "list.bullet")
                        }
                        .accessibilityLabel("Layout")
                    }
                    // The list and table start selecting when you hold someone’s photo.
                    if showMap {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Select") { withAnimation { editMode = .active } }
                                .disabled(store.contacts.isEmpty)
                        }
                    }
                    // Only once there are some to show. The map’s bar has no room for it.
                    if !showMap, store.macMessages == "on" || store.accounts.contains(where: { $0.canReadEmail == true }) {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button { showMessages = true } label: { Image(systemName: "bubble.left.and.bubble.right") }
                                .accessibilityLabel("Messages")
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        let overdue = store.reminders.contains { !$0.done && $0.date <= .now && store.row($0.contactId) != nil }
                        Button { showReminders = true } label: {
                            Image(systemName: overdue ? "bell.badge" : "bell")
                                .symbolRenderingMode(overdue ? .palette : .monochrome)
                                .foregroundStyle(Color.red, Color.accentColor)
                        }
                        .accessibilityLabel(overdue ? "Reminders, some overdue" : "Reminders")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { startSearching() } label: { Image(systemName: "magnifyingglass") }
                            .accessibilityLabel("Search")
                    }
                    // Tap for a new contact; hold for other ways to add people.
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Button { showNew = true } label: { Label("New Contact", systemImage: "person.crop.circle.badge.plus") }
                            Button { showBulkAdd = true } label: { Label("Bulk Add…", systemImage: "person.2") }
                        } label: {
                            Image(systemName: "plus")
                        } primaryAction: {
                            showNew = true
                        }
                        .accessibilityLabel("New Contact")
                        .accessibilityHint("Hold for Bulk Add")
                        .disabled(store.accounts.isEmpty)
                    }
                }
            }
            .toolbar(selecting ? .visible : .hidden, for: .bottomBar)
        }
        .overlay {
            if let o = opened {
                PersonView(id: o.start, order: o.order, leading: cardInset, onShow: { shownId = $0 },
                           onClose: { opened = nil; shownId = nil })
                    .id(o.id)
                    .animation(.snappy, value: cardInset)
                    .environment(\.openPerson) { open($0) }
            }
        }
        .sheet(isPresented: $showNew) {
            // A new contact joins the list you’re viewing.
            if case let .list(accountId, id) = filter {
                ContactEditView(mode: .new, list: ListRef(accountId: accountId, id: id))
            } else {
                ContactEditView(mode: .new)
            }
        }
        .sheet(isPresented: $showBulkAdd) {
            // Like New Contact, they join the list you’re viewing; then show the list they went into.
            if case let .list(accountId, id) = filter {
                BulkAddView(list: ListRef(accountId: accountId, id: id)) { made in
                    if let made { filter = .list(accountId: made.accountId, id: made.id) }
                }
            } else {
                BulkAddView { made in
                    if let made { filter = .list(accountId: made.accountId, id: made.id) }
                }
            }
        }
        .sheet(isPresented: $showLog) {
            if case let .list(accountId, _) = filter { LogUpdatesView(accountId: accountId) } else { LogUpdatesView() }
        }
        .sheet(isPresented: $showSettings, onDismiss: { store.applyFont() }) { SettingsView() }
        .sheet(isPresented: $showReminders) { RemindersListView { open($0) } }
        .sheet(isPresented: $showMessages) { MessagesListView { open($0) } }
        .sheet(item: $snoozing) { t in ReminderEditor(contactId: t.contactId, existing: t.existing, snoozing: true) }
        // Snooze… on a notification: choose the new time here.
        .onChange(of: store.snoozeRequest, initial: true) { _, id in
            guard let id else { return }
            store.snoozeRequest = nil
            Task {
                if !store.reminders.contains(where: { $0.id == id }) { await store.loadReminders() }
                guard let r = store.reminders.first(where: { $0.id == id }) else { return }
                showReminders = false
                snoozing = ReminderEditTarget(contactId: r.contactId, existing: r, snoozing: true)
            }
        }
        .sheet(isPresented: $showLists) { ManageListsView() }
        .sheet(isPresented: $comparing) { CompareListsView(start: currentRef.flatMap { $0.id == "contactGroups/myContacts" ? nil : $0 }) }
        .confirmationDialog(tabMenu?.list.name ?? "", isPresented: Binding(get: { tabMenu != nil }, set: { if !$0 { tabMenu = nil } }),
                            titleVisibility: .visible, presenting: tabMenu) { e in
            if !e.list.system {
                Button("Rename") { renameText = e.list.name; renamingTab = e }
            }
            Button("Color & Emoji") { stylingTab = e }
            let pinned = store.isPinned(e.list, accountId: e.ref.accountId)
            Button(pinned ? "Unpin" : "Pin") { Task { await store.setPinned(e.list, accountId: e.ref.accountId, !pinned) } }
            Button("Manage Lists…") { showLists = true }
            if !e.list.system {
                Button("Delete List", role: .destructive) { deletingTab = e }
            }
        }
        .alert("Rename List", isPresented: Binding(get: { renamingTab != nil }, set: { if !$0 { renamingTab = nil } })) {
            TextField("Name", text: $renameText)
            Button("Cancel", role: .cancel) {}
            Button("Rename") {
                // Read these now: closing the alert clears them before the task runs.
                let e = renamingTab
                let name = renameText.trimmingCharacters(in: .whitespaces)
                if let e, !name.isEmpty, name != e.list.name {
                    Task { await store.renameList(e.list, to: name, accountId: e.ref.accountId) }
                }
            }
        }
        .confirmationDialog("Delete “\(deletingTab?.list.name ?? "")”?",
                            isPresented: Binding(get: { deletingTab != nil }, set: { if !$0 { deletingTab = nil } }),
                            titleVisibility: .visible, presenting: deletingTab) { e in
            Button("Delete List", role: .destructive) {
                if filter == .list(accountId: e.ref.accountId, id: e.ref.id) { filter = .all }
                Task { await store.deleteList(e.list, accountId: e.ref.accountId) }
            }
        } message: { _ in
            Text("The people in it stay; they’re just no longer in this list. The label is deleted in Google Contacts too.")
        }
        .sheet(item: $stylingTab) { e in ListStyleView(list: e.list, accountId: e.ref.accountId) }
        .alert("New List", isPresented: Binding(get: { newTabName != nil }, set: { if !$0 { newTabName = nil } })) {
            TextField("Name", text: Binding(get: { newTabName ?? "" }, set: { newTabName = $0 }))
            Button("Cancel", role: .cancel) {}
            Button("Create") {
                // Read it now: closing the alert clears it before the task runs.
                let name = (newTabName ?? "").trimmingCharacters(in: .whitespaces)
                Task { await createTab(name) }
            }
        }
        .sheet(isPresented: $showArchive) { ArchivedView() }
        .sheet(isPresented: $showFields) { FieldsView() }
        .sheet(item: $compose) { t in
            ComposerView(ids: t.ids) { endSelecting() }
        }
        .sheet(item: $exporting) { t in
            ExportView(people: t.ids.compactMap { id in store.contacts.first { $0.id == id } })
        }
        .sheet(item: $merging) { t in
            MergeView(ids: t.ids) { id in
                endSelecting()
                if store.row(id) != nil { open(id) }
            }
        }
        .sheet(item: $bulkLists) { t in
            let account = store.contacts.first { t.ids.contains($0.id) }?.accountId ?? ""
            ListPickerView(ids: t.ids.filter { id in store.contacts.contains { $0.id == id && $0.accountId == account } }, accountId: account)
        }
        .sheet(item: $mapSpot) { spot in
            MapPeopleSheet(ids: spot.ids, selection: $selection, selecting: selecting,
                           startSelecting: { withAnimation { editMode = .active } },
                           open: { id in
                               mapSpot = nil
                               open(id)
                           })
                .presentationDetents([.medium, .large])
        }
        .onAppear(perform: openDemoScreen)
        // Tapping a reminder’s notification opens their card.
        .onChange(of: store.openRequest, initial: true) { _, id in
            guard let id else { return }
            store.openRequest = nil
            if store.row(id) != nil { open(id) }
        }
        // Where everyone is, for the map behind each contact’s name, even before the Map view opens.
        // Places not yet looked up are only looked up while the map is showing.
        .task(id: store.contacts.hashValue) { await store.loadMap { showMap } }
    }

    /// One list of contacts: everyone, or one list.
    private func page(_ f: ListFilter) -> some View {
        let items = visible(for: f)
        let list = entries(items)
        // A–Z down the side, as in Contacts; not while searching or for a short list.
        let showIndex = query.isEmpty && list.count >= 12
        return ScrollViewReader { proxy in
        // Rows are only selectable in Select mode; otherwise iOS treats a tap as selecting the
        // row instead of opening the contact.
        // Only the ticks select (not the rows), so a tap on a row always opens its card.
        List {
            // People shown together are rows next to each other, with a “+” between them.
            ForEach(list) { e in
                ForEach(Array(e.members.enumerated()), id: \.element.id) { j, c in
                    let below = j < e.members.count - 1
                    let ticked = selecting && selection.contains(c.id)
                    HStack(spacing: 0) {
                    if selecting {
                        Button {
                            if ticked { selection.remove(c.id) } else { selection.insert(c.id) }
                        } label: {
                            Image(systemName: ticked ? "checkmark.circle.fill" : "circle")
                                .font(.app(.title2))
                                .foregroundStyle(ticked ? Color.accentColor : Color.secondary)
                                .frame(width: 40, alignment: .leading)
                                .frame(maxHeight: .infinity)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .transition(.move(edge: .leading).combined(with: .opacity))
                        .accessibilityLabel("Select \(c.displayName)")
                        .accessibilityAddTraits(ticked ? .isSelected : [])
                    }
                    Button { open(c.id) } label: {
                        HStack(spacing: 8) {
                            ContactRowView(contact: c, sortByFirst: sortByFirst, pairedBelow: below, current: opened != nil && shownId == c.id,
                                           holdPhoto: { startSelecting(c.id) })
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right")
                                .font(.app(.footnote, .semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .padding(.trailing, showIndex ? 12 : 0)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(RowButtonStyle())
                    }
                    .listRowBackground(ticked ? Theme.selected : Color.clear)
                    .listRowSeparator(below ? .hidden : .automatic, edges: .bottom)
                    .listRowSeparator(j > 0 ? .hidden : .automatic, edges: .top)
                    .swipeActions(edge: .leading, allowsFullSwipe: true) {
                        if !c.phone.isEmpty {
                            Button { if let u = Links.tel(c.phone) { openURL(u) } } label: { Label("Call", systemImage: "phone.fill") }
                                .tint(.green)
                            Button { if let u = Links.sms(c.phone) { openURL(u) } } label: { Label("Message", systemImage: "message.fill") }
                                .tint(.blue)
                        }
                    }
                    .contextMenu { quickActions(c) }
                }
            }
            if !items.isEmpty {
                Text("\(items.count) \(items.count == 1 ? "Contact" : "Contacts")")
                    .font(.app(.footnote))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
                    .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        // The list draws its own ticks; keep iOS’s edit-mode chrome out of it.
        .environment(\.editMode, .constant(.inactive))
        .scrollContentBackground(.hidden)
        .refreshable { await store.refresh(sync: true) }
        .overlay {
            if items.isEmpty {
                if !query.isEmpty {
                    ContentUnavailableView.search(text: query)
                } else if store.syncing {
                    ProgressView("Loading your contacts…")
                } else {
                    ContentUnavailableView(f == .all ? "No Contacts" : "No One in This List", systemImage: "person.crop.circle",
                                           description: Text(f == .all ? "Pull down to sync with Google." : "Add people from their contact card."))
                }
            }
        }
        // The scroll bar runs just left of the A–Z tab, so it isn’t hidden under it.
        .contentMargins(.trailing, showIndex ? 26 : 0, for: .scrollIndicators)
        .overlay(alignment: .trailing) {
            if showIndex {
                let letters = list.map { AlphaIndex.letter($0.lead.sortKey(byFirst: sortByFirst)) }
                AlphabetScrubber(available: Set(letters)) { l in
                    if let i = AlphaIndex.target(letters, pick: l) { proxy.scrollTo(list[i].id, anchor: .top) }
                }
                .padding(.vertical, 12)
            }
        }
        }
    }

    /// Log Updates sits over the list, in reach of a thumb. Out of the way while selecting or searching.
    private var showsTalk: Bool { !showMap && !selecting && !searching && !store.accounts.isEmpty }

    private var talkButton: some View {
        Button { showLog = true } label: {
            Image(systemName: "mic.fill")
                .font(.system(size: 21, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 56, height: 56)
                .background(Circle().fill(Theme.brand))
                .shadow(color: Theme.shadow.opacity(0.25), radius: 8, y: 3)
        }
        .buttonStyle(.plain)
        .padding(.bottom, 10)
        .accessibilityLabel("Log Updates")
        .accessibilityHint("Say who you saw and what’s new")
        .accessibilityIdentifier("log-updates")
    }

    private var tabStrip: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(tabs, id: \.self) { t in
                        tabChip(t).id(t)
                    }
                    if currentRef == nil { addTabMenu } else { addSublist }
                }
                .coordinateSpace(name: "tabstrip")
                .onPreferenceChange(TabFrames.self) { chipFrames = $0 }
                // The tab you’re holding floats above the row and follows your finger exactly.
                .overlay(alignment: .topLeading) {
                    if let d = tabDrag, let t = tabs.first(where: { pinnedRef($0) == d.ref }) {
                        chipLabel(t)
                            // Tab fills are translucent; give the floating one a solid base.
                            .background(Capsule().fill(Theme.card))
                            .scaleEffect(d.settling ? 1 : 1.08)
                            .shadow(color: .black.opacity(d.settling ? 0 : 0.2), radius: 8, y: 3)
                            .offset(x: d.x, y: d.y)
                            .allowsHitTesting(false)
                    }
                }
                .padding(.horizontal)
                .padding(.vertical, 8)
            }
            .scrollPosition($stripPosition)
            .onScrollGeometryChange(for: [CGFloat].self) { g in
                [g.contentOffset.x, g.containerSize.width, g.contentSize.width]
            } action: { _, v in
                stripOffset = v[0]
                stripViewport = v[1]
                stripContent = v[2]
            }
            .scrollDisabled(tabDrag != nil)

            .onChange(of: filter) { _, f in
                guard tabDrag == nil else { return }
                withAnimation { proxy.scrollTo(f, anchor: .center) }
            }
        }
    }

    private func chipLabel(_ t: ListFilter) -> some View {
        let on = t == filter
        // A list with a color is tinted with it, as its labels are; the one you’re on is filled.
        var color: String?
        if case let .list(accountId, id) = t { color = store.style(ListRef(accountId: accountId, id: id)).color }
        let fill = color == nil ? (on ? Theme.ink : Theme.card) : (on ? ListColor.solid(color) : ListColor.fill(color))
        let text = color == nil ? (on ? Theme.card : Color.primary) : (on ? ListColor.onSolid(color) : ListColor.ink(color))
        let edge = on ? Color.clear : (color == nil ? Theme.line : ListColor.edge(color))
        return Text(tabName(t))
            .font(.app(.subheadline, .medium))
            .lineLimit(1)
            .padding(.horizontal, 14)
            .frame(height: 32)
            // Raised chips on the paper.
            .background(Capsule().fill(fill))
            .overlay(Capsule().strokeBorder(edge, lineWidth: color == nil ? 0.5 : 0.75))
            .shadow(color: Theme.shadow.opacity(on ? 0.18 : 0.07), radius: on ? 4 : 2, y: 1)
            .foregroundStyle(text)
    }

    /// One tab. Tap to show it; press, hold and drag a pinned one to move it. In a list, holding
    /// a tab only opens its menu.
    private func tabChip(_ t: ListFilter) -> some View {
        let inSpace = currentRef != nil
        let ref = inSpace ? nil : pinnedRef(t)
        let held = ref != nil && tabDrag?.ref == ref
        return chipLabel(t)
            // While held, its slot stays open in the row and the floating copy is drawn on top.
            .opacity(held ? 0 : 1)
            .background(GeometryReader { g in
                Color.clear.preference(key: TabFrames.self, value: [t: g.frame(in: .named("tabstrip"))])
            })
            .contentShape(Capsule())
            .onTapGesture { withAnimation(.snappy) { filter = t } }
            // Press and hold a pinned tab, then drag. This is UIKit’s long press, which works
            // with the row’s scrolling: a swipe scrolls, a still hold picks the tab up.
            .gesture(HoldToDrag(enabled: ref != nil || (inSpace && t != .all)) {
                if let r = ref { startTabDrag(r) } else { UIImpactFeedbackGenerator(style: .medium).impactOccurred() }
            } changed: { dx in
                dragTab(to: dx)
            } ended: {
                if inSpace, case let .list(accountId, id) = t {
                    tabMenu = store.orderedLists.first { $0.ref == ListRef(accountId: accountId, id: id) }
                } else {
                    endTabDrag()
                }
            })
            .accessibilityAddTraits(t == filter ? [.isButton, .isSelected] : .isButton)
    }

    private func startTabDrag(_ ref: ListRef) {
        var widths: [ListRef: CGFloat] = [:]
        var firstSlot = CGFloat.greatestFiniteMagnitude
        for (t, f) in chipFrames {
            guard let r = pinnedRef(t) else { continue }
            widths[r] = f.width
            firstSlot = min(firstSlot, f.minX)
        }
        guard let me = chipFrames.first(where: { pinnedRef($0.key) == ref })?.value else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        withAnimation(.snappy(duration: 0.18)) {
            tabDrag = TabDragState(
                ref: ref, order: store.pinnedLists.map { $0.ref }, widths: widths,
                slotStart: firstSlot, startX: me.minX, y: me.minY
            )
        }
        Task { await autoScroll() }
    }

    private func dragTab(to dx: CGFloat) {
        guard var d = tabDrag, !d.settling else { return }
        d.translation = dx
        if abs(dx) > 8 { d.moved = true }
        tabDrag = d
        reflowTabs()
    }

    /// Neighbours make room as soon as the held tab’s leading edge reaches their middle.
    private func reflowTabs() {
        guard var d = tabDrag else { return }
        var moved = false
        for _ in 0..<d.order.count {
            guard let i = d.order.firstIndex(of: d.ref) else { break }
            let pos = d.slots(d.order)
            if i + 1 < d.order.count {
                let n = d.order[i + 1]
                if d.x + d.width > (pos[n] ?? 0) + (d.widths[n] ?? 0) / 2 {
                    d.order.swapAt(i, i + 1)
                    moved = true
                    continue
                }
            }
            if i > 0 {
                let p = d.order[i - 1]
                if d.x < (pos[p] ?? 0) + (d.widths[p] ?? 0) / 2 {
                    d.order.swapAt(i, i - 1)
                    moved = true
                    continue
                }
            }
            break
        }
        if moved {
            UISelectionFeedbackGenerator().selectionChanged()
            withAnimation(.snappy(duration: 0.22)) { tabDrag = d }
        }
    }

    /// Scrolls the row while the held tab is near either edge.
    private func autoScroll() async {
        while let d = tabDrag, !d.settling {
            try? await Task.sleep(nanoseconds: 16_000_000)
            guard var d = tabDrag, !d.settling, stripViewport > 0 else { continue }
            let edge: CGFloat = 44
            let left = d.x + 16 - stripOffset // 16: the row’s side padding
            let right = left + d.width
            var step: CGFloat = 0
            if right > stripViewport - edge { step = min(10, (right - (stripViewport - edge)) / 4 + 2) }
            if left < edge { step = -min(10, (edge - left) / 4 + 2) }
            let maxOffset = max(0, stripContent - stripViewport)
            let next = min(max(stripOffset + step, 0), maxOffset)
            let delta = next - stripOffset
            guard abs(delta) > 0.5 else { continue }
            stripOffset = next
            stripPosition.scrollTo(x: next)
            d.scrolled += delta
            tabDrag = d
            reflowTabs()
        }
    }

    /// Let go: the held tab settles into its slot, then the order is saved.
    private func endTabDrag() {
        guard var d = tabDrag, !d.settling else { return }
        let target = d.slots(d.order)[d.ref] ?? d.startX
        d.settling = true
        d.translation = target - d.startX - d.scrolled
        withAnimation(.snappy(duration: 0.2)) { tabDrag = d }
        let order = d.order
        let changed = order != store.pinnedLists.map { $0.ref }
        let held = d.moved || d.scrolled != 0 ? nil : store.pinnedLists.first { $0.ref == d.ref }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            if changed { store.pinned = order }
            tabDrag = nil
            if changed { Task { await store.savePinnedOrder() } }
            if let held { tabMenu = held }
        }
    }

    /// At the end of the tabs: pin another list as a tab, or make a new one.
    private var addTabMenu: some View {
        Menu {
            ForEach(store.accounts) { a in
                let lists = store.unpinnedLists.filter { $0.ref.accountId == a.id }
                Section(store.accounts.count > 1 ? (a.label ?? a.providerName) : "") {
                    ForEach(lists) { e in
                        Button { Task { await pinTab(e) } } label: {
                            Text(String(repeating: "    ", count: store.depth(of: e.ref)) + tabName(.list(accountId: e.ref.accountId, id: e.ref.id)))
                        }
                    }
                }
            }
            Section {
                Button { newTabName = "" } label: { Label("New List", systemImage: "plus") }
                    .disabled(store.accounts.isEmpty)
            }
        } label: { plusChip }
        .accessibilityLabel("Add a Tab")
    }

    /// In a list, the end of the tabs makes a new list inside its space.
    private var addSublist: some View {
        Button { newTabName = "" } label: { plusChip }
            .buttonStyle(.plain)
            .accessibilityLabel("New List")
    }

    private var plusChip: some View {
        Image(systemName: "plus")
            .font(.app(.subheadline, .semibold))
            .frame(width: 32, height: 32)
            .background(Circle().fill(Theme.card))
            .overlay(Circle().strokeBorder(Theme.line, lineWidth: 0.5))
            .shadow(color: Theme.shadow.opacity(0.07), radius: 2, y: 1)
            .foregroundStyle(Color.primary)
    }

    /// Pins the list as the last tab and shows it.
    private func pinTab(_ e: ListEntry) async {
        await store.setPinned(e.list, accountId: e.ref.accountId, true)
        withAnimation(.snappy) { filter = .list(accountId: e.ref.accountId, id: e.ref.id) }
    }

    /// A new list: inside the space you’re in, or as a pinned tab when you’re not in one.
    private func createTab(_ name: String) async {
        if let currentRef {
            let top = store.space(of: currentRef)
            guard !name.isEmpty, let list = await store.createList(name, accountId: top.accountId) else { return }
            await store.nest(ListRef(accountId: top.accountId, id: list.id), inside: top.id)
            withAnimation(.snappy) { filter = .list(accountId: top.accountId, id: list.id) }
            return
        }
        guard !name.isEmpty, let accountId = store.accounts.first?.id,
              let list = await store.createList(name, accountId: accountId) else { return }
        await pinTab(ListEntry(ref: ListRef(accountId: accountId, id: list.id), list: list))
    }

    private func pinnedRef(_ t: ListFilter) -> ListRef? {
        guard case let .list(accountId, id) = t else { return nil }
        let r = ListRef(accountId: accountId, id: id)
        return store.pinned.contains(r) ? r : nil
    }

    private var listsMenu: some View {
        Menu {
            Picker("Show", selection: $filter) {
                Text("All Contacts").tag(ListFilter.all)
                // In a list: only its space.
                ForEach(store.accounts.filter { currentRef == nil || $0.id == currentRef?.accountId }) { a in
                    ForEach(currentRef.map { store.spaceTree(of: $0) } ?? store.tree(store.orderedLists.filter { $0.ref.accountId == a.id }), id: \.entry.ref) { item in
                        let g = item.entry.list
                        let indent = String(repeating: "\u{2003}", count: item.depth)
                        let style = store.style(item.entry.ref)
                        let name = indent + (style.emoji.map { "\($0) " } ?? "") + (store.accounts.count > 1 ? "\(g.name) · \(a.label ?? a.providerName)" : g.name)
                        Group {
                            if let c = style.color {
                                Label { Text(name) } icon: { Image(uiImage: ListColor.dot(c)).renderingMode(.original) }
                            } else {
                                Text(name)
                            }
                        }
                        .tag(ListFilter.list(accountId: a.id, id: g.id))
                    }
                }
            }
            if hasDrafts(filter) {
                Toggle("Show Drafts", isOn: Binding(
                    get: { onlyDrafts(filter) || !hidesDrafts(filter) },
                    set: { on in
                        onlyDraftsIn = nil
                        setHidesDrafts(filter, !on)
                    }
                ))
                Toggle("Only Drafts", isOn: Binding(
                    get: { onlyDrafts(filter) },
                    set: { on in withAnimation(.snappy) { onlyDraftsIn = on ? filter : nil } }
                ))
            }
            if case let .list(accountId, id) = filter, !store.descendants(of: ListRef(accountId: accountId, id: id)).isEmpty {
                Toggle("Include Sublists", isOn: Binding(
                    get: { includesSublists(filter) },
                    set: { on in setIncludesSublists(filter, on) }
                ))
            }
            Divider()
            Button { compose = ComposeTarget(ids: visible.map(\.id)) } label: {
                Label(filter == .all ? "Message Everyone…" : "Message Everyone in \(tabName(filter))…", systemImage: "paperplane")
            }
            .disabled(visible.isEmpty)
            Button { comparing = true } label: { Label("Compare Lists…", systemImage: "square.on.square.dashed") }
                .disabled(store.accounts.allSatisfy { $0.groups.count < 2 })
            Button { showLists = true } label: { Label("Manage Lists…", systemImage: "list.bullet") }
            Button { showArchive = true } label: {
                Label(store.archived.isEmpty ? "Archived" : "Archived (\(store.archived.count))", systemImage: "archivebox")
            }
            Button { showSettings = true } label: { Label("Settings…", systemImage: "gearshape") }
        } label: {
            Text("Lists")
        }
    }

    @ViewBuilder
    private func quickActions(_ c: ContactRow) -> some View {
        if !c.phone.isEmpty {
            Button { if let u = Links.tel(c.phone) { openURL(u) } } label: { Label("Call", systemImage: "phone") }
            Button { if let u = Links.sms(c.phone) { openURL(u) } } label: { Label("Message", systemImage: "message") }
            Button { copyToClipboard(c.phone) } label: { Label("Copy \(c.phone)", systemImage: "doc.on.doc") }
        }
        if !c.email.isEmpty {
            Button { if let u = Links.mail(c.email) { openURL(u) } } label: { Label("Email", systemImage: "envelope") }
            Button { copyToClipboard(c.email) } label: { Label("Copy \(c.email)", systemImage: "doc.on.doc") }
        }
    }

    /// Selected people in the order they’re shown.
    /// Everyone ticked: whole rows from the list, or single people from the map.
    private var selectedIDs: [String] {
        if showTable { return visible.map(\.id).filter { selection.contains($0) } }
        var seen = Set<String>()
        return entries(visible).flatMap { e in
            e.members.filter { selection.contains(e.id) || selection.contains($0.id) }.map(\.id)
        }
        .filter { seen.insert($0).inserted }
    }

    // MARK: Map

    /// Points for the people shown, before filtering by address type.
    private var mappedAll: [MapPoint] {
        let ids = Set(visible.map(\.id))
        return store.mapPoints.filter { ids.contains($0.id) }
    }

    private var mappedPoints: [MapPoint] {
        mappedAll.filter { mapTypes.isEmpty || mapTypes.contains($0.type) }
    }

    private var mapPage: some View {
        let people = visible
        let all = mappedAll
        let order = ["home", "work", "other"]
        let types = Set(all.map(\.type)).sorted {
            let a = order.firstIndex(of: $0) ?? 9, b = order.firstIndex(of: $1) ?? 9
            return a != b ? a < b : $0 < $1
        }
        let shown = mappedPoints
        let frameKey = people.map(\.id).joined(separator: ",") + "|" + mapTypes.sorted().joined(separator: ",")
        return PeopleMapView(people: people, points: shown, selected: Set(selectedIDs), pins: store.pins,
                             onPin: { openPin = $0 }, frameKey: frameKey,
                             onTap: { ids in
                                 // In Select mode a tap ticks the person; otherwise it shows who it is.
                                 if selecting, ids.count == 1, let id = ids.first {
                                     if selection.contains(id) { selection.remove(id) } else { selection.insert(id) }
                                 } else {
                                     mapSpot = MapSpot(ids: ids)
                                 }
                             })
        .ignoresSafeArea(edges: .bottom)
        .overlay(alignment: .top) {
            if types.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        typeChip("All", on: mapTypes.isEmpty) { mapTypes = [] }
                        ForEach(types, id: \.self) { t in
                            typeChip(t.capitalized, on: mapTypes.contains(t)) {
                                if mapTypes.contains(t) { mapTypes.remove(t) } else { mapTypes.insert(t) }
                            }
                            .accessibilityIdentifier("map-type-\(t)")
                        }
                    }
                    .padding(.leading)
                    .padding(.trailing, 64)
                    .padding(.vertical, 8)
                }
            }
        }
        .overlay(alignment: .bottomLeading) {
            Text(mapStatus(people: people, shown: shown))
                .font(.app(.caption))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
                .padding(.leading, 12)
                .padding(.bottom, selecting ? 8 : 40)
        }
        .overlay(alignment: .topTrailing) {
            Button { addingPin = true } label: {
                Image(systemName: "mappin.and.ellipse")
                    .font(.app(.body, .semibold))
                    .frame(width: 40, height: 40)
                    .background(Circle().fill(Color(.systemBackground)))
                    .shadow(color: .black.opacity(0.15), radius: 3, y: 1)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Add Pin")
            .padding(.trailing, 12)
            .padding(.top, 8)
        }
        .sheet(isPresented: $addingPin) { AddPinSheet().presentationDetents([.medium, .large]) }
        .sheet(item: $openPin) { PinSheet(pin: $0).presentationDetents([.medium]) }
        .task(id: store.contacts.hashValue) { await store.loadMap { showMap } }
        .task { await store.loadPins() }
    }

    private func typeChip(_ title: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.app(.subheadline, .medium))
                .padding(.horizontal, 12)
                .frame(height: 30)
                .background(Capsule().fill(on ? Color.accentColor : Color(.systemBackground)))
                .foregroundStyle(on ? Color.white : Color.primary)
                .shadow(color: .black.opacity(0.12), radius: 2, y: 1)
        }
        .buttonStyle(.plain)
    }

    private func mapStatus(people: [ContactRow], shown: [MapPoint]) -> String {
        if !store.mapLoaded { return "Loading…" }
        let onMap = Set(shown.map(\.id)).count
        let placed = Set(store.mapPoints.map(\.id))
        var parts = ["\(onMap) \(onMap == 1 ? "person" : "people") on the map"]
        let without = people.filter { !placed.contains($0.id) && !store.mapFailed.contains($0.id) }.count
        if without > 0, store.mapPending == 0 { parts.append("\(without) without an address") }
        let notFound = people.filter { store.mapFailed.contains($0.id) && !placed.contains($0.id) }.count
        if notFound > 0 { parts.append("\(notFound) not found") }
        if store.mapStalled { parts.append("OpenStreetMap isn’t answering") }
        else if store.mapPending > 0 { parts.append("Finding \(store.mapPending) \(store.mapPending == 1 ? "place" : "places")…") }
        return parts.joined(separator: " · ")
    }

    /// Holding someone’s photo: start selecting, with them ticked.
    private func startSelecting(_ id: String) {
        guard !selecting else { return }
        withAnimation {
            editMode = .active
            selection = [id]
        }
    }

    private func endSelecting() {
        withAnimation {
            editMode = .inactive
            selection = []
        }
    }

    private func openDemoScreen() {
        // Demo runs start on the list unless they ask for the map.
        if store.demo { layout = store.demoScreen == "table" ? "table" : ["map", "mapspot"].contains(store.demoScreen ?? "") ? "map" : "list" }
        guard store.demo, opened == nil, let screen = store.demoScreen else { return }
        let ava = store.contacts.first { $0.givenName == "Ava" }?.id ?? store.contacts.first?.id
        switch screen {
        case "detail", "edit", "lists", "fields": if let ava { open(ava) }
        case "reminders": showReminders = true
        case "messages": showMessages = true
        case "together", "relate": open("demo-0")
        case "select":
            editMode = .active
            selection = Set(entries(visible).prefix(5).map(\.id).enumerated().filter { $0.offset != 2 }.map(\.element))
        case "compose", "review":
            compose = ComposeTarget(ids: visible.prefix(6).map(\.id))
        case "tab": filter = .list(accountId: "demo", id: "contactGroups/book")
        case "tabdrag":
            // A drag frozen part-way, for checking how it looks.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                startTabDrag(ListRef(accountId: "demo", id: "contactGroups/starred"))
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { dragTab(to: 70) }
            }
        case "map": showMap = true
        case "mapspot":
            showMap = true
            let hood = store.mapPoints.filter { $0.precision == "neighborhood" }.map(\.id)
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { mapSpot = MapSpot(ids: hood) }
        case "search":
            query = "ch"
            searching = true
        case "manage": showLists = true
        case "log": showLog = true
        case "settings": showSettings = true
        default: break
        }
    }
}

/// The “+” on the join between people shown together.
struct PairPlus: View {
    static let size: CGFloat = 16

    var body: some View {
        Image(systemName: "plus")
            .font(.system(size: 8, weight: .bold))
            .foregroundStyle(.secondary)
            .frame(width: Self.size, height: Self.size)
            .background(Circle().fill(Theme.card).shadow(color: .black.opacity(0.08), radius: 1, y: 1))
            .overlay(Circle().strokeBorder(Theme.line, lineWidth: 0.5))
            .accessibilityHidden(true)
    }
}

/// A row you tap to open: no styling of its own, just a light press.
struct RowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.6 : 1)
    }
}

/// Marks a contact that’s only in Ligature.
struct DraftTag: View {
    var body: some View {
        Text("Draft")
            .font(.app(.caption2, .medium))
            .foregroundStyle(Theme.brand)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .overlay(Capsule().strokeBorder(Theme.brand, style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
            .accessibilityLabel("Draft, only in Ligatures")
            .accessibilityIdentifier("draft-tag")
    }
}

struct ContactRowView: View {
    let contact: ContactRow
    let sortByFirst: Bool
    /// Shown together with the person in the next row: a “+” between their photos.
    var pairedBelow = false
    /// Their card is the one open.
    var current = false
    var holdPhoto: (() -> Void)?
    @Environment(\.photoSize) private var size

    var body: some View {
        HStack(spacing: 12) {
            Avatar(url: contact.photoUrl, initials: contact.initials, size: size)
                .overlay {
                    if contact.isDraft {
                        Circle().strokeBorder(Theme.brand, style: StrokeStyle(lineWidth: 1.5, dash: [3, 2.5])).padding(-3)
                    }
                }
                .overlay { if current { Circle().strokeBorder(Color.accentColor, lineWidth: 2.5).padding(-4) } }
                // Halfway to the next row’s photo (the list’s own row padding is about 8 points).
                .overlay(alignment: .bottom) { if pairedBelow { PairPlus().offset(y: PairPlus.size / 2 + 9) } }
                .gesture(HoldToSelect(enabled: holdPhoto != nil) { holdPhoto?() })
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    name.italic(contact.isDraft)
                    if contact.isDraft { DraftTag() }
                }
                if !contact.organization.isEmpty, !contact.givenName.isEmpty || !contact.familyName.isEmpty {
                    Text(contact.organization)
                        .font(.app(.subheadline))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        }
        .padding(.vertical, 1)
    }

    /// The part you sort by is bold, like in Contacts.
    private var name: Text {
        let first = contact.givenName
        let last = contact.familyName
        if first.isEmpty && last.isEmpty { return Text(contact.displayName.isEmpty ? "No Name" : contact.displayName).bold() }
        if first.isEmpty { return Text(last).bold() }
        if last.isEmpty { return Text(first).bold() }
        return sortByFirst ? Text(first).bold() + Text(" \(last)") : Text("\(first) ") + Text(last).bold()
    }
}

private struct TabFrames: PreferenceKey {
    static var defaultValue: [ListFilter: CGRect] = [:]
    static func reduce(value: inout [ListFilter: CGRect], nextValue: () -> [ListFilter: CGRect]) {
        value.merge(nextValue()) { $1 }
    }
}

/// How big photos are in the list and table; pinch to change it.
private struct PhotoSizeKey: EnvironmentKey { static let defaultValue: CGFloat = 36 }
extension EnvironmentValues {
    var photoSize: CGFloat {
        get { self[PhotoSizeKey.self] }
        set { self[PhotoSizeKey.self] = newValue }
    }
}
