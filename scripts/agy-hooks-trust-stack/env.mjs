// The stack's directory and ports, as stack.sh sets them, for the kimi-accounts-stack helpers this kit reuses.
process.env.KIMI_STACK_DIR ||= process.env.AGY_TRUST_STACK_DIR || '/var/tmp/agy-hooks-trust-stack';
process.env.KIMI_STACK_API_PORT ||= process.env.AGY_TRUST_API_PORT || '3767';
process.env.KIMI_STACK_WEB_PORT ||= process.env.AGY_TRUST_WEB_PORT || '4767';
export const GEMINI = `http://127.0.0.1:${process.env.AGY_TRUST_GEMINI_PORT || 18767}`;
// Two runners from the same binary: one as an ordinary user, which is how most run, and one as root, which Orbit
// never hands Bypass.
export const RUNNERS = [
  { name: 'agy-box', workspace: 'eric', asUser: true },
  { name: 'agy-root', workspace: 'eric-on-root', asUser: false },
];
