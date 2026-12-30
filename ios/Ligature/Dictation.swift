import AVFoundation
import Speech
import SwiftUI

/// Turns what you say into text as you say it, for Log Updates. On the iPhone itself when its
/// language allows, otherwise through Apple.
@MainActor
@Observable
final class Dictation {
    private(set) var listening = false
    private(set) var error: String?

    @ObservationIgnored private lazy var engine = AVAudioEngine()
    @ObservationIgnored private let feed = AudioFeed()
    @ObservationIgnored private var recognizer: SFSpeechRecognizer?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private var names: [String] = []
    @ObservationIgnored private var heard: (String) -> Void = { _ in }
    /// Between starting and listening, or stopping and stopped.
    @ObservationIgnored private var starting = false
    @ObservationIgnored private var wanted = false
    /// Counts recognition tasks, so a finished one’s last words can’t land on the next.
    @ObservationIgnored private var round = 0
    /// Everything settled so far, and what’s being heard now.
    @ObservationIgnored private var kept = ""
    @ObservationIgnored private var current = ""
    @ObservationIgnored private var paused = false
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var finished: CheckedContinuation<Void, Never>?

    /// `names`: words to listen for (your contacts’). `heard` gets everything said since starting.
    func start(names: [String], heard: @escaping (String) -> Void) async {
        guard !listening, !starting else { return }
        starting = true
        wanted = true
        defer { starting = false }
        error = nil
        guard await Self.askSpeech(), await AVAudioApplication.requestRecordPermission() else {
            error = "To talk, allow Ligatures to use the microphone and speech recognition in the Settings app. You can always type."
            return
        }
        // Closed while iOS was asking.
        guard wanted, !Task.isCancelled else { return }
        guard let r = SFSpeechRecognizer(), r.isAvailable else {
            error = "Listening isn’t available just now. Type it instead."
            return
        }
        recognizer = r
        self.names = names
        self.heard = heard
        kept = ""
        current = ""
        failures = 0
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let format = engine.inputNode.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { throw CocoaError(.featureUnsupported) }
            Self.tap(engine.inputNode, format: format, feed: feed)
            engine.prepare()
            try engine.start()
        } catch {
            shutDown()
            self.error = "The microphone couldn’t be used. Try again, or type it instead."
            return
        }
        listening = true
        listen()
    }

    /// Stop, letting the last words come in first.
    func stop() async {
        guard listening, !starting else { return }
        starting = true
        defer { starting = false }
        listening = false
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        feed.end()
        let mine = round
        await withCheckedContinuation { c in
            finished = c
            Task {
                try? await Task.sleep(for: .seconds(1.5))
                if mine == round { done() }
            }
        }
        shutDown()
    }

    /// Stop now; nothing more is heard.
    func cancel() {
        wanted = false
        guard listening else { return }
        listening = false
        shutDown()
    }

    private func done() {
        finished?.resume()
        finished = nil
    }

    private func shutDown() {
        round += 1
        done()
        task?.cancel()
        task = nil
        feed.end()
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// One stretch of listening. Recognition ends itself now and then; another carries on from there.
    private func listen() {
        guard let recognizer else { return }
        round += 1
        let mine = round
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        request.contextualStrings = names
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        feed.use(request)
        task = Self.recognize(recognizer, request) { [weak self] text, ended, over, failed in
            Task { @MainActor in
                guard let self, self.round == mine else { return }
                self.take(text, ended: ended, over: over, failed: failed)
            }
        }
    }

    private func take(_ text: String?, ended: Bool, over: Bool, failed: Bool) {
        if let text, !text.isEmpty {
            // After a pause, some versions of iOS start over with an empty transcript rather than
            // carrying on. Keep what came before when that happens.
            let start = current.prefix(8).lowercased()
            let restarted = !current.isEmpty && !text.lowercased().hasPrefix(start) && (paused || text.count < current.count / 2)
            if restarted { keep() }
            current = text
            paused = ended
            failures = 0
            heard(joined)
        }
        guard over || failed else { return }
        keep()
        if !listening { return done() }
        failures += failed ? 1 : 0
        if failures > 3 {
            cancel()
            error = "Couldn’t keep listening. Type the rest, or try again."
        } else {
            listen()
        }
    }

    private func keep() {
        kept = joined
        current = ""
        paused = false
    }

    private var joined: String { [kept, current].filter { !$0.isEmpty }.joined(separator: " ") }

    // These run off the main thread, so they’re kept apart from everything above.

    private nonisolated static func askSpeech() async -> Bool {
        await withCheckedContinuation { c in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0 == .authorized) }
        }
    }

    private nonisolated static func tap(_ node: AVAudioInputNode, format: AVAudioFormat, feed: AudioFeed) {
        node.removeTap(onBus: 0)
        node.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in feed.append(buffer) }
    }

    private nonisolated static func recognize(_ r: SFSpeechRecognizer, _ request: SFSpeechAudioBufferRecognitionRequest,
                                              _ take: @escaping @Sendable (String?, Bool, Bool, Bool) -> Void) -> SFSpeechRecognitionTask {
        r.recognitionTask(with: request) { result, error in
            take(result?.bestTranscription.formattedString, result?.speechRecognitionMetadata != nil, result?.isFinal ?? false, error != nil)
        }
    }
}

/// Hands microphone audio to whichever recognition is running.
private final class AudioFeed: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?

    func use(_ r: SFSpeechAudioBufferRecognitionRequest) { lock.withLock { request = r } }
    func append(_ b: AVAudioPCMBuffer) { lock.withLock { request?.append(b) } }
    func end() {
        lock.withLock {
            request?.endAudio()
            request = nil
        }
    }
}
