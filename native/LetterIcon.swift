import AppKit
import Foundation

// Generate an ICNS directly: no user-maintained PNGs, iconsets, or image editor.
let args = CommandLine.arguments
if args.count != 4 { fputs("usage: LetterIcon LETTER HEX OUTPUT.icns\n", stderr); exit(2) }
let letter = String(args[1].prefix(1)).uppercased()
let hex = args[2].replacingOccurrences(of: "#", with: "")
guard hex.count == 6, let rgb = UInt32(hex, radix: 16) else { exit(2) }
let color = NSColor(srgbRed: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255, blue: CGFloat(rgb & 255) / 255, alpha: 1)
func word(_ value: UInt32) -> Data { var be = value.bigEndian; return Data(bytes: &be, count: 4) }
var payload = Data()
for (size, kind) in [(16,"icp4"),(32,"icp5"),(64,"icp6"),(128,"ic07"),(256,"ic08"),(512,"ic09"),(1024,"ic10")] {
    let s = CGFloat(size)
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0), let context = NSGraphicsContext(bitmapImageRep: bitmap) else { exit(3) }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    NSColor(srgbRed: 0.97, green: 0.97, blue: 0.98, alpha: 1).setFill()
    NSBezierPath(roundedRect: NSRect(x: s * 0.04, y: s * 0.04, width: s * 0.92, height: s * 0.92), xRadius: s * 0.21, yRadius: s * 0.21).fill()
    let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: s * 0.69, weight: .bold), .foregroundColor: color]
    let text = NSAttributedString(string: letter, attributes: attributes)
    let bounds = text.size()
    text.draw(at: NSPoint(x: (s-bounds.width)/2, y: (s-bounds.height)/2))
    context.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    guard let png = bitmap.representation(using: .png, properties: [:]) else { exit(3) }
    payload.append(kind.data(using: .ascii)!)
    payload.append(word(UInt32(png.count + 8)))
    payload.append(png)
}
var result = Data("icns".utf8)
result.append(word(UInt32(payload.count + 8)))
result.append(payload)
try result.write(to: URL(fileURLWithPath: args[3]), options: .atomic)
