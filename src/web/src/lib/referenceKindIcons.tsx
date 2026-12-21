import type { ReactNode } from 'react';
import {
  CheckSquareOutlined,
  DesktopOutlined,
  FileOutlined,
  FolderOutlined,
  MessageOutlined,
  ProjectOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import type { ReferenceKind } from './composerRefs';

/** Each reference kind's mark, the message link card's own (`OrbitLinkCard`'s `KIND_ICONS`) where it
 *  has one: drawn before a chip in the composer and before a reference in a message. */
export const REFERENCE_KIND_ICONS: Record<ReferenceKind, ReactNode> = {
  session: <MessageOutlined />,
  task: <CheckSquareOutlined />,
  project: <ProjectOutlined />,
  list: <UnorderedListOutlined />,
  drive: <FileOutlined />,
  workspace: <FolderOutlined />,
  machine: <DesktopOutlined />,
};
