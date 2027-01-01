import Foundation
import Observation
import OrbitKit
import SwiftUI
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

/// A fetched file with the name and type to open it under.
struct ResolvedAttachmentFile {
    let data: Data
    let name: String
    let mime: String?
    let kind: FilePreviewKind?
}

/// Shared, per-instance cache of decoded attachment images, keyed by attachment id. The transcript
/// fetches a user turn's images via the bearer-guarded GET /attachments/:id (an `<img src>` can't
/// carry the JWT), so the bytes are pulled once and the decoded `PlatformImage` is reused across re-renders
/// and session switches. Lives on `ConsoleRegistry` (one per instance) and is injected into the
/// transcript via SwiftUI environment.
///
/// The just-sent image is `seed`ed from the bytes already in hand at upload time, so the optimistic
/// bubble shows it instantly (no fetch round-trip) — mirroring the web composer's local preview.
///
/// The cache is *bounded* and evicts on its own: this used to be a plain dictionary that only ever
/// grew, so every image scrolled past stayed decoded until logout. A phone screenshot decodes to tens
/// of megabytes, which on iOS is a straight line from browsing a few image-heavy sessions to a jetsam
/// kill. What a view on screen is drawing is pinned and stays (see `keep`); anything else may be
/// evicted, and is fetched again when a view next asks for it — see `loadsAttachmentImage`.
@MainActor
@Observable
final class AttachmentImageStore {
    /// One resolved answer about an attachment: the decoded image, `nil` for "the server served these
    /// bytes and they aren't a renderable image" (render a file chip), or that its bytes have gone (draw
    /// the placeholder). All three share the cache so a session full of PDFs can't grow an unbounded set
    /// of ids either.
    private final class Entry {
        let image: PlatformImage?
        let expired: ExpiredAttachment?
        init(_ image: PlatformImage?, expired: ExpiredAttachment? = nil) {
            self.image = image
            self.expired = expired
        }
    }

    private let api: APIClient
    private let cache: PinnedCache<Entry>
    /// What the artifact route returned, by path — see `ArtifactByteCache` for why it is kept. The
    /// budget is the file bytes rather than decoded pixels, so a small fraction of the image budget
    /// is plenty: what reappears on screen is a handful of files, not a transcript's worth.
    private let artifactBytes = ArtifactByteCache(byteLimit: 24 << 20)

    /// Ids with a fetch in flight — dedups concurrent callers. Bounded by what's actually in flight:
    /// every insert below is paired with a `defer`red removal.
    private var loading: Set<String> = []

    /// Bumped whenever an entry lands. `cache` is a reference type `@Observable` can't see through,
    /// so this counter is what view bodies actually observe — reading it in the accessors below is
    /// what re-renders the transcript when a fetch finishes. One counter for the whole store matches
    /// the old `[String: PlatformImage]`, where any write likewise invalidated every reader.
    private var revision: UInt64 = 0

    // Byte ceiling for the decoded bitmaps, counted as real pixel bytes (see `bitmapBytes`) rather
    // than entries: 20 grid thumbnails and 20 4K screenshots differ by two orders of magnitude. iOS
    // gets the smaller budget — that's the platform with a jetsam limit to stay under; a Mac has room
    // to keep a long transcript's images hot.
    #if os(iOS)
    private static let byteLimit = 64 << 20
    #else
    private static let byteLimit = 256 << 20
    #endif
    /// Second bound, for the "not an image" markers: their cost is nominal, so without a count limit
    /// a long enough run of non-image attachments would still accumulate under the byte ceiling.
    private static let entryLimit = 512
    private static let markerCost = 1

    /// Set on the store a guest view makes for a session shared with this account: its files are read
    /// through the guest door, since the owner's `attachments/:id` answers a guest 404.
    private let guestSessionID: String?
    /// Set on the assistant's store: its images are the person's own, whichever account the app is in.
    private let personal: Bool

    init(baseURL: URL, tokenStore: TokenStore, guestSessionID: String? = nil, personal: Bool = false) {
        self.api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
        self.cache = PinnedCache(totalCostLimit: Self.byteLimit, countLimit: Self.entryLimit)
        self.guestSessionID = guestSessionID
        self.personal = personal
    }

    /// `id`'s bytes, through the guest door when this store is a guest view's and the person's own when the assistant's.
    private func download(_ id: String) async throws -> Data {
        if let guestSessionID { return try await api.guestAttachment(guestSessionID, id: id) }
        if personal { return try await api.helpAskImage(id) }
        return try await api.downloadAttachment(id)
    }

    /// `id`'s bytes along with `Content-Type` and `Content-Disposition` filename headers.
    private func downloadWithMetadata(_ id: String) async throws -> FetchedAttachment {
        if let guestSessionID { return try await api.guestAttachmentWithMetadata(guestSessionID, id: id) }
        return try await api.downloadAttachmentWithMetadata(id)
    }

    /// Decoded image for `id`, if still cached. Non-mutating — safe in a view `body`. May answer nil
    /// for an id it answered non-nil for earlier, once no view on screen holds it: the cache evicts.
    func image(for id: String) -> PlatformImage? {
        _ = revision
        return cache.object(forKey: id)?.image
    }

    /// True once a fetch decided `id` isn't a renderable image (show a file chip).
    func isNotImage(_ id: String) -> Bool {
        _ = revision
        guard let entry = cache.object(forKey: id) else { return false }
        return entry.image == nil && entry.expired == nil
    }

    /// What a read of `id` was told, once it was told its bytes have gone.
    func expiry(_ id: String) -> ExpiredAttachment? {
        _ = revision
        return cache.object(forKey: id)?.expired
    }

    /// Whether `id` has an answer — of either kind — still in the cache.
    func isResolved(_ id: String) -> Bool {
        _ = revision
        return cache.object(forKey: id) != nil
    }

    /// Pre-fill the cache from bytes already in hand (the just-uploaded attachment), so the sent
    /// bubble renders its image with no fetch. No-op if already cached or the bytes don't decode.
    func seed(_ id: String, data: Data) {
        guard !isResolved(id), let img = PlatformImage(data: data) else { return }
        remember(id, img)
    }

    /// Raw bytes for `id`, uncached — what the "download" affordance on an `orbit-attachment:` link
    /// shares. It hands off the file itself (any type, image or not), so the decoded-image cache
    /// above is the wrong shape for it and a one-off fetch is cheaper than holding another copy.
    func data(for id: String) async -> Data? {
        do {
            return try await download(id)
        } catch {
            if let expired = ExpiredAttachment(error) { remember(id, nil, expired: expired) }
            return nil
        }
    }

    /// Bytes plus server `Content-Type` and `Content-Disposition` filename for an `orbit-attachment:`
    /// link whose label carried no extension (such as `"Attached file"` in coordinator questions).
    /// Caches the fetched bytes so the preview panel opening immediately after reads them without a
    /// duplicate round trip.
    func attachment(for id: String) async -> FetchedAttachment? {
        do {
            let fetched = try await downloadWithMetadata(id)
            artifactBytes.store(fetched.data, for: "attachment:\(id)")
            return fetched
        } catch {
            if let expired = ExpiredAttachment(error) { remember(id, nil, expired: expired) }
            return nil
        }
    }

    /// `id`'s file, ready to open under `name`. With `probe`, for a name that says nothing about its kind,
    /// the server's headers say what it is called and what it is. Nil when the bytes can't be had.
    func resolveAttachmentFile(_ id: String, name: String, mime: String?, probe: Bool) async -> ResolvedAttachmentFile? {
        if probe {
            guard let fetched = await attachment(for: id) else { return nil }
            let resolved = FilePreviewLogic.resolveAttachmentName(label: name, headerFileName: fetched.fileName)
            return ResolvedAttachmentFile(data: fetched.data, name: resolved, mime: fetched.mime,
                                          kind: FilePreviewLogic.previewKind(name: resolved, mime: fetched.mime))
        }
        guard let data = await self.data(for: id) else { return nil }
        return ResolvedAttachmentFile(data: data, name: name, mime: mime,
                                      kind: FilePreviewLogic.previewKind(name: name, mime: mime))
    }

    /// Bytes recently fetched by `attachment(for:)`, if still resident in the bounded byte cache.
    func cachedAttachmentData(for id: String) -> Data? {
        artifactBytes.data(for: "attachment:\(id)")
    }

    /// Reads of the folder route in flight or answered, by attachment id. A bundle's files never
    /// change once it is made, so an answered read is kept for the page's life; a failed one is
    /// forgotten, so the next link to it asks again (web's `readFolderOnce`).
    private var folderReads: [String: Task<AttachmentFolder?, Error>] = [:]

    /// The folder bundle a link to `id` opens, or nil when it is one file (or the read failed —
    /// the link keeps its chip either way). Never asked on a guest view: the route is the owner's
    /// alone, and a guest's links stay chips, as on the public and guest web pages.
    func folder(for id: String) async -> AttachmentFolder? {
        guard guestSessionID == nil else { return nil }
        if let read = folderReads[id] { return try? await read.value }
        let read = Task { try await api.attachmentFolder(id) }
        folderReads[id] = read
        do {
            return try await read.value
        } catch {
            folderReads.removeValue(forKey: id)
            return nil
        }
    }

    /// A pin brought back a file a read was told had gone. Asked again, for whatever is drawing its
    /// placeholder; a file nothing has asked about has nothing to redraw.
    func cameBack(_ id: String) async {
        guard expiry(id) != nil else { return }
        cache.removeObject(forKey: id)
        revision &+= 1
        await load(id)
    }

    /// Bytes of a file a transcript named by *path* rather than by attachment id — what a row asks
    /// for when the path names an image (drawn in place) or a reader taps a chip for a file. Served
    /// from `artifactBytes` when it is there: a List re-creates rows as they scroll, and the same
    /// mock came back as a fresh round trip every time it reappeared. Nil on any failure.
    func artifactData(sessionID: String, path: String) async -> Data? {
        if let cached = artifactBytes.data(for: path) { return cached }
        guard let data = try? await api.sessionArtifact(sessionID: sessionID, path: path) else {
            return nil
        }
        artifactBytes.store(data, for: path)
        return data
    }

    /// Fetch + decode `id` if not already known. Idempotent and dedups concurrent callers.
    ///
    /// Only an answer about the file itself is remembered. This used to latch on any thrown error,
    /// which meant a `.task` cancelled when its row scrolled out of the List — or one dropped
    /// connection — permanently redressed a sent screenshot as a `photo.png` chip, with nothing to
    /// undo it short of relaunching the app. A transport failure says nothing about the bytes, so it
    /// leaves the id unresolved and the next appearance tries again.
    func load(_ id: String) async {
        guard !isResolved(id), !loading.contains(id) else { return }
        loading.insert(id)
        defer { loading.remove(id) }
        let data: Data
        do {
            data = try await download(id)
        } catch let error where ExpiredAttachment(error) != nil {
            remember(id, nil, expired: ExpiredAttachment(error))     // its bytes have gone, and it can say so
            return
        } catch let APIError.http(status, _) where (400..<500).contains(status) {
            remember(id, nil)     // the server won't serve it — gone or not ours; asking again won't help
            return
        } catch {
            return                // offline, dropped, or cancelled — retry when the row comes back
        }
        remember(id, PlatformImage(data: data))   // undecodable bytes resolve as "not an image"
    }

    /// Holds `id`'s answer for as long as the calling task runs, fetching it first if there isn't one:
    /// what a view runs for the length of its appearance (`loadsAttachmentImage`), so the image it
    /// draws can't be evicted by whatever loads beside it.
    func keep(_ id: String) async {
        cache.pin(id)
        defer { cache.unpin(id) }
        await load(id)
        // Parked until the view goes away and SwiftUI cancels the task.
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 3_600_000_000_000)
        }
    }

    /// The one way in, so every path (seed and load alike) is charged the same cost and every landing
    /// entry re-renders the views waiting on it.
    private func remember(_ id: String, _ image: PlatformImage?, expired: ExpiredAttachment? = nil) {
        cache.setObject(Entry(image, expired: expired), forKey: id, cost: image.map(Self.bitmapBytes) ?? Self.markerCost)
        revision &+= 1
    }

    /// What a decoded bitmap actually costs in memory: 4 bytes per pixel, at the image's *pixel*
    /// dimensions rather than its points (a Retina screenshot is 2-3x larger than `size` suggests).
    private static func bitmapBytes(_ image: PlatformImage) -> Int {
        #if os(iOS)
        let px = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        #else
        // A bitmap rep carries the true pixel dimensions, but reports 0 when it's device-matched —
        // `max` falls back to the point size in that case.
        let rep = image.representations.first
        let px = CGSize(width: max(CGFloat(rep?.pixelsWide ?? 0), image.size.width),
                        height: max(CGFloat(rep?.pixelsHigh ?? 0), image.size.height))
        #endif
        return max(markerCost, Int(px.width * px.height) * 4)
    }
}

extension View {
    /// Keep `id`'s attachment image loaded — and held — for as long as this view is on screen.
    ///
    /// Held, not just loaded. This task used to be keyed on whether the store still had an answer, so
    /// that a view whose image the bounded cache evicted would fetch it again. But an image on screen
    /// was as evictable as any other, and two of them together over the limit then evicted each other
    /// in turn: an image-viewer page and its neighbour flickered between picture and spinner,
    /// re-downloading both, for as long as the viewer stayed open. Pinned for the view's lifetime,
    /// the image isn't evicted, so the task only has to start when the view appears or its id changes.
    func loadsAttachmentImage(_ id: String, from store: AttachmentImageStore?) -> some View {
        task(id: store.map { "\(ObjectIdentifier($0)):\(id)" }) {
            await store?.keep(id)
        }
    }
}
