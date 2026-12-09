# TEMPORARY evidence probe — never merged as an app

Task 358mM20qOo1As2QvJpX0w: a reply's link to a folder bundle (`[label](orbit-attachment:<bundleId>)`)
draws the bundle's pictures as a gallery in the macOS/iOS app, matching the web's `.md-folder` card.

This harness builds the tree's own shared SwiftUI sources (the same set `src/ios` compiles) into a
throwaway iPhone app whose one screen is the folder card, fed a payload shaped like the server's
`GET /attachments/:id/folder` answer — ten screenshots (one expired) and a console log — with
made-up phone-screenshot bytes seeded into the attachment store. `FolderCardShotTests` photographs
it in light and dark.

| shot | what it shows |
|---|---|
| `iphone-attachment-folder-light` | the card: folder head with the link's words and "11 files", the 4:3 top-cropped grid with paths, eight pictures before "Show all 9 pictures", the expired picture and the log as rows |
| `iphone-attachment-folder-dark` | the same in dark mode |

The Mac frames beside these come from OrbitApp's own `AttachmentFolderCardShotsTests`
(`swift test --filter AttachmentFolderCardShotsTests` in `src/macos/OrbitApp`), which writes
`docs/evidence/attachment-folder-card-mac/`.

Run on a Mac with Xcode and XcodeGen: `bash run.sh`. Pictures and the xcodebuild log land in `shots/`.
