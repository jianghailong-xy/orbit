import SwiftUI
import OrbitKit

/// A sandbox's operating system as its logo, by its kind (docs/mocks/sandbox-os-label); a server for one not known here.
struct SandboxOSIcon: View {
    let kind: String?
    let size: CGFloat

    var body: some View {
        Group {
            if let os = SandboxOS(kind: kind), let path = MachineOSMark.path(os.rawValue.lowercased()) {
                // An image, not a shape: Liquid Glass (the session panel's card) dims a shape and leaves an image alone.
                Image(size: CGSize(width: size, height: size)) { context in
                    let box = CGRect(x: 0, y: 0, width: size, height: size)
                    context.fill(VectorMark(pathData: path).path(in: box), with: .color(.black))
                }
                .renderingMode(.template)
            } else {
                Image(systemName: "server.rack").resizable().scaledToFit()
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A row's system as its logo, with its state (`dot`) on the corner, ringed in the colour of the card behind it.
struct SandboxOSMark<Dot: View>: View {
    let kind: String?
    let card: Color
    @ViewBuilder let dot: Dot

    static var size: CGFloat { 34 }

    var body: some View {
        SandboxOSIcon(kind: kind, size: 20)
            .frame(width: Self.size, height: Self.size)
            .background(Color.secondary.opacity(0.14), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .overlay(alignment: .bottomTrailing) {
                dot.padding(2).background(card, in: Circle()).offset(x: 3, y: 3)
            }
    }
}

/// "Linux · orbit-sandbox · ", its system's name first and strongest; without the last separator when nothing follows.
func sandboxMachineLead(kind: String?, detail: String?, strong: Color, alone: Bool = false,
                        l10n: OrbitL10n = OrbitL10n(.en)) -> Text {
    let os = SandboxOS(kind: kind)
    let name = os.map { Text($0.title(l10n)).fontWeight(.semibold).foregroundStyle(strong) } ?? Text(verbatim: "")
    let rest = [os == nil ? nil : "", detail, alone ? nil : ""].compactMap { $0 }.joined(separator: " · ")
    return name + Text(verbatim: rest)
}

/// The types of sandbox on offer, one tile each: a button that narrows the page to its type (docs/mocks/sandbox-type-filter),
/// or information alone (`select` nil) from a server that cannot tell the types apart.
struct SandboxTypeTiles: View {
    let types: [SandboxOS]
    let card: Color
    let border: Color
    /// What each is for, under its name; a phone's four tiles have no room for it.
    var showsUse = true
    var selected: SandboxOS? = nil
    var select: ((SandboxOS) -> Void)? = nil
    @Environment(\.l10n) private var l10n

    private static let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)

    var body: some View {
        HStack(spacing: 8) {
            ForEach(types, id: \.self) { os in
                if let select {
                    Button { select(os) } label: { tile(os).contentShape(Self.shape) }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(os == selected ? .isSelected : [])
                        .accessibilityIdentifier("sandboxes.type.\(os.rawValue)")
                } else {
                    tile(os).accessibilityElement(children: .combine)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func tile(_ os: SandboxOS) -> some View {
        let on = os == selected
        return VStack(spacing: 2) {
            SandboxOSIcon(kind: os.rawValue, size: 28)
                .foregroundStyle(Color.accentColor)
                .padding(.bottom, 5)
            Text(os.title(l10n)).font(.orbitSubtext.weight(.semibold)).foregroundStyle(Color.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            if showsUse {
                Text(os.use(l10n)).font(.orbitMeta).foregroundStyle(Color.secondary)
                    .multilineTextAlignment(.center)
            }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(on ? Color.accentColor.opacity(0.12) : .clear, in: Self.shape)
        .background(card, in: Self.shape)
        .overlay(Self.shape.strokeBorder(on ? Color.accentColor : border, lineWidth: on ? 2 : 1))
    }
}
