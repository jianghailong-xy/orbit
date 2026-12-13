# 20 · Avatar

A person, agent or account. Photo if there is one, otherwise initials on a colour picked from the name, otherwise an icon.

Group: Wave 3 · containers and feedback. Mockup: `20-avatar.png` (desktop = web and macOS, touch = iOS and Android; light and dark).

> Draft, waiting on the owner's rulings in docs/ui-spec/README.md §6: brand #3370FF on every client, iOS sets the touch look, one set of names.

## Measurements

|  | Desktop | Touch |
|---|---|---|
| Sizes | 20 / 24 / 32 / 40 / 64 | 24 / 32 / 40 / 64 |
| Initials | 1–2 letters, 600, 42% of size | same |
| Palette | 8 fixed colours, picked by a hash of the id | same hash, same colour |
| Status dot | 28% of size, 2-px ring | same |
| Group overlap | −8, 2-px ring | same |

## Rules

- **The same person has the same colour on every client.** The hash is defined in the shared spec, with a cross-client test.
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
