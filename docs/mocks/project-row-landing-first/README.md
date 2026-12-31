# A project row says the landing in flight before an old exception

Design board, awaiting the owner's approval. `board.png` is rendered from `board.html` (drawn, not captured), in Chinese because
the owner reads the clients in it; the shipped words are the existing catalogue keys.

Proposed: while a landing is in flight the second line states it, ahead of `attention.coordinatorItems`. Exceptions: a landing
blocked by a merge conflict keeps the conflict's words, and with no exception held the order is unchanged. Second step, on the
server: a candidate's failure stops counting once a newer candidate covers the same tasks.

Fonts (`/_fonts/inter`, `/_fonts/sc`) are `@fontsource-variable/inter` and `@fontsource-variable/noto-sans-sc`, served from outside
the repository.
