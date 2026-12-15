import AVFoundation
import SwiftUI

/// Recording and playing how to say someone’s name. One at a time across the app, so the
/// button under their name and the one by the Pronunciation field stay in step.
@MainActor
@Observable
final class SayAudio: NSObject {
    static let shared = SayAudio()
    static let maxSeconds: Double = 10

    /// Whose name is being recorded, and for how long so far.
    private(set) var recordingId: String?
    private(set) var elapsed: Double = 0
    /// Whose recording is playing (or loading to play).
    private(set) var playingId: String?

    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var store: Store?

    private var fileURL: URL { FileManager.default.temporaryDirectory.appendingPathComponent("pronunciation.m4a") }

    // MARK: Recording

    func record(_ id: String, store: Store) async {
        stopPlaying()
        cancel()
        guard await AVAudioApplication.requestRecordPermission() else {
            store.alert("Microphone Is Off", "To record how to say a name, allow Ligatures to use the microphone in Settings.")
            return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setActive(true)
            // AAC in an MP4 box: small, and plays in every browser as well as here.
            let r = try AVAudioRecorder(url: fileURL, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 22050,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 48000,
            ])
            guard r.record(forDuration: Self.maxSeconds) else { throw CocoaError(.fileWriteUnknown) }
            recorder = r
            self.store = store
            recordingId = id
            elapsed = 0
            timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, let r = self.recorder else { return }
                    if r.isRecording { self.elapsed = r.currentTime } else { Task { await self.finish() } }
                }
            }
        } catch {
            cancel()
            store.alert("Couldn’t Record", "The microphone couldn’t be used. Try again.")
        }
    }

    /// Stop and save.
    func finish() async {
        guard let r = recorder, let id = recordingId, let store else { return }
        let seconds = max(elapsed, r.currentTime)
        r.stop()
        reset()
        guard let data = try? Data(contentsOf: fileURL), !data.isEmpty, seconds >= 0.3 else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        await store.savePronunciation(id, audio: data, seconds: (seconds * 10).rounded() / 10)
    }

    /// Stop without saving.
    func cancel() {
        guard recorder != nil else { return }
        recorder?.stop()
        recorder?.deleteRecording()
        reset()
    }

    private func reset() {
        timer?.invalidate()
        timer = nil
        recorder = nil
        recordingId = nil
        elapsed = 0
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // MARK: Playing

    /// Play their recording; tapping again stops it.
    func play(_ id: String, store: Store) async {
        if playingId == id { return stopPlaying() }
        stopPlaying()
        cancel()
        playingId = id
        do {
            guard let data = try await store.pronunciationAudio(id), playingId == id else {
                if playingId == id { playingId = nil }
                return
            }
            let session = AVAudioSession.sharedInstance()
            // Plays even with the ringer switch off: you asked to hear it.
            try session.setCategory(.playback, mode: .spokenAudio)
            try session.setActive(true)
            let p = try AVAudioPlayer(data: data)
            p.delegate = self
            player = p
            p.play()
        } catch {
            playingId = nil
            store.handle(error)
        }
    }

    func stopPlaying() {
        player?.stop()
        player = nil
        if playingId != nil {
            playingId = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }
}

extension SayAudio: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            if self.player === player { self.stopPlaying() }
        }
    }
}

/// The play button: a speaker that fills in while it plays.
struct SayPlayButton: View {
    let contactId: String
    var size: CGFloat = 15
    @Environment(Store.self) private var store
    private var audio: SayAudio { SayAudio.shared }

    var body: some View {
        let playing = audio.playingId == contactId
        Button {
            Task { await audio.play(contactId, store: store) }
        } label: {
            Image(systemName: playing ? "speaker.wave.2.fill" : "speaker.wave.2")
                .font(.system(size: size, weight: .medium))
                .symbolEffect(.variableColor.iterative, isActive: playing)
                .foregroundStyle(playing ? Color.accentColor : Color.secondary)
                .frame(minWidth: 32, minHeight: 32)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(playing ? "Stop" : "Play how to say their name")
    }
}

/// By the Pronunciation field: record, then play. Hold the play button to record again or delete.
struct SayControls: View {
    let contactId: String
    @Environment(Store.self) private var store
    @State private var confirmDelete = false
    private var audio: SayAudio { SayAudio.shared }

    var body: some View {
        let has = store.details[contactId]?.pronunciation != nil
        let archived = store.details[contactId]?.archived != nil
        Group {
            if audio.recordingId == contactId {
                Button {
                    Task { await audio.finish() }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 11, weight: .bold))
                            .symbolEffect(.pulse, options: .repeating)
                        Text(String(format: "0:%02d", min(Int(SayAudio.maxSeconds), Int(audio.elapsed))))
                            .font(.app(.subheadline, .medium))
                            .monospacedDigit()
                    }
                    .foregroundStyle(Theme.no)
                    .padding(.horizontal, 10)
                    .frame(height: 30)
                    .background(Capsule().fill(Theme.no.opacity(0.12)))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Stop recording")
            } else if has {
                SayPlayButton(contactId: contactId)
                    .contextMenu {
                        if !archived {
                            Button { Task { await audio.record(contactId, store: store) } } label: { Label("Record Again", systemImage: "mic") }
                            Button(role: .destructive) { confirmDelete = true } label: { Label("Delete Recording", systemImage: "trash") }
                        }
                    }
            } else if !archived {
                Button {
                    Task { await audio.record(contactId, store: store) }
                } label: {
                    Image(systemName: "mic")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(minWidth: 32, minHeight: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Record how to say their name")
            }
        }
        .sensoryFeedback(.start, trigger: audio.recordingId == contactId) { _, on in on }
        .confirmationDialog("Delete the recording of their name?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete Recording", role: .destructive) {
                audio.stopPlaying()
                Task { await store.deletePronunciation(contactId) }
            }
        }
        // Leaving the card turns the microphone off without saving.
        .onDisappear { if audio.recordingId == contactId { audio.cancel() } }
    }
}
