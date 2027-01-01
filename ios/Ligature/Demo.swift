import UIKit
import Foundation

/// Sample data for the demo build (launched with `-demo`), used for screenshots and for
/// trying the app without a server. Nothing here touches the network.
extension Store {
    func loadDemo() {
        let lists = [
            ContactList(id: "contactGroups/starred", name: "Favorites", system: true),
            ContactList(id: "contactGroups/book", name: "Book Club", system: false),
            ContactList(id: "contactGroups/family", name: "Family", system: true),
            ContactList(id: "contactGroups/neighbors", name: "Neighbors", system: false),
            ContactList(id: "contactGroups/work", name: "Work", system: false),
        ]
        macMessages = "on"
        accounts = [Account(id: "demo", provider: "google", providerName: "Google", label: "Google", canEmail: true, canReadEmail: true, lastSyncedAt: Date().timeIntervalSince1970 * 1000, groups: lists)]
        fields = [
            FieldDef(id: "say", label: "Pronunciation", type: "text", key: "pronunciation"),
            FieldDef(id: "met", label: "How we met", type: "text"),
            FieldDef(id: "follow", label: "Follow up", type: "date"),
            FieldDef(id: "interests", label: "Interests", type: "text"),
            FieldDef(id: "hood", label: "Neighborhood", type: "text", key: "neighborhood"),
            FieldDef(id: "notes", label: "Private notes", type: "longtext"),
            FieldDef(id: "signal", label: "On Signal", type: "checkbox", key: "signal"),
            FieldDef(id: "signalUser", label: "Signal username", type: "text", key: "signal_username"),
            FieldDef(id: "seen", label: "Last seen", type: "date", key: "last_seen"),
            FieldDef(id: "seenAt", label: "Last seen at", type: "text", key: "last_seen_at"),
            FieldDef(id: "gate", label: "Gate code", type: "text", accountId: "demo", listId: "contactGroups/neighbors", listName: "Neighbors"),
        ]
        let people: [(String, String, String, String, [String])] = [
            ("Zoe", "Abernathy", "", "", ["contactGroups/family"]),
            ("Jonah", "Albrecht", "Albrecht Design", "Founder", ["contactGroups/book"]),
            ("Rosa", "Alvarez", "", "", ["contactGroups/neighbors", "contactGroups/starred"]),
            ("Will", "Ashby", "Ashby Insurance", "Agent", []),
            ("Marco", "Bellini", "Trattoria Bellini", "Owner", ["contactGroups/book"]),
            ("Eli", "Brandt", "Brandt Legal", "Attorney", []),
            ("Imani", "Brooks", "Lincoln Elementary", "Teacher", ["contactGroups/neighbors"]),
            ("Ava", "Chen", "Northwind Studio", "Design Lead", ["contactGroups/work", "contactGroups/starred"]),
            ("Yusuf", "Demir", "Demir Imports", "", []),
            ("Aaron", "Diaz", "Diaz & Co.", "", ["contactGroups/work"]),
            ("Paul", "Dubois", "Atelier M", "Chef", []),
            ("Wren", "Ellis", "Fieldwork", "Producer", ["contactGroups/work"]),
            ("Isaac", "Feld", "Feld Physical Therapy", "", []),
            ("Noah", "Fischer", "Fischer Dental", "Dentist", []),
            ("Olivia", "Grant", "Grant Realty", "", ["contactGroups/neighbors"]),
            ("Nadia", "Haddad", "", "", ["contactGroups/book"]),
            ("Devon", "Hale", "Hale Builders", "", []),
            ("Quinn", "Harper", "Harper Coaching", "Coach", []),
            ("Zane", "Holloway", "Holloway Cycles", "", ["contactGroups/neighbors"]),
            ("Dana", "Kim", "", "", ["contactGroups/family"]),
            ("Lena", "Kowalski", "", "", ["contactGroups/family"]),
            ("Uma", "Krishnan", "Harbor Health", "", []),
            ("Sofia", "Lindqvist", "Nordic Supply", "", []),
            ("Theo", "Marsh", "Marsh Woodworks", "Carpenter", []),
        ]
        contacts = people.enumerated().map { i, p in
            let (first, last, org, title, groups) = p
            let email = "\(first.lowercased()).\(last.lowercased())@example.com"
            let phone = String(format: "(503) 555-01%02d", i + 10)
            var fields: [String: String] = [:]
            if i % 3 == 0 { fields["met"] = ["Design Week", "Neighbors", "College", "Book club"][i % 4] }
            if i % 4 == 1 { fields["signal"] = "1" }
            if i == 4 { fields["say"] = "mar-KOH bel-LEE-nee" }
            if i == 7 { fields["follow"] = "2026-11-02"; fields["interests"] = "Ceramics, trail running" }
            return ContactRow(
                id: "demo-\(i)", accountId: "demo", givenName: first, familyName: last, displayName: "\(first) \(last)",
                organization: org, title: title, email: email, phone: phone, photoUrl: Self.demoPhoto(first),
                search: "\(first) \(last) \(org) \(email) \(phone)".lowercased(), groups: groups, fields: fields, draft: i == 4 ? true : nil,
                created: i % 3 == 0 ? Date(timeIntervalSinceNow: -Double((i * 7919) % 400 + 30) * 86400).ISO8601Format() : nil,
                modified: Date(timeIntervalSinceNow: -Double((i * 7919) % 400) * 86400).ISO8601Format()
            )
        }
        for c in contacts { details[c.id] = demoDetail(c) }
        // Around Portland, Oregon: most at a street address, a few only by neighborhood or city.
        mapPoints = contacts.enumerated().compactMap { i, c in
            if i % 7 == 6 { return nil }
            let lat = 45.52 + Double((i * 37) % 23) / 23 * 0.16 - 0.08
            let lng = -122.66 + Double((i * 53) % 29) / 29 * 0.2 - 0.1
            if i % 5 == 4 { return MapPoint(id: c.id, label: "home", precision: "neighborhood", lat: 45.4638, lng: -122.6530, text: "Sellwood, Portland, OR") }
            if i % 9 == 8 { return MapPoint(id: c.id, label: "home", precision: "city", lat: 45.5152, lng: -122.6784, text: "Portland, OR") }
            return MapPoint(id: c.id, label: i % 4 == 1 ? "work" : "home", precision: "address", lat: lat, lng: lng, text: "")
        }
        // Some with a company have a work address too, downtown.
        for (i, c) in contacts.enumerated() where Self.demoWorks(c) {
            mapPoints.append(MapPoint(id: c.id, label: "work", precision: "address", lat: 45.5189, lng: -122.6795 + Double(i % 5) * 0.002,
                                      text: "\(200 + i * 7) SW Morrison St, Portland, OR 97204"))
        }
        mapLoaded = true
        pins = [Pin(id: "demo-pin", label: "Washington Park", address: "Washington Park, Portland, OR", lat: 45.5100, lng: -122.7160)]
        // Zoe and Rosa show as one; Eli is Zoe’s son, shown on his own.
        relationships = [
            Relationship(id: "demo-r1", a: "demo-0", b: "demo-2", kind: "spouse", label: "", combined: true),
            Relationship(id: "demo-r2", a: "demo-0", b: "demo-5", kind: "parent", label: "", combined: false),
        ]
        func at(_ days: Int, _ hour: Int) -> Double {
            if hour < 0 { return (Date.now.timeIntervalSince1970 + Double(hour) * 3600) * 1000 }
            let d = Calendar.current.date(byAdding: .day, value: days, to: Calendar.current.startOfDay(for: .now))!
            return d.addingTimeInterval(Double(hour) * 3600).timeIntervalSince1970 * 1000
        }
        reminders = [
            Reminder(id: "demo-rem", contactId: "demo-0", at: at(2, 9), note: "Ask how the move went", done: false),
            Reminder(id: "demo-rem2", contactId: "demo-3", at: at(0, -1), note: "Send the book club pick", done: false),
            Reminder(id: "demo-rem3", contactId: "demo-7", at: at(1, 18), note: "", done: false),
            Reminder(id: "demo-rem4", contactId: "demo-11", at: at(16, 10), note: "Birthday dinner: book a table", done: false),
        ]
        listStyles = [
            ListStyle(accountId: "demo", id: "contactGroups/starred", color: "yellow", emoji: "⭐"),
            ListStyle(accountId: "demo", id: "contactGroups/book", color: "purple", emoji: "📚"),
            ListStyle(accountId: "demo", id: "contactGroups/neighbors", color: "green", emoji: "🏠"),
            ListStyle(accountId: "demo", id: "contactGroups/work", color: "blue", emoji: nil),
        ]
        if ProcessInfo.processInfo.arguments.contains("-nopins") { return }
        pinned = ["contactGroups/starred", "contactGroups/book", "contactGroups/neighbors", "contactGroups/work"].map { ListRef(accountId: "demo", id: $0) }
    }

    /// Photos for most people, bundled so the demo still makes no network calls (Unsplash, free to use).
    static func demoPhoto(_ first: String) -> String {
        Bundle.main.url(forResource: "demo-\(first.lowercased())", withExtension: "jpg")?.absoluteString ?? ""
    }

    /// The demo people with a work address as well as a home one (as on the web).
    static func demoWorks(_ c: ContactRow) -> Bool {
        guard let i = Int(c.id.replacingOccurrences(of: "demo-", with: "")) else { return false }
        return !c.organization.isEmpty && i % 3 == 1
    }

    func demoDetail(_ c: ContactRow) -> ContactDetail {
        var phones = [Labeled(value: c.phone, label: "mobile")]
        var emails = [Labeled(value: c.email, label: "home")]
        if !c.organization.isEmpty {
            phones.append(Labeled(value: "(971) 555-0188", label: "work"))
            emails.append(Labeled(value: "\(c.givenName.lowercased())@\(c.familyName.lowercased()).example.com", label: "work"))
        }
        let card = Card(
            givenName: c.givenName, familyName: c.familyName, displayName: c.displayName, organization: c.organization, title: c.title,
            phones: phones, emails: emails, urls: [],
            addresses: [PostalAddress(label: "home", street: "466 Quarry Bend Rd", city: "Portland", region: "OR", postalCode: "97214",
                                      value: "466 Quarry Bend Rd\nPortland, OR 97214")]
                + (Self.demoWorks(c) ? [PostalAddress(label: "work", street: "249 SW Morrison St", city: "Portland", region: "OR", postalCode: "97204",
                                                      value: "249 SW Morrison St\nPortland, OR 97204")] : []),
            relations: [], events: [], birthday: "September 19, 1986", notes: "Kids go to Lincoln.", photoUrl: c.photoUrl, groups: c.groups
        )
        return ContactDetail(id: c.id, etag: "demo", draft: c.draft, card: card, fields: c.fields, account: AccountRef(id: "demo", providerName: "Google"))
    }

    func demoEdit(_ id: String, _ edit: [String: Any]) -> ContactDetail {
        guard var d = details[id] else { return details.values.first! }
        let undo = UUID().uuidString
        demoUndo[undo] = d
        let names = ["givenName": "Name", "familyName": "Name", "organization": "Company and title", "title": "Company and title", "addresses": "Address", "notes": "Notes"]
        let what = Set(edit.keys.compactMap { names[$0] }).sorted()
        if !what.isEmpty { d.lastEdit = .init(id: undo, at: Date().timeIntervalSince1970 * 1000, what: what) }
        if let v = edit["givenName"] as? String { d.card.givenName = v }
        if let v = edit["familyName"] as? String { d.card.familyName = v }
        if let v = edit["organization"] as? String { d.card.organization = v }
        if let v = edit["title"] as? String { d.card.title = v }
        if let v = edit["notes"] as? String { d.card.notes = v }
        if let list = edit["addresses"] as? [[String: String]] {
            d.card.addresses = list.map { p in
                let line2 = [[p["city"] ?? "", p["region"] ?? ""].filter { !$0.isEmpty }.joined(separator: ", "), p["postalCode"] ?? ""]
                    .filter { !$0.isEmpty }.joined(separator: " ")
                let value = [p["street"] ?? "", line2, p["country"] ?? ""].filter { !$0.isEmpty }.joined(separator: "\n")
                return PostalAddress(label: p["label"] ?? "home", street: p["street"] ?? "", city: p["city"] ?? "", region: p["region"] ?? "",
                                     postalCode: p["postalCode"] ?? "", country: p["country"] ?? "", value: value)
            }
        }
        d.card.displayName = [d.card.givenName, d.card.familyName].filter { !$0.isEmpty }.joined(separator: " ")
        details[id] = d
        if let i = contacts.firstIndex(where: { $0.id == id }) {
            contacts[i].givenName = d.card.givenName
            contacts[i].familyName = d.card.familyName
            contacts[i].displayName = d.card.displayName
            contacts[i].organization = d.card.organization
            contacts[i].title = d.card.title
        }
        return d
    }

    /// A simple stand-in for the server’s reading: one person per line.
    func demoParseBulk(_ text: String) -> BulkParse {
        func all(_ pattern: String, in s: String) -> [String] {
            guard let re = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive) else { return [] }
            return re.matches(in: s, range: NSRange(s.startIndex..., in: s)).compactMap { Range($0.range, in: s).map { String(s[$0]).trimmingCharacters(in: .whitespaces) } }
        }
        let email = "[^\\s,;<>()]+@[^\\s,;<>()]+\\.[a-z]{2,}"
        let phone = "\\+?\\d[\\d\\s().-]{6,}\\d"
        let people = text.split(whereSeparator: \.isNewline).map(String.init).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.map { line in
            let emails = all(email, in: line)
            let phones = all(phone, in: line)
            var rest = line
            for x in emails + phones { rest = rest.replacingOccurrences(of: x, with: " ") }
            let words = rest.components(separatedBy: CharacterSet(charactersIn: " ,;<>()\"")).filter { !$0.isEmpty }
            let matches = contacts.filter { c in emails.contains { $0.lowercased() == c.email.lowercased() } }.map { BulkMatch(id: $0.id, reason: "email") }
            return BulkPerson(givenName: words.first ?? "", familyName: words.dropFirst().joined(separator: " "), organization: "", title: "",
                              emails: emails, phones: phones, urls: [], notes: "", matches: matches)
        }
        let fields = ["emails", "phones"].filter { f in people.contains { f == "emails" ? !$0.emails.isEmpty : !$0.phones.isEmpty } }
        return BulkParse(fields: fields, people: people)
    }

    func demoKey(_ id: String, _ group: String?) -> String { "\(id) \(group ?? "")" }

    func demoCan(mine: Bool) -> ChatAbilities {
        let later = Date().addingTimeInterval(86_400).timeIntervalSince1970 * 1000
        return ChatAbilities(reply: true, react: true, editUntil: mine ? later : 0, unsendUntil: mine ? later : 0)
    }

    /// How long ago each demo contact last wrote, so the Messages list has an order.
    private func demoAge(_ id: String) -> Double {
        Double(abs((Int(id.dropFirst("demo-".count)) ?? 0) - 7)) * 9
    }

    /// A made-up conversation with someone, or in a group. What you send and change stays until you leave the demo.
    func demoThread(_ id: String, group: String? = nil) -> [ChatMessage] {
        if let have = demoThreads[demoKey(id, group)] { return have }
        var made: [ChatMessage]
        let start = Date()
        if let group {
            let sample: [(String?, Double, String)] = [
                ("Priya", 70, "Last week was fun."),
                (nil, 46, "Dinner at ours on Friday?"),
                (details[id]?.card.givenName ?? "Them", 45, "Count me in. I’ll bring wine."),
            ]
            made = sample.enumerated().map { i, m in
                ChatMessage(id: "\(group) \(i)", service: "signal", direction: m.0 == nil ? "out" : "in", text: m.2, attachments: [],
                            at: start.addingTimeInterval(-m.1 * 3600).timeIntervalSince1970 * 1000, status: m.0 == nil ? "sent" : nil, sender: m.0,
                            reactions: m.0 == nil ? [ChatReaction(emoji: "❤️", count: 3, mine: false)] : nil, can: demoCan(mine: m.0 == nil))
            }
        } else {
            let sample: [(String, Bool, Double, String, [String])] = [
                ("signal", true, 28, "What’s the address again?", []),
                ("signal", false, 27.02, "", ["photo"]),
                ("signal", false, 27, "Sent you the address here.", []),
                ("imessage", true, 2.6, "We’re at the table by the window.", []),
                ("imessage", false, 2, "Running ten minutes late, sorry!", []),
            ]
            made = sample.enumerated().map { i, m in
                ChatMessage(id: "\(m.0) \(id)-c\(i)", service: m.0, direction: m.1 ? "out" : "in", text: m.3, attachments: m.4,
                            at: start.addingTimeInterval(-(m.2 + demoAge(id)) * 3600).timeIntervalSince1970 * 1000, status: m.1 ? "sent" : nil,
                            photos: m.4.isEmpty ? nil : [0], reply: i == 2 ? ChatQuote(sender: "", mine: true, text: "What’s the address again?") : nil,
                            reactions: i == 3 ? [ChatReaction(emoji: "👍", count: 1, mine: false)] : nil, seen: m.1, can: demoCan(mine: m.1))
            }
        }
        if group == nil {
            let hour = { (h: Double) in start.addingTimeInterval(-(h + self.demoAge(id)) * 3600).timeIntervalSince1970 * 1000 }
            made += [
                ChatMessage(id: "signal \(id)-file", service: "signal", direction: "in", text: "", attachments: ["file"], at: hour(26.9), status: nil,
                            files: [ChatFile(n: 0, kind: "file", name: "Garden plan.txt", size: 28)], can: demoCan(mine: false)),
                ChatMessage(id: "imessage \(id)-voice", service: "imessage", direction: "in", text: "", attachments: ["voice message"], at: hour(3), status: nil,
                            files: [ChatFile(n: 0, kind: "voice", duration: 2)], can: demoCan(mine: false)),
            ]
        }
        demoThreads[demoKey(id, group)] = made
        return made
    }

    func demoChats(_ id: String) -> ChatPage {
        guard let phone = details[id]?.card.phones.first?.value else { return ChatPage(connected: true, messages: [], targets: [], next: nil, from: nil) }
        let targets = ["imessage", "signal"].map { ChatTarget(id: "chat \($0)", service: $0, address: phone, existing: true, timer: $0 == "signal" ? ChatTimer(expires: 0) : nil) }
        return ChatPage(connected: true, messages: demoThread(id), targets: targets, next: nil, from: nil, groups: [demoGroup(id)])
    }

    private func demoGroup(_ id: String) -> ChatGroup {
        let all = demoThread(id, group: "dinner")
        return ChatGroup(id: "dinner", service: "signal", name: "Dinner Crew", count: 6, target: "chat dinner", timer: ChatTimer(expires: 604800), message: all.last(where: \.mine) ?? all[0])
    }

    func demoChange(_ id: String, group: String?, message: String, action: String, emoji: String?, text: String?) {
        var all = demoThread(id, group: group)
        guard let i = all.firstIndex(where: { $0.id == message }) else { return }
        switch action {
        case "unsend":
            all.remove(at: i)
        case "edit":
            all[i].text = text ?? ""
            all[i].edited = true
        default:
            var r = (all[i].reactions ?? []).filter { !$0.mine }
            if action == "react", let emoji { r.append(ChatReaction(emoji: emoji, count: 1, mine: true)) }
            all[i].reactions = r
        }
        demoThreads[demoKey(id, group)] = all
    }

    func demoPhoto() -> UIImage {
        let size = CGSize(width: 900, height: 675)
        return UIGraphicsImageRenderer(size: size).image { ctx in
            UIColor(hex: 0xBFD3E2).setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            UIColor(hex: 0xF4DDA8).setFill()
            ctx.cgContext.fillEllipse(in: CGRect(x: 610, y: 90, width: 130, height: 130))
            for (color, x, top) in [(UInt32(0x8FA99A), CGFloat(-120), CGFloat(300)), (0x6E8C7B, 260, 390)] {
                UIColor(hex: color).setFill()
                ctx.cgContext.fillEllipse(in: CGRect(x: x, y: top, width: 900, height: 900))
            }
        }
    }

    func demoChatInbox() -> InboxChatPage {
        var all = [7, 8, 5, 10, 2].flatMap { n in ["imessage", "signal"].map { (n, $0) } }.compactMap { n, service -> InboxChat? in
            let id = "demo-\(n)"
            guard let last = demoThread(id).filter({ $0.service == service }).max(by: { $0.at < $1.at }) else { return nil }
            let chat = "\(last.service)-\(n)"
            return InboxChat(id: chat, service: last.service, group: false, name: "", count: 2, contacts: [id], unread: n == 8 && service == "imessage" && !demoRead.contains(chat) ? 1 : 0,
                             target: "chat \(last.service)", message: last, chats: [service])
        }
        let dinner = demoThread("demo-7", group: "dinner")
        all.append(InboxChat(id: "dinner", service: "signal", group: true, name: "Dinner Crew", count: 6, contacts: ["demo-7", "demo-0"], unread: 0,
                             target: "chat dinner", message: dinner.max { $0.at < $1.at }!, timer: ChatTimer(expires: 604800)))
        all += demoStarted
        return InboxChatPage(connected: true, chats: all, next: nil, from: nil)
    }

    func demoStart(_ people: [String], service: String, title: String, text: String) {
        let id = "group-\(demoStarted.count + 1)"
        let m = ChatMessage(id: "\(id) 0", service: service, direction: "out", text: text, attachments: [], at: Date().timeIntervalSince1970 * 1000, status: "sent", can: demoCan(mine: true))
        for p in people { demoThreads[demoKey(p, id)] = [m] }
        demoStarted.append(InboxChat(id: id, service: service, group: true, name: title, count: people.count + 1, contacts: people, unread: 0, target: "chat \(id)", message: m))
    }

    func demoSearch(_ words: String) -> [InboxChat] {
        let all = words.lowercased().split(separator: " ")
        return [7, 8, 5].flatMap { n in
            let id = "demo-\(n)"
            return demoThread(id).filter { m in all.allSatisfy { m.text.lowercased().contains($0) } }
                .map { InboxChat(id: "\($0.service)-\(n)", service: $0.service, group: false, name: "", count: 2, contacts: [id], unread: 0, target: "chat \($0.service)", message: $0, chats: [$0.service]) }
        }
    }

    /// Two seconds of a quiet tone, as a WAV.
    func demoSound() -> Data {
        let rate = 8000, count = rate * 2
        var out = Data()
        func number<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { out.append(contentsOf: $0) } }
        out.append(Data("RIFF".utf8)); number(UInt32(36 + count * 2)); out.append(Data("WAVEfmt ".utf8))
        number(UInt32(16)); number(UInt16(1)); number(UInt16(1)); number(UInt32(rate)); number(UInt32(rate * 2)); number(UInt16(2)); number(UInt16(16))
        out.append(Data("data".utf8)); number(UInt32(count * 2))
        for i in 0..<count { number(Int16(3000 * sin(Double(i) * 2 * .pi * 440 / Double(rate)))) }
        return out
    }

    func demoMailInbox() -> InboxMailPage {
        let all = [7, 11, 14].compactMap { n -> MailSummary? in
            guard var m = demoMail("demo-\(n)").first?.0 else { return nil }
            m.contacts = ["demo-\(n)"]
            m.threadId = m.id
            return m
        }
        return InboxMailPage(connected: true, messages: all, next: nil, from: nil, errors: [])
    }

    /// A simple stand-in for the AI: everyone whose first name is in the note was seen today, and “met Lee Moon” is someone new.
    func demoReadLog(_ text: String) -> LogReading {
        func find(_ pattern: String) -> [String]? {
            guard let re = try? NSRegularExpression(pattern: pattern), let m = re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
            return (1..<m.numberOfRanges).map { i in Range(m.range(at: i), in: text).map { String(text[$0]) } ?? "" }
        }
        let event = find("\\bat (?:the )?([^.,;]+)")?.first ?? ""
        let seen = { LoggedChange(kind: "seen", value: event, date: LogDay.string(.now)) }
        var people = contacts.filter { c in find("\\b(\(c.givenName))\\b") != nil }.map { c in
            var changes = [seen()]
            if let w = find("\(c.givenName) works at ([^.,;]+)")?.first { changes.append(LoggedChange(kind: "company", value: w)) }
            return LoggedPerson(heard: c.givenName, contactId: c.id, others: [], isNew: false, givenName: c.givenName, familyName: c.familyName, changes: changes)
        }
        if let n = find("\\bmet ([A-Z]\\w+) ([A-Z]\\w+)") {
            people.append(LoggedPerson(heard: n.joined(separator: " "), contactId: nil, others: [], isNew: true, givenName: n[0], familyName: n[1], changes: [seen()]))
        }
        return LogReading(people: people, unclear: [])
    }

    func demoApplyLog(_ id: String, _ changes: [[String: Any]]) -> LogResult {
        var edit: [String: Any] = [:]
        var set: [String: String] = [:]
        for c in changes {
            let value = c["value"] as? String ?? ""
            switch c["kind"] as? String {
            case "seen":
                set["seen"] = c["date"] as? String ?? ""
                set["seenAt"] = value
            case "company": edit["organization"] = value
            case "title": edit["title"] = value
            case "field": if let f = c["fieldId"] as? String { set[f] = value }
            default: break
            }
        }
        var d = demoEdit(id, edit)
        d.fields.merge(set) { $1 }
        details[id] = d
        if let i = contacts.firstIndex(where: { $0.id == id }) { contacts[i].fields = d.fields }
        return LogResult(contact: d, done: Array(changes.indices), error: nil)
    }

    /// A few made-up emails with someone, newest first.
    func demoMail(_ id: String) -> [(MailSummary, MailMessage)] {
        guard let d = details[id], let email = d.card.emails.first?.value else { return [] }
        let them = MailAddress(name: d.card.displayName, email: email)
        let you = MailAddress(name: "You", email: "you@example.com")
        let sample: [(Bool, Double, String, String, String)] = [
            (false, 5, "Re: Saturday", "Six works for us. We’ll bring dessert.\n\nIs parking easy on your street?", "On Monday, you wrote:\n> Dinner at our place on Saturday? Six o’clock."),
            (true, 30, "Saturday", "Dinner at our place on Saturday? Six o’clock.", ""),
            (false, 390, "Photos from the hike", "Here are the ones that turned out. The view from the top is my favorite.", ""),
        ]
        let priya = MailAddress(name: "Priya", email: "priya@example.com")
        return sample.enumerated().map { i, m -> (MailSummary, MailMessage) in
            let from = m.0 ? you : them
            let to = [m.0 ? them : you]
            let at = Date().addingTimeInterval(-(m.1 + demoAge(id)) * 3600).timeIntervalSince1970 * 1000
            let summary = MailSummary(id: "\(id)-m\(i)", accountId: "demo", direction: m.0 ? "out" : "in", from: from, to: to, subject: m.2,
                                      snippet: m.3.replacingOccurrences(of: "\n", with: " "), at: at, unread: false)
            var full = MailMessage(from: from, to: to, text: m.3, quoted: m.4, attachments: i == 0 ? ["Directions.txt"] : [], replyTo: them, url: "https://mail.google.com/")
            if i == 0 {
                full.files = [MailFile(name: "Directions.txt", type: "text/plain", size: 36)]
                full.formatted = true
                full.cc = [priya]
                full.replyAll = MailReplyAll(to: [them], cc: [priya])
            }
            return (summary, full)
        }
    }

    func demoCreate(_ edit: [String: Any]) -> ContactDetail {
        let first = edit["givenName"] as? String ?? ""
        let last = edit["familyName"] as? String ?? ""
        let row = ContactRow(
            id: "demo-new-\(contacts.count)", accountId: "demo", givenName: first, familyName: last,
            displayName: [first, last].filter { !$0.isEmpty }.joined(separator: " "), organization: edit["organization"] as? String ?? "",
            title: "", email: "", phone: "", photoUrl: "", search: "\(first) \(last)".lowercased(), groups: edit["groups"] as? [String] ?? [], fields: [:]
        )
        contacts.append(row)
        let d = demoDetail(row)
        details[row.id] = d
        return d
    }
}
