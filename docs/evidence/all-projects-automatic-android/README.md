# T7 Android: every project is Automatic, against the approved board

`file_upload` on orbit-ws01 refused every file on 2026-12-05/06, a one-word text file included ("holds the value of a secret
the owner delivered to this runner"), so the screenshots are kept here.

| File | What | Source |
| --- | --- | --- |
| `compare-1-how-it-runs.png` | Board ① Android row over the head's How it runs, light and dark | `MainBranchDeviceTest` step `09-how-it-runs-coordinator` |
| `compare-3-start-card.png` | Board ③ Android row over the head's start card, light and dark | `MainBranchDeviceTest` step `01-start-card-main-branch` |
| `compare-4-no-merge-check.png` | Board ④ Android row over the head's amber merge-check warning, light and dark | `MainBranchDeviceTest` step `16-no-merge-check-warning` |
| `android-*-light.png`, `android-*-dark.png` | The same captures at device size (1280×2856, Pixel 10 Pro display) | as above |
| `android-3b-start-footnote-{light,dark}.png` | Board ③ footnote: "These settings are the coordinator's suggestion…" | `StartReviewDeviceTest` step `05b-phone-settings-note` |

The `MainBranchDeviceTest` captures are from one green run, light and dark, of the head APKs (built from f15f4998a3 with the
④ step that 66a351bad0 commits) on emulator-5554. The footnote is from an APK built from cfb4a2cee6; `src/android/app/src/main`
and `src/android/core/src/main` are unchanged since. Board ② is Web and Apple only (Android has no summary bar). ⑤ and §4.1 are
copy, pinned word for word by `PromotionCardsTest`, `ProjectMergeCopyTest`, `SessionProjectsTest` and `StartProjectCardCopyTest`.
