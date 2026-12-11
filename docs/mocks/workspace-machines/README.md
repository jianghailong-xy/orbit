# Gate G5 — Workspace machines

Open [index.html](index.html) for the owner review board. Expand “Compare with current web client” underneath a proposed frame to see the paired baseline. Select an image to open the full-resolution PNG. HTML frames are static, and controls illustrate states without sending requests.

The desktop frames are 1280 × 900 and the mobile frames are 393 × 852. The mobile layout is a shared design reference, not a capture of an installed native build. The before images are unmodified Chromium screenshots of the web client at `3946623eca`, with a synthetic account, runner, and repository. The pre-change product has no equivalent multi-machine picker, deleted-runner recovery panel, or SubAgent sync badge.

## Decisions for sign-off

- **Source before location** — GitHub and a machine folder are peers. A one-machine account skips the machine picker, including while Orbit Cloud provisions. The GitHub picker orders by recent push. A machine-settings entry preselects the local source and originating machine.
- **Workspace priority and infrastructure stay separate** — The Machines panel owns attachments, their routing mode, and their priority. The account-level Machines page still owns enrollment and machine health. The dashed row illustrates the drag state. Keep a keyboard move affordance and a touch reorder handle in implementation. A workspace badge counts attachments. Use a warning when no Auto machine is viable, but do not treat a wakeable sleeping cloud machine as offline.
- **Auto is a policy, not a pin** — Read engine, model, and account options from `recommendedMachineId` (with primary-machine fallback). Auto omits `assignedRunnerId` on submit. An explicit selection sends the chosen machine and updates available engine, model, and account choices. The override frame shows Lab Mac after its clone becomes ready.
- **Recovery stays in context** — Removing the last GitHub attachment is disabled. If runner deletion bypasses that safeguard, users can still read old sessions and attach a replacement without recreating the workspace.
- **Sync stays on the SubAgent card** — Show the target and synced SHA. Show the separate returned SHA only if write-capable changes have synced back.

Implementation and release verification are downstream of this design gate (T27–T31). This board does not establish shipping behavior or that a client submits the proposed API payloads.

## Reproduce

Use a local Playwright installation with Chromium. From the repository root, run `node docs/mocks/workspace-machines/capture-after.cjs --render`; omit `--render` to check the committed exports. Set `PLAYWRIGHT_MODULE` or `CHROME_PATH` if your environment uses a separately installed Playwright or Chromium. To recapture the baseline, serve the baseline web client on localhost port 52626, then run `node docs/mocks/workspace-machines/capture-before.cjs` from the repository root.
