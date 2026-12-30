import { AndroidOutlined, AppleOutlined, CloudServerOutlined, LinuxOutlined, WindowsOutlined } from '@ant-design/icons';

/** A sandbox's operating system as its logo, by its kind (docs/mocks/sandbox-os-label); no kind is an older Linux one. */
export function SandboxOsIcon({ kind }: { kind?: string }) {
  if (kind === 'WINDOWS') return <WindowsOutlined aria-hidden data-os="windows" />;
  if (kind === 'ANDROID') return <AndroidOutlined aria-hidden data-os="android" />;
  if (kind === 'MACOS') return <AppleOutlined aria-hidden data-os="macos" />;
  if (kind === undefined || kind === 'LINUX') return <LinuxOutlined aria-hidden data-os="linux" />;
  return <CloudServerOutlined aria-hidden data-os="unknown" />;
}
