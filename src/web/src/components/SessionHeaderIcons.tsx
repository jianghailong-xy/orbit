// The wide session header's two glyphs (docs/mocks/session-header-share-more): a horizontal ⋯ and the
// share symbol: an open tray with an up arrow (docs/mocks/session-header-share-tray). Drive's chat panel draws its
// New chat + in the same hand (owner 12-02), and so do the assistant's and the Help center's panel headers
// (docs/mocks/assistant-header-icons A), and the Wiki's, Drive's and Scheduled's chat header (docs/mocks/macos-chat-header-icons).
export function HeaderMoreIcon() {
  return (
    <svg width="1em" height="1em" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="3" cy="8" r="1.45" />
      <circle cx="8" cy="8" r="1.45" />
      <circle cx="13" cy="8" r="1.45" />
    </svg>
  );
}

export function HeaderNewIcon() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M8 2.2v11.6M2.2 8h11.6" />
    </svg>
  );
}

export function HeaderShareIcon() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2 8.5v2.7a2.6 2.6 0 0 0 2.6 2.6h6.8a2.6 2.6 0 0 0 2.6-2.6V8.5" />
      <path d="M8 1.8v8" />
      <path d="M4.45 5.35 8 1.8l3.55 3.55" />
    </svg>
  );
}

export function HeaderHistoryIcon() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2 8a6 6 0 1 0 6-6 6.5 6.5 0 0 0-4.5 1.83L2 5.33" />
      <path d="M2 2v3.33h3.33" />
      <path d="M8 4.7V8l2.4 1.35" />
    </svg>
  );
}

/** A conversation, before its title in the assistant's list of past ones (docs/mocks/assistant-history 02). */
export function ConversationIcon() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4.4 2.4h7.2A2.4 2.4 0 0 1 14 4.8v4.4a2.4 2.4 0 0 1-2.4 2.4h-4L4.6 14v-2.4h-.2A2.4 2.4 0 0 1 2 9.2V4.8a2.4 2.4 0 0 1 2.4-2.4Z" />
    </svg>
  );
}

export function HeaderCloseIcon() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="m3.2 3.2 9.6 9.6M12.8 3.2l-9.6 9.6" />
    </svg>
  );
}

export function HeaderArrowIcon() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.4 8h11.2M9.2 3.6 13.6 8l-4.4 4.4" />
    </svg>
  );
}

export function HeaderBackIcon() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M10.2 2.8 5 8l5.2 5.2" />
    </svg>
  );
}

export function HeaderOpenIcon() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M9.4 2.2h4.4v4.4" />
      <path d="M13.8 2.2 7.4 8.6" />
      <path d="M6.6 3H4.8a2.6 2.6 0 0 0-2.6 2.6v5.6a2.6 2.6 0 0 0 2.6 2.6h5.6a2.6 2.6 0 0 0 2.6-2.6V9.4" />
    </svg>
  );
}
