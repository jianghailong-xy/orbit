import type { ReactNode } from 'react';
import { CloudServerOutlined, PieChartOutlined } from '@ant-design/icons';
import type { RESOURCE_PAGES } from '../../pages/settings/settingsIndex';
import { CloudAppIcon } from '../CloudAppIcon';

/** Resources' rows' icons, in Settings and in the account menu: account-level storage, Orbit Cloud sandboxes and hosted services. */
export const RESOURCE_ICONS: Record<(typeof RESOURCE_PAGES)[number]['path'], ReactNode> = {
  '/settings/storage': <PieChartOutlined />,
  '/settings/sandboxes': <CloudServerOutlined />,
  '/settings/apps': <CloudAppIcon />,
};
