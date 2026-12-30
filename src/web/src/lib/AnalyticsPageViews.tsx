import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { inAccount } from './accounts';
import { trackPageView } from './analytics';

/** Reports each route the app lands on to Google Analytics, as its pattern (lib/analytics.ts). */
export function AnalyticsPageViews(): null {
  const { pathname } = useLocation();
  useEffect(() => trackPageView(inAccount(pathname)), [pathname]);
  return null;
}
