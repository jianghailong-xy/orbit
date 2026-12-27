import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

// The one way the app picks from Photos. SwiftUI's `PhotosPicker` reads a pick through the item
// provider's `loadDataRepresentation` / `loadFileRepresentation`, and PhotosUI's version of those
// races its own progress observer: a load that finishes while the observer is being added removes
// one that is not registered yet, and the exception, raised on PhotosUI's own queue, ends the app.
// `loadItem` never enters that code, but only `PHPickerViewController` hands over the provider.

/// One photo or video picked from Photos, not read yet.
struct PickedMedia {
    fileprivate let provider: NSItemProvider

    private var types: [UTType] { provider.registeredTypeIdentifiers.compactMap { UTType($0) } }

    var isVideo: Bool { types.contains { $0.conforms(to: .movie) } }

    /// A photo's bytes, as Photos hands them over (a HEIC may arrive converted to JPEG).
    func data() async throws -> Data {
        try await read([.image]) { try Data(contentsOf: $0) }
    }

    /// A copy in Drive's staging folder, under the name it has in Photos. The lent file's own name is
    /// a Photos query (`uuid=…&code=001….mov`), good only for its extension.
    func stagedForDrive() async throws -> URL {
        try await read([.movie, .image]) { file in
            let copy = try DriveModel.stagingSlot()
                .appendingPathComponent(provider.suggestedName ?? "photo")
                .appendingPathExtension(file.pathExtension)
            try FileManager.default.copyItem(at: file, to: copy)
            return copy
        }
    }

    /// `loadItem` answers with a file that may not be there yet: Photos writes it (from iCloud, when
    /// it has to) once a coordinated read asks for it. That read blocks, so it gets its own thread.
    /// `kinds` is in order of preference.
    private func read<T>(_ kinds: [UTType], _ body: @escaping (URL) throws -> T) async throws -> T {
        guard let type = kinds.lazy.compactMap({ kind in types.first { $0.conforms(to: kind) } }).first,
              let file = try await provider.loadItem(forTypeIdentifier: type.identifier) as? URL
        else { throw CocoaError(.fileReadUnknown) }
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let scoped = file.startAccessingSecurityScopedResource()
                defer { if scoped { file.stopAccessingSecurityScopedResource() } }
                var result: Result<T, Error> = .failure(CocoaError(.fileReadUnknown))
                var refused: NSError?
                NSFileCoordinator().coordinate(readingItemAt: file, error: &refused) { url in
                    result = Result { try body(url) }
                }
                if let refused { result = .failure(refused) }
                continuation.resume(with: result)
            }
        }
    }
}

extension View {
    /// The system Photos picker in a sheet. `limit` 0 is any number; a cancelled pick calls nothing.
    func orbitPhotoPicker(isPresented: Binding<Bool>, limit: Int = 1, videos: Bool = false,
                          onPick: @escaping ([PickedMedia]) -> Void) -> some View {
        modifier(PhotoPickerSheet(isPresented: isPresented, limit: limit, videos: videos, onPick: onPick))
    }
}

/// Hands the pick over once the sheet is gone: what a pick opens next (the avatar's crop screen)
/// would be dropped while this one is still leaving.
private struct PhotoPickerSheet: ViewModifier {
    @Binding var isPresented: Bool
    let limit: Int
    let videos: Bool
    let onPick: ([PickedMedia]) -> Void
    @State private var picked: [PickedMedia] = []

    func body(content: Content) -> some View {
        content.sheet(isPresented: $isPresented, onDismiss: {
            guard !picked.isEmpty else { return }
            let items = picked
            picked = []
            onPick(items)
        }) {
            PhotoPickerController(limit: limit, videos: videos) {
                picked = $0
                isPresented = false
            }
            #if os(macOS)
            .frame(minWidth: 720, minHeight: 480)
            #else
            .ignoresSafeArea()
            #endif
        }
    }
}

private struct PhotoPickerController {
    let limit: Int
    let videos: Bool
    let finish: ([PickedMedia]) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }

    @MainActor
    private func makePicker(_ coordinator: Coordinator) -> PHPickerViewController {
        var configuration = PHPickerConfiguration()
        configuration.selectionLimit = limit
        configuration.filter = videos ? .any(of: [.images, .videos]) : .images
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = coordinator
        return picker
    }

    final class Coordinator: PHPickerViewControllerDelegate {
        private let finish: ([PickedMedia]) -> Void

        init(finish: @escaping ([PickedMedia]) -> Void) { self.finish = finish }

        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            finish(results.map { PickedMedia(provider: $0.itemProvider) })
        }
    }
}

#if os(macOS)
extension PhotoPickerController: NSViewControllerRepresentable {
    func makeNSViewController(context: Context) -> PHPickerViewController { makePicker(context.coordinator) }
    func updateNSViewController(_ controller: PHPickerViewController, context: Context) {}
}
#else
extension PhotoPickerController: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> PHPickerViewController { makePicker(context.coordinator) }
    func updateUIViewController(_ controller: PHPickerViewController, context: Context) {}
}
#endif
