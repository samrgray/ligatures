import SwiftUI
import UIKit

/// Export the people you’ve ticked: choose what to include and how to separate it, see it, then
/// copy it or share a file. The same options as on the web.
struct ExportView: View {
    let people: [ContactRow]
    @Environment(\.dismiss) private var dismiss
    @AppStorage("exportFields") private var fieldsRaw = "given,family,phone,email"
    @AppStorage("exportFormat") private var formatRaw = ExportFormat.csv.rawValue
    @AppStorage("exportHeader") private var header = true
    @State private var file: URL?
    @State private var copied = false

    enum ExportField: String, CaseIterable, Identifiable {
        case given, family, phone, email
        var id: String { rawValue }
        var title: String {
            switch self {
            case .given: "First name"
            case .family: "Last name"
            case .phone: "Phone"
            case .email: "Email"
            }
        }
        func value(_ c: ContactRow) -> String {
            switch self {
            case .given: c.givenName
            case .family: c.familyName
            case .phone: c.phone
            case .email: c.email
            }
        }
    }

    enum ExportFormat: String, CaseIterable, Identifiable {
        case csv, tsv, semicolon, lines
        var id: String { rawValue }
        var title: String {
            switch self {
            case .csv: "Comma-separated"
            case .tsv: "Tab-separated"
            case .semicolon: "Semicolon-separated"
            case .lines: "One per line"
            }
        }
        var ext: String {
            switch self {
            case .csv, .semicolon: "csv"
            case .tsv: "tsv"
            case .lines: "txt"
            }
        }
    }

    private var fields: [ExportField] {
        let on = Set(fieldsRaw.split(separator: ",").map(String.init))
        return ExportField.allCases.filter { on.contains($0.rawValue) }
    }

    private var format: ExportFormat { ExportFormat(rawValue: formatRaw) ?? .csv }

    private func toggle(_ f: ExportField, _ on: Bool) {
        var set = Set(fields)
        if on { set.insert(f) } else { set.remove(f) }
        fieldsRaw = ExportField.allCases.filter { set.contains($0) }.map(\.rawValue).joined(separator: ",")
    }

    /// The people as text, in the chosen format.
    private var text: String {
        let cols = fields
        guard !cols.isEmpty else { return "" }
        if format == .lines {
            // Each person’s values on their own lines, a blank line between people.
            return people
                .map { c in cols.map { $0.value(c).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: "\n") }
                .filter { !$0.isEmpty }
                .joined(separator: "\n\n")
        }
        let sep = format == .tsv ? "\t" : format == .semicolon ? ";" : ","
        func cell(_ v: String) -> String {
            if format == .tsv {
                return v.replacingOccurrences(of: "[\\t\\r\\n]+", with: " ", options: .regularExpression)
            }
            let needsQuotes = v.contains("\"") || v.contains("\n") || v.contains("\r") || v.contains(sep)
                || v.first?.isWhitespace == true || v.last?.isWhitespace == true
            return needsQuotes ? "\"" + v.replacingOccurrences(of: "\"", with: "\"\"") + "\"" : v
        }
        var rows = people.map { c in cols.map { cell($0.value(c)) }.joined(separator: sep) }
        if header { rows.insert(cols.map { cell($0.title) }.joined(separator: sep), at: 0) }
        return rows.joined(separator: "\n")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Include") {
                    ForEach(ExportField.allCases) { f in
                        Toggle(f.title, isOn: Binding(get: { fields.contains(f) }, set: { toggle(f, $0) }))
                    }
                }
                Section("Format") {
                    Picker("Format", selection: $formatRaw) {
                        ForEach(ExportFormat.allCases) { Text($0.title).tag($0.rawValue) }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                    if format != .lines {
                        Toggle("Column names on the first line", isOn: $header)
                    }
                }
                Section("Preview") {
                    ScrollView(.horizontal) {
                        Text(text.isEmpty ? "Nothing to export." : text)
                            .font(.system(.footnote, design: .monospaced))
                            .foregroundStyle(text.isEmpty ? .secondary : .primary)
                            .textSelection(.enabled)
                            .lineLimit(nil)
                            .fixedSize(horizontal: true, vertical: true)
                            .padding(.vertical, 4)
                    }
                    .scrollIndicators(.hidden)
                }
            }
            .navigationTitle(people.count == 1 ? "Export 1 Person" : "Export \(people.count) People")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItemGroup(placement: .bottomBar) {
                    Button(copied ? "Copied" : "Copy") {
                        UIPasteboard.general.string = text
                        copied = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { copied = false }
                    }
                    .disabled(text.isEmpty)
                    .sensoryFeedback(.success, trigger: copied) { _, now in now }
                    Spacer()
                    if let file, !text.isEmpty {
                        ShareLink(item: file) { Label("Share File", systemImage: "square.and.arrow.up") }
                    }
                }
            }
            // A file to share, rewritten whenever the options change.
            .task(id: "\(text.hashValue)\(format.ext)") { file = write() }
        }
    }

    private func write() -> URL? {
        let day = Date().formatted(.iso8601.year().month().day())
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("contacts-\(day).\(format.ext)")
        do {
            try text.write(to: url, atomically: true, encoding: .utf8)
            return url
        } catch {
            return nil
        }
    }
}
