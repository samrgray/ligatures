import Foundation
import UIKit
import UserNotifications

/// Reminders reach this iPhone as push notifications sent by the server when they come due.
/// Until the server’s push is confirmed working, they’re also scheduled here as local
/// notifications: each time reminders load or change, the pending ones are replaced with the
/// open reminders still to come.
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
        default:
            let ok = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            if ok { UIApplication.shared.registerForRemoteNotifications() }
            return ok
        }
    }

    /// This iPhone’s push token, once iOS hands it over.
    static var deviceToken: String? = UserDefaults.standard.string(forKey: "pushToken")

    /// At launch: if notifications are allowed, ask iOS for the push token (it can change).
    static func registerIfAllowed() async {
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        if [.authorized, .provisional, .ephemeral].contains(status) { UIApplication.shared.registerForRemoteNotifications() }
    }

    static func gotToken(_ token: String) {
        let changed = token != deviceToken
        deviceToken = token
        UserDefaults.standard.set(token, forKey: "pushToken")
        if let store { Task { await store.registerDevice(force: changed) } }
    }

    /// `push`: the server is sending them, so none are scheduled here.
    static func schedule(_ reminders: [Reminder], push: Bool, name: (String) -> String?) async {
        let center = UNUserNotificationCenter.current()
        let status = await center.notificationSettings().authorizationStatus
        guard [.authorized, .provisional, .ephemeral].contains(status) else { return }
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending)
        if push { return }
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
            content.userInfo = ["contactId": r.contactId, "reminderId": r.id]
            content.categoryIdentifier = category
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

    // MARK: Done and Snooze, from the notification itself

    static let category = "REMINDER"
    static let doneAction = "REMINDER_DONE"
    static let snoozeHourAction = "REMINDER_SNOOZE_HOUR"
    static let snoozeTomorrowAction = "REMINDER_SNOOZE_TOMORROW"
    static let snoozeCustomAction = "REMINDER_SNOOZE_CUSTOM"

    /// The buttons under a reminder’s notification (hold it, or swipe down on it).
    static func registerActions() {
        let actions = [
            UNNotificationAction(identifier: doneAction, title: "Done", options: [], icon: UNNotificationActionIcon(systemImageName: "checkmark")),
            UNNotificationAction(identifier: snoozeHourAction, title: "Snooze 1 Hour", options: [], icon: UNNotificationActionIcon(systemImageName: "clock")),
            UNNotificationAction(identifier: snoozeTomorrowAction, title: "Tomorrow Morning", options: [], icon: UNNotificationActionIcon(systemImageName: "sunrise")),
            // Opens the app to pick any time.
            UNNotificationAction(identifier: snoozeCustomAction, title: "Snooze…", options: [.foreground], icon: UNNotificationActionIcon(systemImageName: "calendar.badge.clock")),
        ]
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: category, actions: actions, intentIdentifiers: [], options: []),
        ])
    }

    /// Whether the server was last seen sending reminders as pushes (kept for when the app
    /// wakes in the background to handle a button, before anything has loaded).
    static var pushActive: Bool {
        get { UserDefaults.standard.bool(forKey: "pushActive") }
        set { UserDefaults.standard.set(newValue, forKey: "pushActive") }
    }

    /// Mark done, or move to a new time, straight from a notification. The app may not be open,
    /// so this talks to the server directly, then brings the app’s copy up to date if it’s running.
    static func act(on reminderId: String, done: Bool = false, snoozeTo date: Date? = nil, content: UNNotificationContent) async {
        let server = UserDefaults.standard.string(forKey: "server") ?? Store.defaultServer
        guard let token = Keychain.read("session"), let url = URL(string: server) else { return }
        let api = API(baseURL: url, token: token)
        var body: [String: Any] = [:]
        if done { body["done"] = true }
        if let date { body["at"] = Int64((date.timeIntervalSince1970 * 1000).rounded()) }
        struct R: Decodable { let reminder: Reminder }
        guard let r: R = try? await api.patch("/reminders/\(reminderId)", body) else { return }
        if let store, !store.demo {
            await store.applyReminder(r.reminder)
        } else if let date, !pushActive {
            // Not running and the server isn’t pushing: schedule the snoozed one here.
            let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
            let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
            try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: prefix + reminderId, content: content, trigger: trigger))
        }
    }

    // MARK: Tapping a notification opens the contact

    static weak var store: Store? {
        didSet {
            if let id = waiting { open(id) }
            if let id = waitingSnooze { snooze(id) }
        }
    }
    private static var waiting: String?
    private static var waitingSnooze: String?

    /// Snooze… : the app opens to choose a new time for this reminder.
    static func snooze(_ reminderId: String) {
        guard let store else { waitingSnooze = reminderId; return }
        waitingSnooze = nil
        store.snoozeRequest = reminderId
    }

    static func open(_ contactId: String) {
        guard let store else { waiting = contactId; return }
        waiting = nil
        store.openRequest = contactId
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Task { @MainActor in
            ReminderAlerts.registerActions()
            await ReminderAlerts.registerIfAllowed()
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in ReminderAlerts.gotToken(token) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // No push (the simulator, say): reminders stay as notifications scheduled on the phone.
    }

    /// Show reminders even while the app is open.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let request = response.notification.request
        let info = request.content.userInfo
        let reminderId = info["reminderId"] as? String
            ?? (request.identifier.hasPrefix("reminder-") ? String(request.identifier.dropFirst("reminder-".count)) : nil)
        switch response.actionIdentifier {
        case ReminderAlerts.doneAction:
            if let reminderId { await ReminderAlerts.act(on: reminderId, done: true, content: request.content) }
        case ReminderAlerts.snoozeHourAction:
            if let reminderId { await ReminderAlerts.act(on: reminderId, snoozeTo: .now.addingTimeInterval(3600), content: request.content) }
        case ReminderAlerts.snoozeCustomAction:
            if let reminderId { await MainActor.run { ReminderAlerts.snooze(reminderId) } }
        case ReminderAlerts.snoozeTomorrowAction:
            let tomorrow = await MainActor.run { ReminderPreset.all().first { $0.id == "tomorrow" }!.date }
            if let reminderId { await ReminderAlerts.act(on: reminderId, snoozeTo: tomorrow, content: request.content) }
        default:
            guard let id = info["contactId"] as? String else { return }
            await MainActor.run { ReminderAlerts.open(id) }
        }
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
