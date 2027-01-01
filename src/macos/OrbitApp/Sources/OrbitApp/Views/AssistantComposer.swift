import OrbitKit
import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#endif

/// The assistant's composer on macOS and iOS: the question, its images, and the line that says what the assistant does
/// (docs/mocks/assistant-native). On a Mac Return sends, and images are picked, pasted or dropped. On iOS Return is a new
/// line, as in the app's other composers, ⌘Return sends, and images come from Photos, Files or a drop.
struct AssistantComposer: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @Environment(AttachmentImageStore.self) private var attachments
    @Environment(\.dynamicTypeSize) private var typeSize
    let store: AssistantStore

    @FocusState private var focused: Bool
    @Namespace private var previewNS
    @State private var preview: ImagePreviewTarget?
    #if os(macOS)
    @State private var pasteMonitor: Any?
    @State private var pasteFocus = PasteFocus()

    /// What the key monitor reads: whether the field has the cursor.
    private final class PasteFocus { var focused = false }
    #else
    @State private var showsPhotos = false
    @State private var showsFiles = false
    #endif

    var body: some View {
        @Bindable var panel = store.panel
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
        VStack(alignment: .leading, spacing: 8) {
            if !store.images.isEmpty { chips }
            TextField(placeholder, text: $panel.text, prompt: prompt, axis: .vertical)
                .textFieldStyle(.plain)
                .font(.orbitProse)
                .foregroundStyle(AssistantInk.text1)
                .lineLimit(1...6)
                .focused($focused)
                .onSubmit(send)
                .accessibilityIdentifier("assistant-question")
                #if os(macOS)
                // AppKit draws an unfocused prompt in the field's own colour, so the hint is drawn here until the field has
                // the cursor, as in the session composer.
                .overlay(alignment: .topLeading) {
                    if !focused, panel.text.isEmpty {
                        Text(placeholder)
                            .font(.orbitProse)
                            .foregroundStyle(OrbitTokens.Palette.composerPlaceholder)
                            .lineLimit(1)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                #endif
            HStack(spacing: 6) {
                attachButton
                Text(l10n.t(store.images.isEmpty ? OrbitL10n.Common.helpAskReadOnly : OrbitL10n.Common.helpAskImagesLine))
                    .font(AssistantType.note)
                    .foregroundStyle(AssistantInk.text3)
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                sendButton
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 12)
        .padding(.top, 11)
        .padding(.bottom, 9)
        .overlay(shape.strokeBorder(AssistantInk.border))
        .contentShape(shape)
        .onTapGesture { focused = true }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 16)
        .onDrop(of: [.fileURL, .image], isTargeted: nil, perform: drop)
        .task(id: store.wantsFocus) {
            guard store.wantsFocus else { return }
            store.wantsFocus = false
            focused = true
        }
        #if os(macOS)
        .onAppear(perform: watchPaste)
        .onDisappear {
            if let pasteMonitor { NSEvent.removeMonitor(pasteMonitor) }
            pasteMonitor = nil
        }
        .onChange(of: focused) { _, focused in pasteFocus.focused = focused }
        #endif
    }

    private var placeholder: String {
        l10n.t(store.panel.askID == nil ? OrbitL10n.Common.helpAskPlaceholder : OrbitL10n.Common.helpAskFollowUpPlaceholder)
    }

    /// The hint inside the field; iOS draws it from the title, in the system's placeholder grey.
    private var prompt: Text? {
        #if os(macOS)
        Text(focused ? placeholder : "").foregroundStyle(OrbitTokens.Palette.composerPlaceholder)
        #else
        nil
        #endif
    }

    private func send() {
        Task { await store.send(from: model.assistantPage) }
    }

    private var sendButton: some View {
        Button(action: send) {
            Group {
                if store.panel.sending {
                    ProgressView().controlSize(.small).tint(.white)
                } else {
                    Image(systemName: "arrow.up").font(.orbitBarGlyph)
                }
            }
            .foregroundStyle(.white)
            .frame(width: 28, height: 28)
            .background(Circle().fill(store.canSend ? AssistantTint.press : AssistantTint.sendOff))
            .contentShape(Circle())
        }
        .buttonStyle(SendDisc())
        .disabled(!store.canSend)
        #if os(iOS)
        .keyboardShortcut(.return, modifiers: .command)
        #endif
        .help(l10n.t(OrbitL10n.Common.helpAskSendAria))
        .accessibilityLabel(l10n.t(OrbitL10n.Common.helpAskSendAria))
    }

    /// The disc says by its own grey that there is nothing to send; `.plain` would fade that too.
    private struct SendDisc: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label.opacity(configuration.isPressed ? 0.8 : 1)
        }
    }

    // MARK: images

    private var attachGlyph: some View {
        Image(systemName: "plus")
            .font(.orbitBarGlyph)
            .foregroundStyle(AssistantInk.text2)
            .frame(width: 24, height: 28)
            .contentShape(Rectangle())
    }

    @ViewBuilder private var attachButton: some View {
        let label = l10n.t(OrbitL10n.Sessions.composerAttachImage)
        #if os(macOS)
        Button(action: pickImages) { attachGlyph }
            .buttonStyle(.plain)
            .help(label)
            .accessibilityLabel(label)
        #else
        Menu {
            Button { showsPhotos = true } label: {
                Label(l10n.t(OrbitL10n.Settings.photoLibrary), systemImage: "photo.on.rectangle")
            }
            Button { showsFiles = true } label: {
                Label(l10n.t(OrbitL10n.Settings.chooseFile), systemImage: "folder")
            }
        } label: { attachGlyph }
            .menuStyle(.button)
            .buttonStyle(.plain)
            .keepsKeyboardOpen()
            .accessibilityLabel(label)
            .orbitPhotoPicker(isPresented: $showsPhotos, limit: HelpAskLogic.maxImages) { items in
                Task {
                    for item in items {
                        guard let data = try? await item.data(), let photo = orbitPhotoUpload(data) else { continue }
                        store.stage(photo.data, type: UTType(mimeType: photo.mimeType), filename: photo.filename)
                    }
                }
            }
            .fileImporter(isPresented: $showsFiles, allowedContentTypes: [.image], allowsMultipleSelection: true) { result in
                if case .success(let files) = result { Self.stage(files, in: store) }
            }
        #endif
    }

    private var chips: some View {
        let images = store.images
        return FlowLayout(spacing: 6) {
            ForEach(images) { image in chip(image, index: images.firstIndex { $0.id == image.id } ?? 0) }
        }
        .imagePreview($preview, images: images.compactMap { image in
            if let remote = image.remoteID { return .attachment(id: image.id, attachmentID: remote, title: image.filename) }
            return image.previewImageData.flatMap { PlatformImage(data: $0) }.map { .inline(id: image.id, image: $0, title: image.filename) }
        }, ns: previewNS, store: attachments)
    }

    /// A staged image: its thumbnail, dimmed while it goes up, a press away from full size, with a ✕ to take it out.
    private func chip(_ image: PendingAttachment, index: Int) -> some View {
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        return Group {
            if let thumb = image.previewImageData.flatMap({ PlatformImage(data: $0) }) {
                Image(platformImage: thumb).resizable().scaledToFill()
            } else {
                Image(systemName: "photo").foregroundStyle(.secondary)
            }
        }
        .frame(width: 48, height: 48)
        .clipShape(shape)
        .overlay {
            shape.strokeBorder(AssistantInk.border)
            if image.isUploading {
                shape.fill(.black.opacity(0.35))
                ProgressView().controlSize(.small).tint(.white)
            }
        }
        .imageTap({ preview = ImagePreviewTarget(index: index, id: image.id) }, sourceID: image.id, ns: previewNS)
        .accessibilityLabel(image.filename)
        .accessibilityAddTraits(.isButton)
        .overlay(alignment: .topTrailing) {
            AssistantRemoveImage(label: l10n.t(OrbitL10n.Sessions.composerRemoveImage)) { store.removeImage(image) }
        }
    }

    /// Files by their bytes and extension; an image from another app by the first image type it offers.
    private func drop(_ providers: [NSItemProvider]) -> Bool {
        let store = self.store
        var taken = false
        for provider in providers {
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                taken = true
                _ = provider.loadObject(ofClass: URL.self) { url, _ in
                    guard let url, let data = try? Data(contentsOf: url) else { return }
                    Task { @MainActor in
                        store.stage(data, type: UTType(filenameExtension: url.pathExtension), filename: url.lastPathComponent)
                    }
                }
            } else if let type = provider.registeredTypeIdentifiers.lazy.compactMap({ UTType($0) }).first(where: { $0.conforms(to: .image) }) {
                taken = true
                _ = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in
                    guard let data else { return }
                    Task { @MainActor in
                        store.stage(data, type: type, filename: "image." + (type.preferredFilenameExtension ?? "png"))
                    }
                }
            }
        }
        return taken
    }

    private static func stage(_ files: [URL], in store: AssistantStore) {
        for url in files {
            // A file from the Files app is lent only in here.
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { continue }
            store.stage(data, type: UTType(filenameExtension: url.pathExtension), filename: url.lastPathComponent)
        }
    }

    #if os(macOS)
    private func pickImages() {
        let picker = NSOpenPanel()
        picker.allowsMultipleSelection = true
        picker.canChooseDirectories = false
        picker.allowedContentTypes = [.image]
        guard picker.runModal() == .OK else { return }
        Self.stage(picker.urls, in: store)
    }

    /// ⌘V with files or an image on the clipboard stages them while the field has the cursor; anything else pastes as text.
    private func watchPaste() {
        guard pasteMonitor == nil else { return }
        let focus = pasteFocus
        let store = self.store
        pasteMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard focus.focused,
                  event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
                  event.charactersIgnoringModifiers?.lowercased() == "v"
            else { return event }
            let files = NSPasteboard.general.orbitPastedFiles()
            if !files.isEmpty {
                Task { @MainActor in Self.stage(files, in: store) }
                return nil
            }
            guard NSPasteboard.general.canReadObject(forClasses: [NSImage.self], options: nil),
                  let png = NSImage(pasteboard: NSPasteboard.general)?.orbitPNGData()
            else { return event }
            Task { @MainActor in store.stage(png, type: .png, filename: "pasted-image.png") }
            return nil
        }
    }
    #endif
}
