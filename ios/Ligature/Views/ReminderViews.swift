import SwiftUI

/// The Reminders section of a contact.
struct RemindersSection: View {
    let id: String
    @Binding var editing: ReminderEditTarget?
    @Environment(Store.self) private var store
    /// Ticked a moment before they leave the list.
    @State private var ticked: Set<String> = []

    var body: some View {
        let items = store.reminders(of: id)
        CardSection(title: "Reminders", note: "Notifies you on this iPhone.") {
            ForEach(Array(items.enumerated()), id: \.element.id) { i, r in
                let isDone = ticked.contains(r.id)
                HStack(alignment: .top, spacing: 12) {
                    Button { complete(r) } label: {
                        Image(systemName: isDone ? "checkmark.circle.fill" : "circle")
                            .font(.app(.title3))
                            .foregroundStyle(isDone ? Color.accentColor : Color.secondary)
                            .frame(width: 28, height: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Mark done")
                    Button { editing = ReminderEditTarget(contactId: id, existing: r) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(Reminder.whenText(r.date))
                                .font(.app(.body, .medium))
                                .foregroundStyle(isDone ? Color.secondary : r.date <= .now ? Color.red : Color.primary)
                            if !r.note.isEmpty {
                                Text(r.note).font(.app(.subheadline)).foregroundStyle(.secondary)
                            }
                        }
                        .strikethrough(isDone)
                        .padding(.top, 3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                .cardRow(first: i == 0)
            }
            Button { editing = ReminderEditTarget(contactId: id, existing: nil) } label: {
                Label("Add Reminder", systemImage: "plus").font(.app(.body, .medium))
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.accentColor)
            .cardRow(first: items.isEmpty)
        }
    }

    private func complete(_ r: Reminder) {
        guard !ticked.contains(r.id) else { return }
        ticked.insert(r.id)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        Task {
            try? await Task.sleep(nanoseconds: 600_000_000)
            await store.completeReminder(r)
            ticked.remove(r.id)
        }
    }
}

struct ReminderEditTarget: Identifiable {
    let id = UUID()
    /// Nil for a new reminder whose people you choose.
    let contactId: String?
    let existing: Reminder?
    /// Opened from a notification’s Snooze… button.
    var snoozing = false
}

struct ReminderEditor: View {
    let contactId: String?
    let existing: Reminder?
    var snoozing = false
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    private let presets = ReminderPreset.all()
    /// A preset's ID, or "custom".
    @State private var choice: String
    @State private var date: Date
    @State private var note: String
    @State private var saving = false
    @State private var confirmDelete = false
    @FocusState private var noteFocused: Bool
    /// Who it’s for, when you’re choosing (one reminder each).
    @State private var people: [String] = []

    init(contactId: String?, existing: Reminder?, snoozing: Bool = false) {
        self.contactId = contactId
        self.existing = existing
        self.snoozing = snoozing
        let first = ReminderPreset.all().first!
        if snoozing {
            // The next whole hour, to start from.
            let next = Date(timeIntervalSinceReferenceDate: ((Date.now.timeIntervalSinceReferenceDate + 1800) / 3600).rounded(.up) * 3600)
            _choice = State(initialValue: "custom")
            _date = State(initialValue: next)
        } else {
            _choice = State(initialValue: existing == nil ? first.id : "custom")
            _date = State(initialValue: existing?.date ?? first.date)
        }
        _note = State(initialValue: existing?.note ?? "")
    }

    private var picking: Bool { contactId == nil && existing == nil }
    private var title: String { snoozing ? "Snooze" : picking ? "New Reminder" : existing == nil ? "Remind Me" : "Edit Reminder" }

    var body: some View {
        NavigationStack {
            Form {
                if picking {
                    Section(people.count > 1 ? "People" : "Person") {
                        ForEach(people, id: \.self) { id in
                            let c = store.row(id)
                            HStack(spacing: 10) {
                                Avatar(url: c?.photoUrl ?? "", initials: c?.initials ?? "?", size: 28)
                                Text(c?.displayName ?? "No Name")
                            }
                        }
                        .onDelete { people.remove(atOffsets: $0) }
                        NavigationLink {
                            PeoplePicker(selection: $people)
                        } label: {
                            Label(people.isEmpty ? "Choose People…" : "Add or Remove People…", systemImage: "person.crop.circle.badge.plus")
                                .foregroundStyle(Color.accentColor)
                        }
                    }
                }
                Section {
                    ForEach(presets) { p in
                        row(p.label, sub(p.date), selected: choice == p.id) {
                            choice = p.id
                            date = p.date
                        }
                    }
                    row("Custom", "Pick a date and time", selected: choice == "custom") { choice = "custom" }
                    if choice == "custom" {
                        DatePicker("When", selection: $date, displayedComponents: [.date, .hourAndMinute])
                            .datePickerStyle(.graphical)
                    }
                } header: {
                    Text("When")
                } footer: {
                    Text(Reminder.whenText(date))
                }
                Section("Note") {
                    TextField("What’s it about?", text: $note, axis: .vertical)
                        .lineLimit(3...10)
                        .focused($noteFocused)
                }
                if existing != nil {
                    Section {
                        Button("Delete Reminder", role: .destructive) { confirmDelete = true }
                    }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text(title).font(.app(.headline))
                        if let id = contactId ?? existing?.contactId, let name = store.row(id)?.displayName, !name.isEmpty {
                            Text(name).font(.app(.caption)).foregroundStyle(.secondary)
                        }
                    }
                }
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(snoozing ? "Snooze" : existing != nil ? "Save" : people.count > 1 ? "Add \(people.count)" : "Add") { save() }
                        .disabled(saving || (picking && people.isEmpty))
                }
            }
            .confirmationDialog("Delete this reminder?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    guard let existing else { return }
                    Task {
                        await store.removeReminder(existing)
                        dismiss()
                    }
                }
            }
        }
    }

    private func row(_ title: String, _ subtitle: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            withAnimation { action() }
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).foregroundStyle(Color.primary)
                    Text(subtitle).font(.app(.caption)).foregroundStyle(.secondary)
                }
                Spacer()
                if selected { Image(systemName: "checkmark").font(.app(.body, .semibold)).foregroundStyle(Color.accentColor) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// “Mon 9:00 AM” under a preset, or just the time when it’s today.
    private func sub(_ d: Date) -> String {
        let time = d.formatted(date: .omitted, time: .shortened)
        return Calendar.current.isDateInToday(d) ? time : "\(d.formatted(.dateTime.weekday(.abbreviated))) \(time)"
    }

    private func save() {
        saving = true
        Task {
            var ok = true
            // One reminder each, so each can be done or snoozed on its own.
            let ids = picking ? people : [contactId ?? existing?.contactId ?? ""]
            // Started from Reminders, which may be showing a list none of them are on.
            let hidden = picking && store.inboxPeople.map { $0.isDisjoint(with: ids) } == true
            for id in ids where ok {
                ok = await store.saveReminder(contactId: id, at: date, note: note, replacing: existing)
                if ok, picking { people.removeAll { $0 == id } }
            }
            saving = false
            if ok {
                dismiss()
                if hidden {
                    // Once the sheet is gone; an alert can’t show while it’s closing.
                    try? await Task.sleep(for: .milliseconds(600))
                    store.alert("Reminder Added", "It’s under All Contacts, not \(store.viewingName ?? "this list").")
                }
            }
        }
    }
}

/// Open reminders for everyone, or the chosen list, soonest first: Overdue, Today, Tomorrow, This Week, Later.
struct RemindersListView: View {
    @Environment(Store.self) private var store
    /// Whose card is open over this.
    @State private var card: String?
    @State private var editing: ReminderEditTarget?
    @State private var ticked: Set<String> = []

    private struct RemGroup: Identifiable {
        let id: String
        /// Today and Tomorrow show just the time.
        let timeOnly: Bool
        var items: [Reminder]
    }

    private func groups(now: Date) -> [RemGroup] {
        let cal = Calendar.current
        let start = cal.startOfDay(for: now)
        func day(_ n: Int) -> Date { cal.date(byAdding: .day, value: n, to: start)! }
        var out = [RemGroup(id: "Overdue", timeOnly: false, items: []), RemGroup(id: "Today", timeOnly: true, items: []),
                   RemGroup(id: "Tomorrow", timeOnly: true, items: []), RemGroup(id: "This Week", timeOnly: false, items: []),
                   RemGroup(id: "Later", timeOnly: false, items: [])]
        let listed = store.inboxPeople
        let known = Set(store.contacts.map(\.id)).filter { listed?.contains($0) ?? true }
        for r in store.reminders.filter({ !$0.done && known.contains($0.contactId) }).sorted(by: { $0.at < $1.at }) {
            let d = r.date
            let i = d <= now ? 0 : d < day(1) ? 1 : d < day(2) ? 2 : d < day(7) ? 3 : 4
            out[i].items.append(r)
        }
        return out.filter { !$0.items.isEmpty }
    }

    var body: some View {
        NavigationStack {
            TimelineView(.everyMinute) { context in
                let sections = groups(now: context.date)
                List {
                    ForEach(sections) { g in
                        Section {
                            ForEach(g.items) { r in row(r, timeOnly: g.timeOnly, now: context.date) }
                        } header: {
                            Text(g.id).foregroundStyle(g.id == "Overdue" ? Color.red : Color.secondary)
                        }
                    }
                }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)
                .background(Theme.paper)
                .overlay {
                    if sections.isEmpty {
                        ContentUnavailableView(store.viewingName.map { "No Reminders for \($0)" } ?? "No Reminders", systemImage: "bell",
                                               description: Text("Tap + to add one, or add one from a contact’s card."))
                    }
                }
            }
            .navigationTitle("Reminders")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) { ListSwitcher(title: "Reminders") }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { editing = ReminderEditTarget(contactId: nil, existing: nil) } label: { Image(systemName: "plus") }
                        .accessibilityLabel("New Reminder")
                }
            }
            .tabBar(shown: card == nil)
            .sheet(item: $editing) { t in ReminderEditor(contactId: t.contactId, existing: t.existing) }
        }
        .personCard($card)
    }

    private func row(_ r: Reminder, timeOnly: Bool, now: Date) -> some View {
        let person = store.row(r.contactId)
        let isDone = ticked.contains(r.id)
        return HStack(spacing: 12) {
            Button { complete(r) } label: {
                Image(systemName: isDone ? "checkmark.circle.fill" : "circle")
                    .font(.app(.title3))
                    .foregroundStyle(isDone ? Color.accentColor : Color.secondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Mark done")
            Button { card = r.contactId } label: {
                HStack(spacing: 10) {
                    Avatar(url: person?.photoUrl ?? "", initials: person?.initials ?? "?", size: 36)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(person?.displayName ?? "No Name").font(.app(.body, .medium)).lineLimit(1)
                            Text(timeOnly ? r.date.formatted(date: .omitted, time: .shortened) : Reminder.whenText(r.date, now: now))
                                .font(.app(.subheadline))
                                .foregroundStyle(r.date <= now && !isDone ? Color.red : Color.secondary)
                                .lineLimit(1)
                        }
                        if !r.note.isEmpty {
                            Text(r.note).font(.app(.subheadline)).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }
                    .strikethrough(isDone)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { Task { await store.removeReminder(r) } } label: { Label("Delete", systemImage: "trash") }
            Button { editing = ReminderEditTarget(contactId: r.contactId, existing: r) } label: { Label("Edit", systemImage: "pencil") }
        }
        .swipeActions(edge: .leading) {
            Button { complete(r) } label: { Label("Done", systemImage: "checkmark") }.tint(.green)
        }
        .contextMenu {
            Button { editing = ReminderEditTarget(contactId: r.contactId, existing: r) } label: { Label("Edit", systemImage: "pencil") }
            Button { complete(r) } label: { Label("Mark Done", systemImage: "checkmark") }
            Button(role: .destructive) { Task { await store.removeReminder(r) } } label: { Label("Delete", systemImage: "trash") }
        }
    }

    private func complete(_ r: Reminder) {
        guard !ticked.contains(r.id) else { return }
        ticked.insert(r.id)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        Task {
            try? await Task.sleep(nanoseconds: 600_000_000)
            await store.completeReminder(r)
            ticked.remove(r.id)
        }
    }
}

/// Choose any number of people, by searching. Ticked people come first.
struct PeoplePicker: View {
    @Binding var selection: [String]
    @Environment(Store.self) private var store
    @State private var query = ""

    var body: some View {
        let terms = query.lowercased().split(separator: " ").map(String.init)
        let people = store.contacts
            .filter { terms.isEmpty || terms.allSatisfy($0.search.contains) }
            .sorted { $0.displayName.localizedStandardCompare($1.displayName) == .orderedAscending }
        List(people) { c in
            let on = selection.contains(c.id)
            Button {
                if on { selection.removeAll { $0 == c.id } } else { selection.append(c.id) }
            } label: {
                HStack(spacing: 10) {
                    Avatar(url: c.photoUrl, initials: c.initials, size: 28)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(c.displayName.isEmpty ? "No Name" : c.displayName).foregroundStyle(Color.primary)
                        if !c.organization.isEmpty { Text(c.organization).font(.app(.subheadline)).foregroundStyle(.secondary) }
                    }
                    Spacer()
                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                        .font(.app(.title3))
                        .foregroundStyle(on ? Color.accentColor : Color.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pick-person")
            .accessibilityAddTraits(on ? .isSelected : [])
        }
        .listStyle(.plain)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search")
        .navigationTitle(selection.isEmpty ? "Choose People" : "\(selection.count) Chosen")
        .navigationBarTitleDisplayMode(.inline)
    }
}
