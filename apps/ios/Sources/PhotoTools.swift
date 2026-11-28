import CoreGraphics
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Problems the phone can see by itself, without a connection.
nonisolated enum PhotoIssue: Equatable, Sendable {
    case tooDark, tooBright, blurry
}

nonisolated struct PreparedPhoto: Sendable {
    let jpeg: Data
    let issue: PhotoIssue?
}

nonisolated enum PhotoTools {
    /// Shrinks to 2048 px, which keeps meter numbers readable. Re-encoding also removes the GPS position.
    @concurrent static func prepare(_ data: Data) async -> PreparedPhoto? {
        guard let image = scaled(data, to: 2048) else { return nil }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return PreparedPhoto(jpeg: output as Data, issue: issue(in: image))
    }

    @concurrent static func thumbnail(_ data: Data) async -> UIImage? { scaled(data, to: 300).map { UIImage(cgImage: $0) } }

    private static func scaled(_ data: Data, to size: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: size,
        ] as CFDictionary)
    }

    /// A hint, not a verdict: the worker can always keep the photo. Sharpness is the spread of the Laplacian on a
    /// small grey copy. The best part of the picture counts, so a sharp meter on a plain wall isn't called blurry.
    static func issue(in image: CGImage) -> PhotoIssue? {
        let scale = 512 / Double(max(image.width, image.height))
        let width = max(16, Int(Double(image.width) * scale)), height = max(16, Int(Double(image.height) * scale))
        var pixels = [UInt8](repeating: 0, count: width * height)
        let isDrawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            context.interpolationQuality = .medium
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard isDrawn else { return nil }
        let mean = pixels.reduce(0.0) { $0 + Double($1) } / Double(pixels.count)
        if mean < 28 { return .tooDark }
        if mean > 240 { return .tooBright }

        let grid = 4
        var sharpest = 0.0
        for row in 0..<grid {
            for column in 0..<grid {
                var sum = 0.0, squares = 0.0, count = 0.0
                for y in max(1, row * height / grid)..<min(height - 1, (row + 1) * height / grid) {
                    for x in max(1, column * width / grid)..<min(width - 1, (column + 1) * width / grid) {
                        let i = y * width + x
                        let value = Double(Int(pixels[i - 1]) + Int(pixels[i + 1]) + Int(pixels[i - width]) + Int(pixels[i + width]) - 4 * Int(pixels[i]))
                        sum += value
                        squares += value * value
                        count += 1
                    }
                }
                if count > 0 { sharpest = max(sharpest, squares / count - (sum / count) * (sum / count)) }
            }
        }
        return sharpest < 60 ? .blurry : nil
    }
}
