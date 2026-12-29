// Temporary. A short MOV made from a screenshot of the app, saying where it was
// taken as a camera video does.
// usage: swift make_movie.swift screenshot.png out.mov
import AVFoundation
import CoreGraphics
import ImageIO

let arguments = CommandLine.arguments
let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: arguments[1]) as CFURL, nil)!
let image = CGImageSourceCreateImageAtIndex(source, 0, nil)!
let width = 590
let height = (image.height * width / image.width) / 2 * 2

let writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: arguments[2]), fileType: .mov)
let location = AVMutableMetadataItem()
location.identifier = .quickTimeMetadataLocationISO6709
location.dataType = kCMMetadataBaseDataType_UTF8 as String
location.value = "+51.5074-000.1278/" as NSString
let created = AVMutableMetadataItem()
created.identifier = .quickTimeMetadataCreationDate
created.value = ISO8601DateFormatter().string(from: Date()) as NSString
writer.metadata = [location, created]

let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
])
let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
])
writer.add(input)
precondition(writer.startWriting())
writer.startSession(atSourceTime: .zero)
for index in 0..<90 {
    var buffer: CVPixelBuffer?
    CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &buffer)
    let pixels = buffer!
    CVPixelBufferLockBaseAddress(pixels, [])
    let context = CGContext(data: CVPixelBufferGetBaseAddress(pixels), width: width, height: height,
                            bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pixels),
                            space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    context.setFillColor(CGColor(red: 0.5, green: 0.5, blue: 0.5, alpha: 0.6))
    context.fillEllipse(in: CGRect(x: 80 + index * 4, y: height / 2 + index, width: 48, height: 48))
    CVPixelBufferUnlockBaseAddress(pixels, [])
    while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(10)) }
    precondition(frames.append(pixels, withPresentationTime: CMTime(value: CMTimeValue(index), timescale: 30)))
}
input.markAsFinished()
await writer.finishWriting()
precondition(writer.status == .completed, "\(String(describing: writer.error))")
