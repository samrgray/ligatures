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
    let contactId: String
    let existing: Reminder?
}

struct ReminderEditor: View {
    let contactId: String
    let existing: Reminder?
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

    init(contactId: String, existing: Reminder?) {
        self.contactId = contactId
        self.existing = existing
        let first = ReminderPreset.all().first!
        _choice = State(initialValue: existing == nil ? first.id : "custom")
        _date = State(initialValue: existing?.date ?? first.date)
        _note = State(initialValue: existing?.note ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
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
            .navigationTitle(existing == nil ? "Remind Me" : "Edit Reminder")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 0) {
                        Text(existing == nil ? "Remind Me" : "Edit Reminder").font(.app(.headline))
                        if let name = store.row(contactId)?.displayName, !name.isEmpty {
                            Text(name).font(.app(.caption)).foregroundStyle(.secondary)
                        }
                    }
                }
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(existing == nil ? "Add" : "Save") { save() }.disabled(saving)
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
            let ok = await store.saveReminder(contactId: contactId, at: date, note: note, replacing: existing)
            saving = false
            if ok { dismiss() }
        }
    }
}
