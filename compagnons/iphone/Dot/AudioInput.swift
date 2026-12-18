import AVFoundation
import Foundation

typealias Sentence = @MainActor (Data) -> Void

@MainActor
protocol CallMicrophone: AnyObject {
    func permission() async -> Bool
    func start() throws
    func listen(_ callback: Sentence?)
    func mute(_ muted: Bool) throws
    func stop()
    var isRunning: Bool { get }
}

// Seul un segment de parole terminé passe au client. Aucun fichier audio n'est créé.
@MainActor
final class AudioInput: CallMicrophone {
    private var engine: AVAudioEngine?
    private let gate = VoiceGate()
    private var installed = false
    private var ownsSession = false
    var isRunning: Bool { engine?.isRunning == true }

    func permission() async -> Bool {
        await withCheckedContinuation { reply in
            AVAudioApplication.requestRecordPermission { granted in reply.resume(returning: granted) }
        }
    }

    func start() throws {
        // Après une réinitialisation des services audio, l'ancien moteur est inutilisable.
        let engine = AVAudioEngine()
        self.engine = engine
        let session = AVAudioSession.sharedInstance()
        #if compiler(>=6.2)
        let handsFree: AVAudioSession.CategoryOptions = .allowBluetoothHFP
        #else
        let handsFree: AVAudioSession.CategoryOptions = .allowBluetooth
        #endif
        try session.setCategory(.playAndRecord, mode: .voiceChat,
                                options: [handsFree, .defaultToSpeaker])
        try session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)
        ownsSession = true
        let input = engine.inputNode
        try? input.setVoiceProcessingEnabled(true)
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate >= 8000, format.commonFormat == .pcmFormatFloat32 else {
            throw DotProblem("Micro non disponible sur la sortie audio actuelle.")
        }
        let rate = format.sampleRate
        let capture = gate
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            guard let channel = buffer.floatChannelData?[0] else { return }
            let length = Int(buffer.frameLength)
            let samples = buffer.stride == 1
                ? Array(UnsafeBufferPointer(start: channel, count: length))
                : (0..<length).map { channel[$0 * buffer.stride] }
            capture.offer(samples, rate: rate)
        }
        installed = true
        engine.prepare()
        try engine.start()
    }

    func listen(_ callback: Sentence?) { gate.set(callback) }
    func mute(_ muted: Bool) throws {
        listen(nil)
        guard let engine else { throw DotProblem("Appel terminé.") }
        if muted { engine.stop() }
        else { try engine.start() }
    }

    func stop() {
        listen(nil)
        if installed, let engine {
            engine.inputNode.removeTap(onBus: 0)
            installed = false
        }
        engine?.stop()
        engine = nil
        if ownsSession {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            ownsSession = false
        }
    }
}

// Les trames arrivées avant une coupure sont invalidées aussi côté PhoneCall.
private final class VoiceGate {
    private let queue = DispatchQueue(label: "dot.voice.gate", qos: .userInitiated)
    private var send: Sentence?
    private var segmenter = VoiceSegmenter()

    func set(_ callback: Sentence?) {
        queue.async { [weak self] in
            self?.segmenter = VoiceSegmenter()
            self?.send = callback
        }
    }

    func offer(_ block: [Float], rate: Double) {
        queue.async { [weak self] in
            guard let self, let send = self.send,
                  let packet = self.segmenter.consume(block, rate: rate) else { return }
            self.send = nil
            DispatchQueue.main.async { send(packet) }
        }
    }
}

// PCM 16 bits mono à 16 kHz, trames de 20 ms, 560 ms de silence, 30 s maximum.
struct VoiceSegmenter {
    private var ratePhase: Double = 0
    private var total: Float = 0
    private var count = 0
    private var samples = [Int16]()
    private var frames = [Data]()
    private var active = false
    private var floor = 0.004
    private var silence = 0
    private var loud = 0
    private var voiced = 0

    private mutating func reset() {
        frames.removeAll(keepingCapacity: true)
        samples.removeAll(keepingCapacity: true)
        active = false
        silence = 0
        loud = 0
        voiced = 0
        ratePhase = 0
        total = 0
        count = 0
    }

    mutating func consume(_ block: [Float], rate: Double) -> Data? {
        guard rate.isFinite && rate >= 8000 else { return nil }
        for item in block {
            let value = item.isFinite ? min(1, max(-1, item)) : 0
            total += value
            count += 1
            ratePhase += 16000
            if ratePhase < rate { continue }
            let sample = Int16(clamping: Int((total / Float(count)) * 32767))
            while ratePhase >= rate {
                samples.append(sample.littleEndian)
                ratePhase -= rate
                if samples.count == 320 {
                    if let packet = analyze() { return packet }
                    samples.removeAll(keepingCapacity: true)
                }
            }
            total = 0
            count = 0
        }
        return nil
    }

    private mutating func analyze() -> Data? {
        let level = sqrt(samples.reduce(0.0) { $0 + Double($1) * Double($1) } / 320) / 32768
        let high = level > max(0.014, min(0.08, floor * 2.7))
        if !active && !high { floor = floor * 0.96 + level * 0.04 }
        frames.append(samples.withUnsafeBytes { Data($0) })
        if !active && frames.count > 16 { frames.removeFirst() }
        loud = high ? loud + 1 : 0
        if !active && loud >= 4 { active = true; voiced = loud - 1 }
        guard active else { return nil }
        if high { silence = 0; voiced += 1 } else { silence += 1 }
        guard silence >= 28 || frames.count >= 1500 else { return nil }
        defer { reset() }
        guard voiced > 6 else { return nil }
        return frames.reduce(into: Data(capacity: frames.count * 640)) { $0.append($1) }
    }
}
