import CoreText
import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

// MARK: Colours

private struct PasserelleColorsKey: EnvironmentKey {
    static let defaultValue: PasserelleColors? = nil
}

extension EnvironmentValues {
    /// Colours forced on the design system. `nil` follows the system appearance.
    var passerelleColors: PasserelleColors? {
        get { self[PasserelleColorsKey.self] }
        set { self[PasserelleColorsKey.self] = newValue }
    }
}

public extension View {
    /// Forces the design system's colours, e.g. `.passerelleColors(.dark)`. By default it follows the system.
    func passerelleColors(_ colors: PasserelleColors?) -> some View {
        environment(\.passerelleColors, colors)
    }
}

/// Reads the design system's colours for the current appearance.
@propertyWrapper
struct PasColors: DynamicProperty {
    @Environment(\.passerelleColors) private var forced
    @Environment(\.colorScheme) private var scheme

    var wrappedValue: PasserelleColors { forced ?? (scheme == .dark ? .dark : .light) }
}

extension PasserelleColors {
    /// The field well: a tint of the text colour, so it reads on any surface.
    var well: Color { text.opacity(PasAlpha.well) }
}

// MARK: Type

/// Lexend sets every word; Martian Mono sets amounts, numbers and references. Both SIL OFL.
enum PasFonts {
    private static let files = [
        "Lexend-Regular", "Lexend-Medium", "Lexend-SemiBold", "Lexend-Bold", "MartianMono-Regular", "MartianMono-Medium",
    ]

    /// Registers the bundled fonts once for the process.
    static let registered: Bool = {
        for name in files {
            guard let url = Bundle.module.url(forResource: name, withExtension: "ttf") else { continue }
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
        return true
    }()

    static func name(_ token: PasTypeToken) -> String {
        if token.mono { return token.weight == .medium ? "MartianMono-Medium" : "MartianMono-Regular" }
        switch token.weight {
        case .medium: return "Lexend-Medium"
        case .semibold: return "Lexend-SemiBold"
        case .bold: return "Lexend-Bold"
        default: return "Lexend-Regular"
        }
    }
}

extension PasTypeToken {
    /// The same token one weight up, e.g. an error under a field.
    var emphasized: PasTypeToken {
        let next: Font.Weight = weight == .regular ? .medium : weight == .medium ? .semibold : .bold
        return PasTypeToken(mono: mono, size: size, lineHeight: lineHeight, weight: next, tracking: tracking)
    }

    /// The same token at another weight.
    func weight(_ w: Font.Weight) -> PasTypeToken {
        PasTypeToken(mono: mono, size: size, lineHeight: lineHeight, weight: w, tracking: tracking)
    }

    /// Scales with Dynamic Type, relative to the closest system style.
    var font: Font {
        _ = PasFonts.registered
        let style: Font.TextStyle = size >= 30 ? .largeTitle : size >= 22 ? .title2 : size >= 18 ? .title3 : size >= 15 ? .body : .caption
        return .custom(PasFonts.name(self), size: size, relativeTo: style)
    }
}

extension View {
    /// Applies a type token: font, tracking and line height.
    func pasType(_ token: PasTypeToken) -> some View {
        font(token.font)
            .tracking(token.tracking * token.size)
            .lineSpacing(max(0, token.lineHeight - token.size * 1.25))
    }
}

// MARK: Shapes

/// A rectangle with its own radius at each corner: the system's three major and one minor corner.
struct PasCornerShape: Shape {
    let corners: PasCorners

    func path(in rect: CGRect) -> Path {
        let limit = min(rect.width, rect.height) / 2
        let tl = min(corners.topLeading, limit), tr = min(corners.topTrailing, limit)
        let br = min(corners.bottomTrailing, limit), bl = min(corners.bottomLeading, limit)
        var p = Path()
        p.move(to: CGPoint(x: rect.minX + tl, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX - tr, y: rect.minY))
        p.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY + tr), radius: tr)
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - br))
        p.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.maxY), tangent2End: CGPoint(x: rect.maxX - br, y: rect.maxY), radius: br)
        p.addLine(to: CGPoint(x: rect.minX + bl, y: rect.maxY))
        p.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.maxY - bl), radius: bl)
        p.addLine(to: CGPoint(x: rect.minX, y: rect.minY + tl))
        p.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.minX + tl, y: rect.minY), radius: tl)
        p.closeSubpath()
        return p
    }
}

// MARK: Motion

extension Animation {
    /// The system's easing for small changes (focus, selection).
    static var pasFast: Animation { PasEasing.out(PasDuration.fast) }
}

// MARK: Images

/// Loads a PNG shipped in the package's resources.
enum PasImages {
    static func image(_ name: String) -> Image? {
        guard let url = Bundle.module.url(forResource: name, withExtension: "png") else { return nil }
        #if canImport(UIKit)
        guard let ui = UIImage(contentsOfFile: url.path) else { return nil }
        return Image(uiImage: ui)
        #elseif canImport(AppKit)
        guard let ns = NSImage(contentsOf: url) else { return nil }
        return Image(nsImage: ns)
        #else
        return nil
        #endif
    }
}
