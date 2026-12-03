import SwiftUI

/// Opens a contact’s card (from a relationship, say). Set by the contacts list.
private struct OpenPersonKey: EnvironmentKey { static let defaultValue: (String) -> Void = { _ in } }
extension EnvironmentValues {
    var openPerson: (String) -> Void {
        get { self[OpenPersonKey.self] }
        set { self[OpenPersonKey.self] = newValue }
    }
}

/// A contact’s card over the list. Tap another photo down the left to show them instead;
/// pull the card down or swipe it to the right to put it away (the list shows through as it goes).
struct PersonView: View {
    let id: String
    /// Everyone shown in the list you came from, in order (people shown together are one entry).
    var order: [[String]] = []
    /// Room left of the card, so the list’s photos (and ticks) show and can be tapped.
    var leading: CGFloat = 0
    /// Whose card is showing.
    var onShow: (String) -> Void = { _ in }
    var onClose: () -> Void = {}
    @Environment(Store.self) private var store
    /// The entry shown (its first person, for people shown together).
    @State private var current: String
    /// How far the card is pulled down, and swiped to the right.
    @State private var pull: CGFloat = 0
    @State private var swipe: CGFloat = 0
    @State private var shown = false
    @State private var closing = false
    /// For people shown together: which of them the card shows.
    @State private var chosen: [String: String] = [:]

    init(id: String, order: [[String]] = [], leading: CGFloat = 0, onShow: @escaping (String) -> Void = { _ in },
         onClose: @escaping () -> Void = {}) {
        self.id = id
        self.order = order
        self.leading = leading
        self.onShow = onShow
        self.onClose = onClose
        let entry = order.first { $0.contains(id) }
        _current = State(initialValue: entry?.first ?? id)
        if let lead = entry?.first, lead != id { _chosen = State(initialValue: [lead: id]) }
    }

    private var members: [String] {
        order.first { $0.first == current } ?? [current]
    }

    /// Down off the screen, or off to the right after a swipe.
    private func closeCard(right: Bool = false, width: CGFloat = 0) {
        guard !closing else { return }
        closing = true
        withAnimation(.easeIn(duration: 0.22)) {
            if right { swipe = width } else { shown = false; pull = 0 }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) { onClose() }
    }

    var body: some View {
        GeometryReader { geo in
            let height = geo.size.height + geo.safeAreaInsets.top + geo.safeAreaInsets.bottom
            let width = geo.size.width - leading
            let away = max(pull / 300, swipe / max(width, 1))
            ZStack(alignment: .top) {
                // The list stays visible beside the card, a little dimmed; tap it to put the card away.
                // Not over the photos down the left, which stay tappable.
                // (Padded after the tap is set up, so taps on the photos reach the list.)
                Color.black.opacity(shown ? 0.14 * max(0, 1 - away) : 0)
                    .contentShape(Rectangle())
                    .onTapGesture { closeCard() }
                    .accessibilityLabel("Close")
                    .padding(.leading, leading)
                    .ignoresSafeArea()
                ContactDetailView(
                    id: chosen[current] ?? current,
                    onClose: { closeCard() },
                    members: members.compactMap { store.row($0) },
                    chosen: chosen[current] ?? current,
                    onChoose: { chosen[current] = $0 },
                    topInset: geo.safeAreaInsets.top,
                    onPull: { distance, released in
                        guard !closing else { return }
                        if released && distance > 50 { closeCard() } else { pull = released ? 0 : distance }
                    }
                )
                // A fresh card for each person, from the top.
                .id(current)
                .contentMargins(.bottom, 40, for: .scrollContent)
                .background { ZStack { Theme.cardGround; Theme.grain.blendMode(.multiply).accessibilityHidden(true) } }
                // Runs to the top of the screen, rounded like it; the bottom runs off the screen.
                .clipShape(UnevenRoundedRectangle(topLeadingRadius: 44, topTrailingRadius: 44, style: .continuous))
                .overlay(
                    UnevenRoundedRectangle(topLeadingRadius: 44, topTrailingRadius: 44, style: .continuous)
                        .stroke(Theme.line, lineWidth: 0.5)
                )
                // A grabber, so it reads as something you can pull down.
                .overlay(alignment: .top) {
                    Capsule().fill(Color.secondary.opacity(0.35)).frame(width: 40, height: 5).padding(.top, max(8, geo.safeAreaInsets.top - 10))
                        .accessibilityHidden(true)
                }
                .shadow(color: Theme.shadow.opacity(0.16), radius: 20, y: -2)
                // Swiped to the right, the card follows your finger; far or fast enough, it goes.
                .gesture(SwipeAway(
                    changed: { if !closing { swipe = $0 } },
                    ended: { distance, speed in
                        guard !closing else { return }
                        if distance > width * 0.3 || speed > 700 {
                            closeCard(right: true, width: width + 40)
                        } else {
                            withAnimation(.snappy) { swipe = 0 }
                        }
                    }
                ))
                // Pulled down from the top, the whole card follows your finger (its contents hold still inside it).
                .offset(x: swipe, y: pull * 1.7)
                .padding(.leading, leading)
                .ignoresSafeArea(edges: [.top, .bottom])
                // Slides up from the bottom when it opens, and back down when it closes.
                .offset(y: shown ? 0 : height)
            }
        }
        .onChange(of: chosen[current] ?? current, initial: true) { _, shown in onShow(shown) }
        // Tapping someone in the list while the card is open shows them straight away.
        .onChange(of: id) { _, next in
            let entry = order.first { $0.contains(next) }
            let lead = entry?.first ?? next
            if lead != next { chosen[lead] = next }
            current = lead
            pull = 0
        }
        .sensoryFeedback(.selection, trigger: current)
        .onAppear { withAnimation(.spring(response: 0.42, dampingFraction: 0.86)) { shown = true } }
    }
}

/// A pan to the right that starts only when it’s clearly sideways, so scrolling up and down is untouched.
/// (UIKit, since SwiftUI drags inside scroll views block scrolling on iOS 18.)
struct SwipeAway: UIGestureRecognizerRepresentable {
    let changed: (CGFloat) -> Void
    /// How far it went, and how fast it was moving when you let go.
    let ended: (CGFloat, CGFloat) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard let p = g as? UIPanGestureRecognizer else { return false }
            let v = p.velocity(in: p.view)
            return v.x > 0 && v.x > abs(v.y) * 1.5
        }
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            other.view is UIScrollView
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let g = UIPanGestureRecognizer()
        g.delegate = context.coordinator
        return g
    }

    func handleUIGestureRecognizerAction(_ g: UIPanGestureRecognizer, context: Context) {
        let x = max(0, g.translation(in: nil).x)
        switch g.state {
        case .changed: changed(x)
        case .ended: ended(x, g.velocity(in: nil).x)
        case .cancelled, .failed: ended(0, 0)
        default: break
        }
    }
}

/// The Relationships section of a contact.
struct RelationshipsSection: View {
    let id: String
    @Binding var editing: RelationshipEditTarget?
    @Environment(Store.self) private var store
    @Environment(\.openPerson) private var openPerson

    var body: some View {
        let rels = store.relationships(of: id)
        CardSection(title: "Relationships", note: "Only in Ligatures.") {
            ForEach(Array(rels.enumerated()), id: \.element.id) { i, r in
                let other = r.other(than: id)
                let person = store.contacts.first { $0.id == other }
                HStack(spacing: 10) {
                    Button { openPerson(other) } label: {
                        HStack(spacing: 10) {
                            Avatar(url: person?.photoUrl ?? "", initials: person?.initials ?? "?", size: 32)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(r.label(for: id)).font(.app(.caption)).foregroundStyle(.secondary)
                                Text(person?.displayName ?? "No Name")
                            }
                            Spacer()
                            if r.combined {
                                Text("Together")
                                    .font(.app(.caption, .medium))
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(Capsule().fill(Theme.paper))
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    Menu {
                        Button { editing = RelationshipEditTarget(me: id, existing: r) } label: { Label("Edit", systemImage: "pencil") }
                        Button(role: .destructive) { Task { await store.removeRelationship(r) } } label: { Label("Remove", systemImage: "trash") }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.app(.footnote, .semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Options for \(person?.displayName ?? "relationship")")
                }
                .cardRow(first: i == 0)
            }
            Button { editing = RelationshipEditTarget(me: id, existing: nil) } label: {
                Label("Add Relationship", systemImage: "plus").font(.app(.body, .medium))
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.accentColor)
            .cardRow(first: rels.isEmpty)
        }
    }
}

struct RelationshipEditTarget: Identifiable {
    let id = UUID()
    let me: String
    let existing: Relationship?
}

struct RelationshipEditor: View {
    let me: String
    let existing: Relationship?
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var other: String?
    @State private var role: RelationRole
    @State private var label: String
    @State private var together: Bool
    @State private var touched: Bool
    @State private var saving = false
    @State private var confirmRemove = false

    init(me: String, existing: Relationship?) {
        self.me = me
        self.existing = existing
        _other = State(initialValue: existing?.other(than: me))
        _role = State(initialValue: existing.map { RelationRole.of($0, me: me) } ?? .spouse)
        _label = State(initialValue: existing?.label ?? "")
        _together = State(initialValue: existing?.combined ?? true)
        _touched = State(initialValue: existing != nil)
    }

    private func person(_ id: String?) -> ContactRow? { id.flatMap { id in store.contacts.first { $0.id == id } } }
    private func first(_ c: ContactRow?) -> String {
        guard let c else { return "them" }
        return c.givenName.isEmpty ? c.displayName : c.givenName
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Person") {
                    if let o = person(other), existing != nil {
                        Text(o.displayName)
                    } else {
                        NavigationLink {
                            PersonPicker(exclude: me) { other = $0 }
                        } label: {
                            if let o = person(other) { Text(o.displayName) } else { Text("Choose…").foregroundStyle(Color.accentColor) }
                        }
                    }
                }
                Section {
                    Picker(other == nil ? "Who they are to \(first(person(me)))" : "\(first(person(other))) is \(first(person(me)))’s", selection: $role) {
                        ForEach(RelationRole.allCases) { Text($0.label).tag($0) }
                    }
                    if role == .other {
                        TextField("Relationship, like Godparent", text: $label)
                    }
                }
                Section {
                    Toggle("Show as One in the List", isOn: Binding(get: { together }, set: { together = $0; touched = true }))
                } footer: {
                    if together, other != nil { Text(preview) }
                }
                if existing != nil {
                    Section {
                        Button("Remove Relationship", role: .destructive) { confirmRemove = true }
                    }
                }
            }
            .navigationTitle(existing == nil ? "Add Relationship" : "Edit Relationship")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(existing == nil ? "Add" : "Save") { save() }
                        .disabled(other == nil || saving)
                }
            }
            .onChange(of: role) { _, r in if !touched { together = r.together } }
            .confirmationDialog("Remove this relationship?", isPresented: $confirmRemove, titleVisibility: .visible) {
                Button("Remove", role: .destructive) {
                    guard let existing else { return }
                    Task {
                        await store.removeRelationship(existing)
                        dismiss()
                    }
                }
            }
        }
    }

    /// The entry’s name once this joins them.
    private var preview: String {
        guard let other else { return "" }
        let (a, b) = role.otherIsA == true ? (other, me) : (me, other)
        var rels = store.relationships.filter { r in r.id != existing?.id && !((r.a == me && r.b == other) || (r.a == other && r.b == me)) }
        rels.append(Relationship(id: "preview", a: a, b: b, kind: role.kind, label: "", combined: true))
        let members = Together.groups(store.contacts, rels)[me] ?? []
        return "Shown as “\(Together.name(members))”."
    }

    private func save() {
        guard let other else { return }
        saving = true
        Task {
            let ok = await store.saveRelationship(me: me, other: other, role: role, label: label, together: together, replacing: existing)
            saving = false
            if ok { dismiss() }
        }
    }
}

/// Choose a contact by searching.
struct PersonPicker: View {
    let exclude: String
    let pick: (String) -> Void
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        let terms = query.lowercased().split(separator: " ").map(String.init)
        let people = store.contacts
            .filter { $0.id != exclude && (terms.isEmpty || terms.allSatisfy($0.search.contains)) }
            .sorted { $0.displayName.localizedStandardCompare($1.displayName) == .orderedAscending }
        List(people) { c in
            Button {
                pick(c.id)
                dismiss()
            } label: {
                HStack(spacing: 10) {
                    Avatar(url: c.photoUrl, initials: c.initials, size: 28)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(c.displayName.isEmpty ? "No Name" : c.displayName).foregroundStyle(Color.primary)
                        if !c.organization.isEmpty { Text(c.organization).font(.app(.subheadline)).foregroundStyle(.secondary) }
                    }
                }
            }
        }
        .listStyle(.plain)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search")
        .navigationTitle("Choose Person")
        .navigationBarTitleDisplayMode(.inline)
    }
}
