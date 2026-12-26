import Foundation
import PencilKit

// Converts handwriting documents' ink between PencilKit and portable ink, so
// the Mac can save files that released iPad builds read as their own.
private struct ConversionRequest: Decodable {
    let mode: String
    let nativeData: Data
    let portable: PortableInk?
}

private struct ConversionResult: Encodable {
    var nativeData: Data? = nil
    let portable: PortableInk?
}

private func convert(_ request: ConversionRequest) throws -> ConversionResult {
    // PencilKit traps without a bundle identifier. An unbundled dev binary can
    // lack one (Tauri's embedded plist comes first), so fall back instead.
    guard Bundle.main.bundleIdentifier != nil else { throw CocoaError(.featureUnsupported) }
    switch request.mode {
    case "portable":
        // PortableInk.exporting returns nil past the portable size limits.
        return ConversionResult(portable: PortableInk.exporting(try PKDrawing(data: request.nativeData)))
    case "native":
        guard let portable = request.portable else { throw CocoaError(.fileReadCorruptFile) }
        // Indexed strokes keep their original PencilKit ink, path and mask.
        let drawing = try DrawingDocument(version: 2, nativeData: request.nativeData, width: 1, height: 1,
                                          geometry: nil, portable: portable).drawing()
        return ConversionResult(nativeData: drawing.dataRepresentation(), portable: PortableInk.exporting(drawing))
    default:
        throw CocoaError(.featureUnsupported)
    }
}

/// Reads a JSON request and writes a malloc'd JSON result, or an error message,
/// to `output`. Returns 0 on success. Free the output with `memnoter_ink_free`.
@_cdecl("memnoter_ink_convert")
public func inkConvert(_ input: UnsafePointer<UInt8>?, _ length: Int,
                       _ output: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?,
                       _ outputLength: UnsafeMutablePointer<Int>?) -> Int32 {
    guard let input, let output, let outputLength else { return 1 }
    var status: Int32 = 0
    let bytes: Data
    do {
        let request = try JSONDecoder().decode(ConversionRequest.self, from: Data(bytes: input, count: length))
        bytes = try JSONEncoder().encode(convert(request))
    } catch {
        status = 1
        bytes = Data(error.localizedDescription.utf8)
    }
    let buffer = malloc(max(1, bytes.count))!.assumingMemoryBound(to: UInt8.self)
    bytes.copyBytes(to: buffer, count: bytes.count)
    output.pointee = buffer
    outputLength.pointee = bytes.count
    return status
}

@_cdecl("memnoter_ink_free")
public func inkFree(_ pointer: UnsafeMutablePointer<UInt8>?) { free(pointer) }
