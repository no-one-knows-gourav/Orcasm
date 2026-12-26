// Things that macOS can do but Node.js cannot. Started by src/system/apple.ts.
//
//     apple-tools image <file> <new.jpg> <longest side>
//     apple-tools video <file> <folder> <most frames> <longest side>
//     apple-tools sound <file> <new.wav>
//     apple-tools read-text <image>
//     apple-tools describe-image <image>
//     apple-tools read-clipboard        writes the text of the clipboard
//     apple-tools write-clipboard       reads the text from standard input
//
// Writes its answer to standard output. "image", "video" and "sound" answer
// with one line of JSON. On failure, it writes the reason to standard error.

import AVFoundation
import AppKit
import ImageIO
import UniformTypeIdentifiers
import Vision

struct Problem: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

func answer(_ value: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: value)
    print(String(decoding: data, as: UTF8.self))
}

// --- Images

/// Opens any image that macOS knows, upright, and not larger than needed.
func openImage(_ path: String, longestSide: Int) throws -> CGImage {
    let url = URL(fileURLWithPath: path) as CFURL
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,  // photos may be stored sideways
        kCGImageSourceThumbnailMaxPixelSize: longestSide,
    ]
    guard let source = CGImageSourceCreateWithURL(url, nil),
        let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else { throw Problem("This is not an image that macOS can open") }
    return image
}

func saveJPEG(_ image: CGImage, _ path: String) throws {
    // JPEG has no transparency. Without a background, it would become black.
    let size = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    guard
        let canvas = CGContext(
            data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw Problem("The image could not be converted") }
    canvas.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    canvas.fill(size)
    canvas.draw(image, in: size)

    let url = URL(fileURLWithPath: path) as CFURL
    let options = [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary
    guard let flat = canvas.makeImage(),
        let file = CGImageDestinationCreateWithURL(url, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw Problem("The image could not be converted") }
    CGImageDestinationAddImage(file, flat, options)
    if !CGImageDestinationFinalize(file) { throw Problem("The image could not be saved") }
}

/// All text in an image, line by line.
func readText(_ path: String) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.automaticallyDetectsLanguage = true
    try VNImageRequestHandler(cgImage: openImage(path, longestSide: 4096)).perform([request])
    let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    return lines.joined(separator: "\n")
}

/// What an image probably shows, the likeliest first.
func describeImage(_ path: String) throws -> String {
    let labels = VNClassifyImageRequest()
    let faces = VNDetectFaceRectanglesRequest()
    let codes = VNDetectBarcodesRequest()
    let handler = VNImageRequestHandler(cgImage: try openImage(path, longestSide: 2048))
    try handler.perform([labels, faces, codes])
    let names = (labels.results ?? []).filter { $0.confidence > 0.3 }.prefix(8).map {
        "\($0.identifier.replacingOccurrences(of: "_", with: " ")) (\(Int($0.confidence * 100)) %)"
    }
    var lines = ["Shows: \(names.isEmpty ? "nothing that was recognised" : names.joined(separator: ", "))"]
    lines.append("Faces: \(faces.results?.count ?? 0)")
    for code in codes.results ?? [] {
        if let text = code.payloadStringValue { lines.append("Barcode or QR code: \(text)") }
    }
    return lines.joined(separator: "\n")
}

// --- Video and sound

func saveFrames(_ path: String, _ folder: String, most: Int, longestSide: Int) async throws {
    let video = AVURLAsset(url: URL(fileURLWithPath: path))
    guard try await !video.loadTracks(withMediaType: .video).isEmpty else {
        throw Problem("This is not a video that macOS can open")
    }
    let seconds = try await video.load(.duration).seconds
    let generator = AVAssetImageGenerator(asset: video)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: longestSide, height: longestSide)
    // Any frame close to the right moment will do. Exact ones take much longer.
    let tolerance = CMTime(seconds: min(0.5, seconds / Double(most) / 4), preferredTimescale: 600)
    generator.requestedTimeToleranceBefore = tolerance
    generator.requestedTimeToleranceAfter = tolerance

    // One frame per second at most, each from the middle of its part.
    let count = max(1, min(most, Int(seconds.rounded())))
    var frames: [[String: Any]] = []
    for number in 0..<count {
        let moment = seconds * (Double(number) + 0.5) / Double(count)
        let time = CMTime(seconds: moment, preferredTimescale: 600)
        guard let image = try? await generator.image(at: time).image else { continue }
        let file = "\(folder)/frame-\(number).jpg"
        try saveJPEG(image, file)
        frames.append(["file": file, "seconds": moment])
    }
    if frames.isEmpty { throw Problem("No picture could be read from this video") }
    let hasSound = try await !video.loadTracks(withMediaType: .audio).isEmpty
    try answer(["seconds": seconds, "frames": frames, "hasSound": hasSound])
}

/// Saves the sound the way speech models want it: 16,000 values per second.
func saveSound(_ path: String, _ newPath: String) async throws {
    let asset = AVURLAsset(url: URL(fileURLWithPath: path))
    guard let track = try await asset.loadTracks(withMediaType: .audio).first else {
        throw Problem("There is no sound that macOS can open in this file")
    }
    let format: [String: Any] = [
        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000,
        AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
        AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
    ]
    let reader = try AVAssetReader(asset: asset)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: format)
    reader.add(output)
    let file = try AVAudioFile(
        forWriting: URL(fileURLWithPath: newPath), settings: format,
        commonFormat: .pcmFormatInt16, interleaved: true)
    guard reader.startReading() else { throw reader.error ?? Problem("The sound cannot be read") }
    while let sample = output.copyNextSampleBuffer() {
        let count = AVAudioFrameCount(CMSampleBufferGetNumSamples(sample))
        guard count > 0,
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: count)
        else { continue }
        buffer.frameLength = count
        CMSampleBufferCopyPCMDataIntoAudioBufferList(
            sample, at: 0, frameCount: Int32(count), into: buffer.mutableAudioBufferList)
        try file.write(from: buffer)
    }
    if reader.status == .failed { throw reader.error ?? Problem("The sound cannot be read") }
    try answer(["seconds": try await asset.load(.duration).seconds])
}

// --- The start

/// Tests use a clipboard of their own, so that they leave the user's alone.
let clipboard =
    ProcessInfo.processInfo.environment["ORCASM_CLIPBOARD"].map {
        NSPasteboard(name: NSPasteboard.Name($0))
    } ?? .general

func number(_ text: String) throws -> Int {
    guard let value = Int(text), value > 0 else { throw Problem("Not a number: \(text)") }
    return value
}

func run(_ arguments: [String]) async throws {
    switch (arguments.first, arguments.count) {
    case ("image", 4):
        let image = try openImage(arguments[1], longestSide: number(arguments[3]))
        try saveJPEG(image, arguments[2])
        try answer(["width": image.width, "height": image.height])
    case ("video", 5):
        try await saveFrames(
            arguments[1], arguments[2], most: number(arguments[3]), longestSide: number(arguments[4]))
    case ("sound", 3):
        try await saveSound(arguments[1], arguments[2])
    case ("read-text", 2):
        print(try readText(arguments[1]))
    case ("describe-image", 2):
        print(try describeImage(arguments[1]))
    case ("read-clipboard", 1):
        print(clipboard.string(forType: .string) ?? "", terminator: "")
    case ("write-clipboard", 1):
        let text = String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self)
        clipboard.clearContents()
        if !clipboard.setString(text, forType: .string) { throw Problem("The clipboard refused it") }
    default:
        throw Problem("Unknown command: \(arguments.joined(separator: " "))")
    }
}

do {
    try await run(Array(CommandLine.arguments.dropFirst()))
} catch {
    let reason = (error as? Problem)?.description ?? error.localizedDescription
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}
