import { Fragment, type ReactNode, type Ref, type UIEventHandler } from 'react';
import { Link } from 'react-router-dom';
import { getToken } from '../api';
import { useLocale } from '../lib/locale';
import { SignedOutLanguageSwitcher } from './SignedOutLanguageSwitcher';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/** One step of a public page's breadcrumb. `to` makes it a link: only to a page the same link shares. */
export interface PublicCrumb {
  label: string;
  to?: string;
}

/**
 * The frame every public (signed-out, read-only) page shares: the brand, the breadcrumb — which is
 * the link's scope, root first, the page being read last — then on the right the page's `status`,
 * the Live mark, Read-only and the page's `actions`; the page's content in one scroller; and the
 * footer. Nothing in it links into the app.
 */
export function PublicShell({
  crumbs,
  status,
  actions,
  scrollRef,
  onScroll,
  wide = false,
  subtitle,
  badge,
  live = true,
  dock,
  footer,
  children,
}: {
  crumbs: PublicCrumb[];
  status?: ReactNode;
  actions?: ReactNode;
  scrollRef?: Ref<HTMLElement>;
  onScroll?: UIEventHandler<HTMLElement>;
  /** The app project page's reading width (1040) rather than a conversation's. */
  wide?: boolean;
  /** Said after the breadcrumb, in grey: the guest page's `Shared by <owner>`. */
  subtitle?: ReactNode;
  /** The badge at the right: Read-only on a public page, Guest on the guest page. */
  badge?: ReactNode;
  /** Whether to show the Live mark, which a public link's dialog promises. */
  live?: boolean;
  /** Held under the scroller, outside it: the guest page's composer. */
  dock?: ReactNode;
  /** The footer line; null for none. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useLocale();
  const resolvedBadge = badge === undefined ? t('common.publicReadOnly') : badge;
  const resolvedFooter = footer === undefined ? t('common.publicFooter') : footer;
  const signedOut = !getToken();
  return (
    <div className="share-page">
      <header className="share-header">
        <div className="share-brand">Orbit</div>
        <nav className="share-crumbs" aria-label={t('common.helpBreadcrumb')}>
          {crumbs.map((crumb, i) => {
            const here = i === crumbs.length - 1;
            return (
              <Fragment key={i}>
                {i > 0 && <span className="share-crumb-sep" aria-hidden>›</span>}
                {crumb.to && !here ? (
                  <Tooltip content={crumb.label} truncatedOnly side="bottom">
                    <Link className="share-crumb" to={crumb.to}>
                      {crumb.label}
                    </Link>
                  </Tooltip>
                ) : (
                  <Tooltip content={crumb.label} truncatedOnly side="bottom">
                    <span
                      className={`share-crumb${here ? ' is-here' : ''}`}
                      aria-current={here ? 'page' : undefined}
                    >
                      {crumb.label}
                    </span>
                  </Tooltip>
                )}
              </Fragment>
            );
          })}
          {subtitle && <span className="share-subtitle">{subtitle}</span>}
        </nav>
        <div className="share-right">
          {status}
          {live && (
            <Tooltip content={t('common.publicLiveNote')} side="bottom" align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
              <span className="share-live">
                <i aria-hidden />
                {t('common.publicLiveBadge')}
              </span>
            </Tooltip>
          )}
          <span className="share-badge">{resolvedBadge}</span>
          {signedOut && <SignedOutLanguageSwitcher />}
          {actions}
        </div>
      </header>
      <main className="share-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className={`share-inner${wide ? ' is-wide' : ''}`}>{children}</div>
      </main>
      {dock}
      {resolvedFooter != null && <footer className="share-footer">{resolvedFooter}</footer>}
    </div>
  );
}
