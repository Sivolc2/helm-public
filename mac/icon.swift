// Draws the Helm mark (ring, arc, node) to a PNG.  swift icon.swift out.png 1024
import Cocoa
let out = CommandLine.arguments[1], n = CGFloat(Double(CommandLine.arguments[2])!)
let img = NSImage(size: NSSize(width: n, height: n))
img.lockFocus()
let r = NSRect(x: n * 0.06, y: n * 0.06, width: n * 0.88, height: n * 0.88)
NSGradient(colors: [NSColor(red: 0.11, green: 0.2, blue: 0.24, alpha: 1), NSColor(red: 0.047, green: 0.09, blue: 0.118, alpha: 1)])!
    .draw(in: NSBezierPath(roundedRect: r, xRadius: n * 0.2, yRadius: n * 0.2), angle: -60)
let c = NSPoint(x: n / 2, y: n / 2), cyan = NSColor(red: 0.37, green: 0.84, blue: 0.91, alpha: 1)
let ring = NSBezierPath(); ring.appendArc(withCenter: c, radius: n * 0.27, startAngle: 0, endAngle: 360)
cyan.withAlphaComponent(0.35).setStroke(); ring.lineWidth = n * 0.012; ring.stroke()
let arc = NSBezierPath(); arc.appendArc(withCenter: c, radius: n * 0.27, startAngle: 0, endAngle: 90)
cyan.setStroke(); arc.lineWidth = n * 0.035; arc.lineCapStyle = .round; arc.stroke()
cyan.setFill(); NSBezierPath(ovalIn: NSRect(x: c.x - n * 0.05, y: c.y - n * 0.05, width: n * 0.1, height: n * 0.1)).fill()
NSColor(red: 1, green: 0.7, blue: 0.3, alpha: 1).setFill()
NSBezierPath(ovalIn: NSRect(x: c.x + n * 0.27 - n * 0.03, y: c.y - n * 0.03, width: n * 0.06, height: n * 0.06)).fill()
img.unlockFocus()
try! NSBitmapImageRep(data: img.tiffRepresentation!)!.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
