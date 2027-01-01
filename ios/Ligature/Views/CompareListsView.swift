import SwiftUI

/// Pick two or more lists and see who’s on each. Tap a list under a name to add or take off that
/// person, or use Add and Remove for everyone shown (or just the people you’ve ticked).
/// The same as on the web.
struct CompareListsView: View {
    /// A list to begin with, if any.
    var start: ListRef?
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var accountId: String?
    @State private var picked: [String] = []
    @State private var comparing = false
    @State private var started = false
    @State private var show = Show.all
    @State private var query = ""
    @State private var ticked = Set<String>()
    /// People changed while this is open, so they stay in sight even when they’re on none of the lists.
    @State private var kept = Set<String>()
    @State private var done: [Change] = []
    @State private var busy = false
    @State private var removing: Change?

    private enum Show: Hashable {
        case all, every, some, list(String)
    }

    private struct Change {
        let list: ContactList
        var ids: [String]
        let add: Bool
        var text = ""
    }

    var body: some View {
        NavigationStack {
            picker
                .navigationTitle("Compare Lists")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Compare") { compare() }
                            .bold()
                            .disabled(lists.count < 2)
                    }
                }
                .navigationDestination(isPresented: $comparing) { comparison }
        }
        .storeAlert()
        .onAppear {
            guard !started else { return }
            started = true
            if let start {
                accountId = start.accountId
                picked = [start.id]
            }
        }
    }

    // MARK: - Choosing lists

    private func choices(_ accountId: String) -> [(list: ContactList, depth: Int)] {
        store.nestedLists(for: accountId).filter { $0.list.id != "contactGroups/myContacts" }
    }

    /// The lists being compared, in the order they were picked.
    private var lists: [ContactList] {
        guard let accountId else { return [] }
        let all = store.lists(for: accountId)
        return picked.compactMap { id in all.first { $0.id == id } }
    }

    private var picker: some View {
        List {
            // Lists in different accounts can’t share people, so the first one picked settles the account.
            ForEach(store.accounts.filter { picked.isEmpty || $0.id == accountId }) { a in
                Section {
                    ForEach(choices(a.id), id: \.list.id) { item in
                        let on = accountId == a.id && picked.contains(item.list.id)
                        Button { pick(item.list.id, in: a.id) } label: {
                            HStack(spacing: 8) {
                                badge(item.list, in: a.id, large: true)
                                    .padding(.leading, CGFloat(min(item.depth, 8)) * 18)
                                Spacer()
                                if on { Image(systemName: "checkmark").foregroundStyle(Color.accentColor).fontWeight(.semibold) }
                            }
                            .contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(on ? .isSelected : [])
                        .accessibilityIdentifier("compare-pick-\(item.list.name)")
                    }
                } header: {
                    Text(store.accounts.count > 1 ? a.label ?? a.providerName : "Choose two or more")
                }
            }
        }
    }

    private func pick(_ id: String, in account: String) {
        if let i = picked.firstIndex(of: id), accountId == account {
            picked.remove(at: i)
        } else {
            if picked.isEmpty { accountId = account }
            picked.append(id)
        }
    }

    private func compare() {
        show = .all
        query = ""
        ticked = []
        kept = []
        done = []
        comparing = true
    }

    // MARK: - Who’s on what

    /// Everyone on any of the lists.
    private func everyone(_ lists: [ContactList]) -> [ContactRow] {
        let ids = Set(lists.map(\.id))
        return store.contacts
            .filter { $0.accountId == accountId && (kept.contains($0.id) || $0.groups.contains { ids.contains($0) }) }
            .map { (key: $0.sortKey(byFirst: false), row: $0) }
            .sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
            .map(\.row)
    }

    private func matches(_ c: ContactRow, _ show: Show, _ lists: [ContactList]) -> Bool {
        switch show {
        case .all: true
        case .every: lists.allSatisfy { c.groups.contains($0.id) }
        case .some: !lists.allSatisfy { c.groups.contains($0.id) }
        // With two lists, the people only on that one; with more, everyone on it.
        case let .list(id):
            c.groups.contains(id) && (lists.count > 2 || lists.allSatisfy { $0.id == id || !c.groups.contains($0.id) })
        }
    }

    private func label(_ s: Show, _ lists: [ContactList]) -> String {
        switch s {
        case .all: "Everyone"
        case .every: lists.count == 2 ? "On both" : "On all \(lists.count)"
        case .some: "Not on all"
        case let .list(id): (lists.count > 2 ? "On " : "Only ") + (lists.first { $0.id == id }?.name ?? "")
        }
    }

    private var comparison: some View {
        let lists = self.lists
        let all = everyone(lists)
        let words = query.lowercased().split(separator: " ")
        let shown = all.filter { c in
            let text = "\(c.displayName) \(c.organization)".lowercased()
            return matches(c, show, lists) && words.allSatisfy { text.contains($0) }
        }
        // Only ever people in sight.
        let chosen = shown.filter { ticked.contains($0.id) }
        let who = chosen.isEmpty ? shown : chosen
        return List {
            Section {
                ForEach(shown) { c in row(c, lists) }
            } header: {
                VStack(alignment: .leading, spacing: 8) {
                    showMenu(all, lists)
                    Text(chosen.isEmpty
                        ? "Add and Remove apply to everyone shown. Tap names to choose specific people."
                        : "Add and Remove apply to the \(chosen.count == 1 ? "person" : "\(chosen.count) people") you ticked.")
                        .font(.app(.footnote))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .textCase(nil)
                .padding(.bottom, 4)
            }
        }
        .overlay { if shown.isEmpty { Text("Nobody here.").foregroundStyle(.secondary) } }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search")
        .navigationTitle("Compare Lists")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .interactiveDismissDisabled(busy)
        .safeAreaInset(edge: .bottom, spacing: 0) { status }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(busy) }
            ToolbarItemGroup(placement: .bottomBar) {
                changeMenu("Add to", lists, add: true, who)
                Spacer()
                if busy { ProgressView() }
                Spacer()
                changeMenu("Remove from", lists, add: false, who)
            }
        }
        .confirmationDialog(
            "Remove \(Self.people(removing?.ids.count ?? 0)) from “\(removing?.list.name ?? "")”?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible, presenting: removing
        ) { r in
            Button("Remove", role: .destructive) { Task { await change(r.list, r.ids, add: false) } }
        } message: { _ in
            Text("They stay in your contacts and on their other lists.")
        }
    }

    private func showMenu(_ all: [ContactRow], _ lists: [ContactList]) -> some View {
        let views: [Show] = [.all, .every] + (lists.count > 2 ? [.some] : []) + lists.map { .list($0.id) }
        func title(_ s: Show) -> String { "\(label(s, lists)) (\(all.filter { matches($0, s, lists) }.count))" }
        return Menu {
            Picker("Show", selection: Binding(get: { show }, set: { show = $0; ticked = [] })) {
                ForEach(views, id: \.self) { Text(title($0)).tag($0) }
            }
        } label: {
            HStack(spacing: 4) {
                Text(title(show)).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 11, weight: .semibold))
            }
            .font(.app(.subheadline, .semibold))
            .frame(minHeight: 32)
        }
        .accessibilityIdentifier("compare-show")
    }

    private func row(_ c: ContactRow, _ lists: [ContactList]) -> some View {
        let on = ticked.contains(c.id)
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                if on { ticked.remove(c.id) } else { ticked.insert(c.id) }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 20))
                        .foregroundStyle(on ? Color.accentColor : Color(.tertiaryLabel))
                    Avatar(url: c.photoUrl, initials: c.initials, size: 32)
                    Text(c.displayName.isEmpty ? "No name" : c.displayName).foregroundStyle(Color.primary)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .accessibilityAddTraits(on ? .isSelected : [])
            FlowLayout(spacing: 6) {
                ForEach(lists) { l in membership(c, l) }
            }
            .padding(.leading, 30)
        }
        .buttonStyle(.borderless) // each button in the row takes its own taps
        .padding(.vertical, 2)
    }

    /// One list under a name: in its color with a check when they’re on it, plain with a plus when not.
    private func membership(_ c: ContactRow, _ l: ContactList) -> some View {
        let on = c.groups.contains(l.id)
        let style = on ? store.style(ListRef(accountId: c.accountId, id: l.id)) : ListStyle(accountId: c.accountId, id: l.id)
        return Button { Task { await change(l, [c.id], add: !on) } } label: {
            HStack(spacing: 5) {
                Image(systemName: on ? "checkmark" : "plus").font(.system(size: 10, weight: .bold))
                Text(l.name).lineLimit(1)
            }
            .font(.app(size: 14, weight: .medium))
            .foregroundStyle(on ? ListColor.ink(style.color) : Color(.secondaryLabel))
            .padding(.horizontal, 10)
            .frame(height: 30)
            .background(Capsule().fill(on ? ListColor.fill(style.color) : Theme.card))
            .overlay(Capsule().strokeBorder(on ? ListColor.edge(style.color) : Theme.line, style: StrokeStyle(lineWidth: 1, dash: on ? [] : [3, 3])))
            .contentShape(Capsule())
        }
        .disabled(busy)
        .accessibilityLabel("\(c.displayName) on \(l.name)")
        .accessibilityValue(on ? "Yes" : "No")
    }

    // MARK: - Adding and removing

    private static func people(_ n: Int) -> String { n == 1 ? "1 person" : "\(n) people" }

    private func changeMenu(_ title: String, _ lists: [ContactList], add: Bool, _ who: [ContactRow]) -> some View {
        Menu(title) {
            ForEach(lists) { l in
                let ids = who.filter { $0.groups.contains(l.id) != add }.map(\.id)
                Button("\(l.name) (\(ids.count))", role: add ? nil : .destructive) {
                    if add || ids.count == 1 {
                        Task { await change(l, ids, add: add) }
                    } else {
                        removing = Change(list: l, ids: ids, add: false)
                    }
                }
                .disabled(ids.isEmpty)
            }
        }
        .disabled(busy || who.isEmpty)
    }

    @ViewBuilder
    private var status: some View {
        if let last = done.last {
            HStack {
                Text(last.text).lineLimit(2)
                Spacer()
                Button("Undo") { Task { await undo() } }.disabled(busy).fontWeight(.semibold)
            }
            .font(.app(.subheadline))
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .softCard(radius: 14)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
        }
    }

    /// Returns the people done: all of them, unless part of a big change failed.
    private func send(_ list: ContactList, _ ids: [String], add: Bool) async -> [String] {
        guard let accountId else { return [] }
        busy = true
        defer { busy = false }
        var sent: [String] = []
        // The server takes up to 1000 at a time.
        for i in stride(from: 0, to: ids.count, by: 500) {
            let part = Array(ids[i..<min(i + 500, ids.count)])
            guard await store.setMembership(part, list: list, accountId: accountId, add: add) else { break }
            sent += part
        }
        return sent
    }

    private func change(_ list: ContactList, _ ids: [String], add: Bool) async {
        guard !busy, !ids.isEmpty else { return }
        kept.formUnion(ids)
        let sent = await send(list, ids, add: add)
        guard !sent.isEmpty else { return }
        let who = sent.count == 1 ? store.row(sent[0])?.displayName ?? "1 person" : Self.people(sent.count)
        done.append(Change(list: list, ids: sent, add: add, text: add ? "Added \(who) to \(list.name)." : "Removed \(who) from \(list.name)."))
    }

    private func undo() async {
        guard !busy, let last = done.last else { return }
        let back = Set(await send(last.list, last.ids, add: !last.add))
        done[done.count - 1].ids.removeAll { back.contains($0) }
        if done[done.count - 1].ids.isEmpty { done.removeLast() }
    }

    private func badge(_ l: ContactList, in accountId: String, large: Bool) -> some View {
        ListBadge(name: l.name, style: store.style(ListRef(accountId: accountId, id: l.id)), large: large)
    }
}
