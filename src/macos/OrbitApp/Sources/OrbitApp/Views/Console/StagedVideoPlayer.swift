import AVKit
import SwiftUI
import OrbitKit

/// A video staged in the composer, opened from its thumbnail.
struct StagedVideo: Identifiable, Equatable {
    let id: String
    let url: URL
    let title: String
}

extension View {
    /// Plays `video` before it's sent, from its local copy so an upload still in flight doesn't hold it up:
    /// full screen on iOS, as a tapped image opens; a sheet on macOS.
    @ViewBuilder
    func stagedVideoPlayer(_ video: Binding<StagedVideo?>) -> some View {
        #if os(iOS)
        self.fullScreenCover(item: video) { v in
            StagedVideoPlayerView(video: v) { video.wrappedValue = nil }
                .onDisappear { FullScreenCoverHold.shared.end() }
        }
        // Before the cover is presented: the split re-picks its columns as the presentation starts.
        .onChange(of: video.wrappedValue?.id) { _, now in
            if now != nil { FullScreenCoverHold.shared.begin() }
        }
        #else
        self.sheet(item: video) { v in
            StagedVideoPlayerView(video: v) { video.wrappedValue = nil }
                .frame(minWidth: 640, idealWidth: 860, minHeight: 400, idealHeight: 540)
        }
        #endif
    }
}

/// AVKit's player on black with the file's name and a close button; it starts playing as it opens.
private struct StagedVideoPlayerView: View {
    let video: StagedVideo
    let onClose: () -> Void
    @Environment(\.l10n) private var l10n
    @State private var player: AVPlayer?

    var body: some View {
        ZStack(alignment: .top) {
            Color.black.ignoresSafeArea()
            if let player {
                VideoPlayer(player: player)
                    .ignoresSafeArea(edges: .bottom)
                    .padding(.top, 52)
            }
            HStack {
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.orbitControl.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(width: 36, height: 36)
                        .background(.white.opacity(0.16), in: Circle())
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.cancelAction)
                .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
                Spacer()
            }
            .overlay {
                Text(video.title)
                    .font(.orbitLabel)
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .padding(.horizontal, 56)
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
        }
        .onAppear {
            let p = AVPlayer(url: video.url)
            player = p
            p.play()
        }
        .onDisappear { player?.pause() }
    }
}
