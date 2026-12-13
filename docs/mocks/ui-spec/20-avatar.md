# 20 · Avatar

A person, agent or account. Photo if there is one, otherwise initials on a colour picked from the stable id, otherwise an icon.

Group: Wave 3 · containers and feedback. Mockup: `20-avatar.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no `dashed`. Still open in docs/ui-spec/README.md §6: scope.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Sizes | 20 / 24 / 32 / 40 / 64 | 24 / 32 / 40 / 64 |
| Initials | 1–2 letters, 600, 42% of size | same |
| Palette | 8 fixed colours; index = FNV-1a 32-bit of the UTF-8 id, mod 8 | same hash, same colour |
| Test vectors | "agent_claude" → 1 · "Orbit" → 7 · "" → 5 | same |
| Status dot | 28% of size, 2-px ring | same |
| Group overlap | −8, 2-px ring | same |

## Rules

- **The same person has the same colour on every client.** The colour comes from the stable id (never the display name, which can change): FNV-1a 32-bit over its UTF-8 bytes, mod 8. Each client tests the three vectors above.
- **Agents and engines** use their logo, not initials.
- **Group** shows at most three, then "+N".

## One implementation per client

|  |  |
|---|---|
| Web | `Avatar` (exists; adds palette hash) |
| macOS + iOS | `OrbitAvatar` |
| Android | `OrbitAvatar` |
| Replaces | Apple 3 private avatar views · Android ad hoc circles |
| Stays native | — |
