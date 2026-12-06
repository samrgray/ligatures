import Foundation
import UIKit
import UserNotifications

/// Reminders become notifications scheduled on this iPhone. Each time reminders load or change,
/// the pending ones are replaced with the open reminders still to come.
@MainActor
enum ReminderAlerts {
    private static let prefix = "reminder-"
    /// iOS keeps at most 64 pending notifications per app.
    private static let limit = 60

    /// Ask once (iOS only asks the first time); true if notifications can show.
    static func allowed() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let status = await center.notificationSettings().authorizationStatus
        switch status {
        case .authorized, .provisional, .ephemeral: return true
        case .denied: return false
        default: return (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        }
    }

    static func schedule(_ reminders: [Reminder], name: (String) -> String?) async {
        let center = UNUserNotificationCenter.current()
        let status = await center.notificationSettings().authorizationStatus
        guard [.authorized, .provisional, .ephemeral].contains(status) else { return }
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending)
        // Delivered ones for reminders since done or deleted come off Notification Center too.
        let open = Set(reminders.map { prefix + $0.id })
        let delivered = await center.deliveredNotifications().map(\.request.identifier).filter { $0.hasPrefix(prefix) && !open.contains($0) }
        center.removeDeliveredNotifications(withIdentifiers: delivered)

        let now = Date()
        for r in reminders.filter({ $0.date > now }).sorted(by: { $0.at < $1.at }).prefix(limit) {
            let content = UNMutableNotificationContent()
            content.title = name(r.contactId) ?? "Reminder"
            content.body = r.note.isEmpty ? "Reminder" : r.note
            content.sound = .default
            content.threadIdentifier = r.contactId
            content.userInfo = ["contactId": r.contactId]
            let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: r.date)
            let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
            try? await center.add(UNNotificationRequest(identifier: prefix + r.id, content: content, trigger: trigger))
        }
    }

    static func clear() {
        let center = UNUserNotificationCenter.current()
        Task {
            let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
            center.removePendingNotificationRequests(withIdentifiers: ids)
        }
    }

    // MARK: Tapping a notification opens the contact

    static weak var store: Store? {
        didSet { if let id = waiting { open(id) } }
    }
    private static var waiting: String?

    static func open(_ contactId: String) {
        guard let store else { waiting = contactId; return }
        waiting = nil
        store.openRequest = contactId
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    /// Show reminders even while the app is open.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let id = response.notification.request.content.userInfo["contactId"] as? String else { return }
        await MainActor.run { ReminderAlerts.open(id) }
    }
}

/// Quick picks for when to be reminded, relative to now. The web offers the same ones.
struct ReminderPreset: Identifiable, Hashable {
    let id: String
    let label: String
    let date: Date

    static func all(now: Date = .now) -> [ReminderPreset] {
        let cal = Calendar.current
        func at(_ day: Date, _ hour: Int) -> Date { cal.date(bySettingHour: hour, minute: 0, second: 0, of: day)! }
        func days(_ n: Int) -> Date { cal.date(byAdding: .day, value: n, to: cal.startOfDay(for: now))! }
        var out: [ReminderPreset] = []
        // An hour from now, rounded up to the next five minutes.
        let hour = Date(timeIntervalSinceReferenceDate: ((now.timeIntervalSinceReferenceDate + 3600) / 300).rounded(.up) * 300)
        out.append(.init(id: "hour", label: "In an Hour", date: hour))
        if cal.component(.hour, from: now) < 17 { out.append(.init(id: "evening", label: "This Evening", date: at(now, 18))) }
        out.append(.init(id: "tomorrow", label: "Tomorrow", date: at(days(1), 9)))
        let weekday = cal.component(.weekday, from: now) // 1 Sunday … 7 Saturday
        if (2...5).contains(weekday) { out.append(.init(id: "weekend", label: "This Weekend", date: at(days(7 - weekday), 9))) }
        let toMonday = (9 - weekday) % 7 == 0 ? 7 : (9 - weekday) % 7
        out.append(.init(id: "week", label: "Next Week", date: at(days(toMonday), 9)))
        out.append(.init(id: "month", label: "In a Month", date: at(cal.date(byAdding: .month, value: 1, to: now)!, 9)))
        return out
    }
}

extension Reminder {
    /// “Today at 9:00 AM”, “Thursday at 6:00 PM”, “Tue, Jan 6 at 9:00 AM”.
    static func whenText(_ date: Date, now: Date = .now) -> String {
        let cal = Calendar.current
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: now), to: cal.startOfDay(for: date)).day ?? 0
        let time = date.formatted(date: .omitted, time: .shortened)
        let day: String
        switch days {
        case 0: day = "Today"
        case 1: day = "Tomorrow"
        case -1: day = "Yesterday"
        case 2..<7: day = date.formatted(.dateTime.weekday(.wide))
        default:
            day = cal.component(.year, from: date) == cal.component(.year, from: now)
                ? date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
                : date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().year())
        }
        return "\(day) at \(time)"
    }
}
