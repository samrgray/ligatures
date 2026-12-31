import AVFoundation
import CoreTransferable
import SwiftUI
import UniformTypeIdentifiers

// Files in messages and email, both ways. What you open is kept in a temporary folder, which is
// emptied each time the app opens and when you sign out.

enum TemporaryFiles {
    private static let root = FileManager.default.temporaryDirectory.appendingPathComponent("messages", isDirectory: true)

    static func clear() { try? FileManager.default.removeItem(at: root) }

    /// An empty place for a file, with a name that’s safe to use.
    static func place(_ name: String) throws -> URL {
        let safe = name.components(separatedBy: CharacterSet(charactersIn: "/\\:").union(.controlCharacters)).joined(separator: "_")
            .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(safe.isEmpty ? "File" : String(safe.suffix(120)))
    }

    static func save(_ data: Data, name: String) throws -> URL {
        let url = try place(name)
        try data.write(to: url, options: .completeFileProtection)
        return url
    }
}

func fileSizeText(_ bytes: Double) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
}

func clockText(_ seconds: Double) -> String {
    String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
}

/// Something picked to send that isn’t a photo.
struct FileDraft: Identifiable {
    enum Kind { case voice, video, file }

    static let most = 40 * 1024 * 1024

    let id = UUID().uuidString
    let kind: Kind
    let name: String
    let type: String
    let data: Data
    var duration: Double = 0
    /// What the Mac calls it, once it has it. Good for 15 minutes.
    var token: String?

    init(kind: Kind, name: String, type: String, data: Data, duration: Double = 0) {
        self.kind = kind
        self.name = name
        self.type = type
        self.data = data
        self.duration = duration
    }

    /// Reads a file from Files or the photo library. Throws if it’s empty, or bigger than `most`.
    init(_ url: URL, kind: Kind = .file, most: Int = FileDraft.most) throws {
        let mine = url.startAccessingSecurityScopedResource()
        defer { if mine { url.stopAccessingSecurityScopedResource() } }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        guard size <= most else { throw Self.problem("That’s too big to send from here. The most is \(most / 1024 / 1024) MB.") }
        guard let data = try? Data(contentsOf: url), !data.isEmpty else { throw Self.problem("That file can’t be opened here.") }
        self.init(kind: kind, name: url.lastPathComponent, type: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream", data: data)
    }

    static func problem(_ message: String) -> APIError { APIError(status: 0, message: message, code: "file", contact: nil) }
}

/// A video from the photo library, copied so there’s time to read it.
struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let copy = try TemporaryFiles.place(received.file.lastPathComponent)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return PickedMovie(url: copy)
        }
    }
}

/// Plays voice messages, one at a time across the app.
@MainActor
@Observable
final class VoicePlayer: NSObject, AVAudioPlayerDelegate {
    static let shared = VoicePlayer()

    private(set) var playing: String?
    private(set) var elapsed: Double = 0
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var timer: Timer?

    /// Plays it, or stops it if it’s already playing.
    func toggle(_ id: String, _ data: Data) throws {
        if playing == id { return stop() }
        stop()
        SayAudio.shared.stopPlaying()
        let session = AVAudioSession.sharedInstance()
        // Plays even with the ringer switch off: you asked to hear it.
        try session.setCategory(.playback, mode: .spokenAudio)
        try session.setActive(true)
        let p = try AVAudioPlayer(data: data)
        p.delegate = self
        guard p.play() else { throw FileDraft.problem("That can’t be played here.") }
        player = p
        playing = id
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.elapsed = self?.player?.currentTime ?? 0 }
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        player?.stop()
        player = nil
        elapsed = 0
        guard playing != nil else { return }
        playing = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            if self.player === player { self.stop() }
        }
    }
}

/// Records a voice message.
@MainActor
@Observable
final class VoiceRecorder {
    static let most: Double = 300

    private(set) var recording = false
    private(set) var elapsed: Double = 0
    /// Why it couldn’t start.
    var problem: String?
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var onFull: ((FileDraft?) -> Void)?

    /// `onFull` gets the recording if it reaches the longest it can be, or something interrupts it.
    func start(onFull: @escaping (FileDraft?) -> Void) async {
        problem = nil
        VoicePlayer.shared.stop()
        guard await AVAudioApplication.requestRecordPermission() else {
            problem = "To record a voice message, allow Ligatures to use the microphone in Settings."
            return
        }
        guard !recording else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setActive(true)
            let r = try AVAudioRecorder(url: try TemporaryFiles.place("Voice message.m4a"), settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 44100,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 64000,
            ])
            guard r.record(forDuration: Self.most) else { throw CocoaError(.fileWriteUnknown) }
            recorder = r
            self.onFull = onFull
            recording = true
            elapsed = 0
            timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, let r = self.recorder else { return }
                    if r.isRecording { self.elapsed = r.currentTime } else if let done = self.onFull { done(self.stop()) }
                }
            }
        } catch {
            cancel()
            problem = "The microphone couldn’t be used. Try again."
        }
    }

    /// Stops, and gives you what was recorded. Nil if it was only a tap.
    func stop() -> FileDraft? {
        guard let r = recorder else { return nil }
        let seconds = max(elapsed, r.currentTime)
        r.stop()
        let data = try? Data(contentsOf: r.url)
        r.deleteRecording()
        reset()
        guard let data, !data.isEmpty, seconds >= 0.5 else { return nil }
        return FileDraft(kind: .voice, name: "Voice message.m4a", type: "audio/mp4", data: data, duration: (seconds * 10).rounded() / 10)
    }

    func cancel() {
        recorder?.stop()
        recorder?.deleteRecording()
        reset()
    }

    private func reset() {
        timer?.invalidate()
        timer = nil
        onFull = nil
        guard recorder != nil || recording else { return }
        recorder = nil
        recording = false
        elapsed = 0
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
