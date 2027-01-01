import SwiftUI

enum AppTab: String, CaseIterable, Identifiable {
    case contacts, messages, reminders
    var id: String { rawValue }
    var title: String { rawValue.capitalized }
    var icon: String {
        switch self {
        case .contacts: "person.crop.circle"
        case .messages: "bubble.left.and.bubble.right"
        case .reminders: "bell"
        }
    }
}

/// Which tab is showing, and whether Log Updates is open over it.
@MainActor
@Observable
final class TabsModel {
    var current: AppTab = .contacts
    var logging = false
}

/// The signed-in app: Contacts, Messages and Reminders, with our own bar along the bottom.
/// Each tab keeps its place while you’re in another.
struct MainView: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var tabs = TabsModel()
    @State private var snoozing: ReminderEditTarget?

    private struct Looking: Hashable {
        let active: Bool
        let mac: String
    }

    var body: some View {
        // Each screen draws the bar itself (`tabBar`), so a conversation or a card covers it.
        // The system’s own bar stays hidden: it has no place for a button that isn’t a tab.
        TabView(selection: $tabs.current) {
            ContactsListView().toolbar(.hidden, for: .tabBar).tag(AppTab.contacts)
            MessagesListView().toolbar(.hidden, for: .tabBar).tag(AppTab.messages)
            RemindersListView().toolbar(.hidden, for: .tabBar).tag(AppTab.reminders)
        }
        .environment(tabs)
        .sheet(isPresented: $tabs.logging) {
            LogUpdatesView(accountId: store.viewingRef?.accountId)
        }
        .sheet(item: $snoozing) { t in ReminderEditor(contactId: t.contactId, existing: t.existing, snoozing: true) }
        // Snooze… on a notification: choose the new time here.
        .onChange(of: store.snoozeRequest, initial: true) { _, id in
            guard let id else { return }
            store.snoozeRequest = nil
            Task {
                if !store.reminders.contains(where: { $0.id == id }) { await store.loadReminders() }
                guard let r = store.reminders.first(where: { $0.id == id }) else { return }
                snoozing = ReminderEditTarget(contactId: r.contactId, existing: r, snoozing: true)
            }
        }
        // Tapping a reminder’s notification opens their card, which Contacts does.
        .onChange(of: store.openRequest, initial: true) { _, id in
            if id != nil { tabs.current = .contacts }
        }
        // Keeps the unread dot current from the other tabs; Messages looks more often while it shows.
        .task(id: Looking(active: phase == .active, mac: store.macMessages)) {
            while phase == .active, !Task.isCancelled {
                await store.inbox.peek()
                try? await Task.sleep(for: .seconds(60))
            }
        }
        .onAppear {
            guard store.demo else { return }
            switch store.demoScreen {
            case "messages": tabs.current = .messages
            case "reminders": tabs.current = .reminders
            case "log": tabs.logging = true
            default: break
            }
        }
    }
}

/// Contacts, Messages and Reminders, then the microphone for Log Updates.
private struct AppTabBar: View {
    @Environment(Store.self) private var store
    @Environment(TabsModel.self) private var tabs

    var body: some View {
        // A reminder can come due while you’re looking.
        TimelineView(.everyMinute) { context in
            HStack(spacing: 0) {
                ForEach(AppTab.allCases) { tab($0, now: context.date) }
                mic
            }
        }
        .frame(height: 54)
        .background(.bar)
        .overlay(alignment: .top) { Theme.line.frame(height: 0.5) }
    }

    private func tab(_ t: AppTab, now: Date) -> some View {
        let on = tabs.current == t
        let note = note(t, now: now)
        return Button { tabs.current = t } label: {
            VStack(spacing: 3) {
                Image(systemName: t.icon)
                    .symbolVariant(on ? .fill : .none)
                    .font(.system(size: 20, weight: .medium))
                    .frame(height: 24)
                    .overlay(alignment: .topTrailing) {
                        if note != nil {
                            Circle().fill(t == .reminders ? Color.red : Color.accentColor).frame(width: 8, height: 8).offset(x: 4, y: -1)
                        }
                    }
                Text(t.title).font(.app(size: 11, weight: on ? .semibold : .medium)).lineLimit(1)
            }
            .foregroundStyle(on ? Color.accentColor : Color.secondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(t.title)
        .accessibilityValue(note ?? "")
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("tab-\(t.rawValue)")
    }

    /// Why a tab has a dot, if it does.
    private func note(_ t: AppTab, now: Date) -> String? {
        switch t {
        case .contacts: nil
        case .messages: store.inbox.hasUnread ? "Unread messages" : nil
        case .reminders: overdue(now) ? "Some overdue" : nil
        }
    }

    /// Like Reminders itself, only for the chosen list.
    private func overdue(_ now: Date) -> Bool {
        let people = store.inboxPeople
        return store.reminders.contains { !$0.done && $0.date <= now && (people?.contains($0.contactId) ?? (store.row($0.contactId) != nil)) }
    }

    private var mic: some View {
        Button { tabs.logging = true } label: {
            Image(systemName: "mic.fill")
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .background(Circle().fill(Theme.brand))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(store.accounts.isEmpty)
        .accessibilityLabel("Log Updates")
        .accessibilityHint("Say who you saw and what’s new")
        .accessibilityIdentifier("log-updates")
    }
}

/// The title of Messages and Reminders: names the list they’re showing, and switches it for the whole app.
struct ListSwitcher: View {
    let title: String
    @Environment(Store.self) private var store

    var body: some View {
        Menu {
            Picker("Show", selection: Binding(get: { store.viewing }, set: { v in withAnimation(.snappy) { store.viewing = v } })) {
                Text("All Contacts").tag(ListFilter.all)
                ForEach(store.accounts) { a in
                    ForEach(choices(a), id: \.list.id) { item in
                        choice(item.list, depth: item.depth, in: a)
                            .tag(ListFilter.list(accountId: a.id, id: item.list.id))
                    }
                }
            }
        } label: {
            VStack(spacing: 1) {
                Text(title).font(.app(.subheadline, .semibold)).foregroundStyle(Color.primary)
                HStack(spacing: 4) {
                    Text(current).font(.app(.footnote, .medium)).lineLimit(1)
                    Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
                }
                .foregroundStyle(store.viewing == .all ? Color.secondary : Color.accentColor)
            }
            .contentShape(Rectangle())
        }
        .accessibilityLabel("\(title), \(store.viewingName ?? "All Contacts")")
        .accessibilityHint("Choose a list")
        .accessibilityIdentifier("list-switcher")
    }

    /// Every top-level list, and the lists inside the one you’re in.
    private func choices(_ a: Account) -> [(list: ContactList, depth: Int)] {
        let here = store.viewingRef.map { store.space(of: $0) }
        return store.nestedLists(for: a.id).filter { item in
            item.depth == 0 || (here != nil && store.space(of: ListRef(accountId: a.id, id: item.list.id)) == here)
        }
    }

    @ViewBuilder
    private func choice(_ list: ContactList, depth: Int, in a: Account) -> some View {
        let style = store.style(ListRef(accountId: a.id, id: list.id))
        let marked = style.emoji.map { "\($0) \(list.name)" } ?? list.name
        let name = Store.indented(marked, depth: depth) + (store.accounts.count > 1 ? " · \(a.label ?? a.providerName)" : "")
        if let c = style.color {
            Label { Text(name) } icon: { Image(uiImage: ListColor.dot(c)).renderingMode(.original) }
        } else {
            Text(name)
        }
    }

    private var current: String {
        guard let r = store.viewingRef else { return "All Contacts" }
        return (store.style(r).emoji.map { "\($0) " } ?? "") + (store.viewingName ?? "")
    }
}

private struct TabBarInset: ViewModifier {
    let shown: Bool
    /// The bar would otherwise ride up on top of the keyboard.
    @State private var typing = false

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) { if shown, !typing { AppTabBar() } }
            // If it went away while another tab or screen was showing.
            .onAppear { typing = false }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in typing = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in typing = false }
    }
}

extension View {
    /// The tab bar under a tab’s first screen. Goes inside its NavigationStack, so what’s pushed covers it.
    func tabBar(shown: Bool = true) -> some View { modifier(TabBarInset(shown: shown)) }

    /// Someone’s card over a whole tab. Close it and you’re where you were.
    func personCard(_ id: Binding<String?>) -> some View {
        overlay {
            if let who = id.wrappedValue {
                PersonView(id: who, onClose: { id.wrappedValue = nil })
                    .environment(\.openPerson) { id.wrappedValue = $0 }
            }
        }
    }
}
