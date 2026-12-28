import AVKit
import SwiftUI
import OrbitKit

/// A video sent with a message, in AVKit's own player inside the bubble (web `AttachmentVideo`, Android
/// `SentVideo`). The attachment route is bearer-guarded, so the player can't stream it: the bytes are read like
/// an image's, written to a temporary file, and played from there. One whose bytes don't come, or that this
/// device can't play, is the file card it always was.
struct ChatAttachmentVideo: View {
    let attachment: TurnAttachment
    @Environment(AttachmentImageStore.self) private var store
    @Environment(\.l10n) private var l10n
    @State private var player: AVPlayer?
    @State private var aspect: CGFloat = 16.0 / 9.0
    @State private var failed = false

    #if os(iOS)
    private static let side: CGFloat = 260
    #else
    private static let side: CGFloat = 360
    #endif

    var body: some View {
        Group {
            if failed {
                ChatAttachmentFile(attachment: attachment)
            } else if let player {
                VideoPlayer(player: player)
                    .aspectRatio(aspect, contentMode: .fit)
                    .frame(maxWidth: Self.side, maxHeight: Self.side)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .accessibilityLabel(attachment.name ?? l10n.t(OrbitL10n.Sessions.transcriptVideoSentByUser))
            } else {
                RoundedRectangle(cornerRadius: 12).fill(.quaternary)
                    .frame(width: Self.side, height: Self.side * 9 / 16)
            }
        }
        .task(id: attachment.id) { await load() }
        .onDisappear { player?.pause() }
    }

    private func load() async {
        guard player == nil, !failed else { return }
        let url = Self.fileURL(for: attachment)
        if !FileManager.default.fileExists(atPath: url.path) {
            guard let data = await store.data(for: attachment.id) else { failed = true; return }
            do { try data.write(to: url, options: .atomic) } catch { failed = true; return }
        }
        let asset = AVURLAsset(url: url)
        guard (try? await asset.load(.isPlayable)) == true,
              let track = try? await asset.loadTracks(withMediaType: .video).first,
              let (size, transform) = try? await track.load(.naturalSize, .preferredTransform) else {
            failed = true
            return
        }
        let shown = size.applying(transform)
        if shown.width != 0, shown.height != 0 { aspect = abs(shown.width) / abs(shown.height) }
        player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
    }

    /// One file per attachment in the temporary directory, so a bubble scrolled back to reads no bytes again.
    /// AVFoundation tells a container by its extension, so the file carries the one its type names.
    static func fileURL(for attachment: TurnAttachment) -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("orbit-video-\(attachment.id)")
            .appendingPathExtension(fileExtension(mime: attachment.mime, name: attachment.name))
    }

    nonisolated static func fileExtension(mime: String?, name: String?) -> String {
        switch mime?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() {
        case "video/quicktime": return "mov"
        case "video/x-m4v": return "m4v"
        case "video/3gpp": return "3gp"
        case "video/webm": return "webm"
        case "video/mp4": return "mp4"
        default:
            let ext = ((name ?? "") as NSString).pathExtension.lowercased()
            return ext.isEmpty ? "mp4" : ext
        }
    }
}
