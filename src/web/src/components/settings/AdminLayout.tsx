import { useEffect } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ApiOutlined, CloudServerOutlined, CreditCardOutlined, GithubOutlined, LeftOutlined, LoginOutlined, MailOutlined, MessageOutlined, OrderedListOutlined, QuestionCircleOutlined, RobotOutlined, TeamOutlined } from '@ant-design/icons';
import { api } from '../../api';
import { settingsReturnPath } from '../../lib/settingsReturn';
import { meQuery } from '../../lib/queries';
import { userFeedbackListQuery } from '../../lib/help/userFeedback';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { sidebarWidthStyle } from '../../lib/sidebarWidth';
import { dingtalkAdminQuery } from '../../pages/AdminDingTalkPage';
import { feishuAdminQuery } from '../../pages/AdminIntegrationsPage';
import { githubAppOn, githubAppQuery } from '../../pages/AdminGithubPage';
import { googleSignInSettingsQuery } from '../../pages/AdminSignInPage';
import { emailSettingsQuery } from '../../pages/AdminEmailPage';
import { modelTiersQuery } from '../../pages/AdminModelTiersPage';
import { CloudAppIcon } from '../CloudAppIcon';
import { ImpersonationBanner } from '../ImpersonationBanner';
import { HelpDrawer } from '../HelpDrawer';
import { GuidePanel } from '../GuidePanel';
import { NARROW_SETTINGS_QUERY, NavGroup, NavRow } from './SettingsLayout';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../ui/Tooltip';
import { useLocale } from '../../lib/locale';
import './Settings.css';

/** A row's On / Off, drawn as the Machines group draws a machine's state. */
function OnDot({ on }: { on: boolean | undefined }) {
  const { t } = useLocale();
  if (on === undefined) return null;
  const label = on ? t('common.on') : t('common.off');
  return (
    <Tooltip content={label} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span
        className={`settings-dot settings-dot--${on ? 'online' : 'offline'}`}
        role="img"
        aria-label={label}
      />
    </Tooltip>
  );
}

/** What "‹ Admin" opens /admin with, in a narrow window: the nav as a page of its own, not Users. */
export const ADMIN_NAV_STATE = { adminNav: true } as const;

/**
 * The Admin window, drawn as Settings is (owner's choice A, docs/mocks/admin-settings-style): it takes over the
 * window, a nav of its pages on the left, the chosen page in a centred column on the right, "Back to Orbit" and
 * Esc to go back to the page Admin was opened from. Narrower than Settings' 760px the two stop sitting side by
 * side: a page opens full width with "‹ Admin" above it, which opens the nav as a page of its own.
 */
export function AdminLayout() {
  const { t } = useLocale();
  const navigate = useNavigate();
  const location = useLocation();
  const narrow = useMediaQuery(NARROW_SETTINGS_QUERY);
  const atList = narrow && (location.state as { adminNav?: boolean } | null)?.adminNav === true;

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      // Something drawn over the page (a dialog, an open menu) takes the key.
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]')) return;
      navigate(settingsReturnPath());
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navigate]);

  return (
    <>
      <ImpersonationBanner />
      <div className={narrow ? 'settings-shell settings-shell--narrow' : 'settings-shell'}>
        {(!narrow || atList) && <AdminNav />}
        {(!narrow || !atList) && (
          <main className="settings-main">
            <div className="settings-column">
              {narrow && (
                <button type="button" className="settings-back settings-back--list" onClick={() => navigate('/admin', { state: ADMIN_NAV_STATE })}>
                  <LeftOutlined />
                  <span>{t('admin.title')}</span>
                </button>
              )}
              <Outlet />
            </div>
          </main>
        )}
        <HelpDrawer />
        <GuidePanel />
      </div>
    </>
  );
}

function AdminNav() {
  const { t } = useLocale();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const users = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api<Array<{ id: string }>>('/admin/users') });
  const google = useQuery(googleSignInSettingsQuery());
  const email = useQuery(emailSettingsQuery());
  const feishu = useQuery(feishuAdminQuery());
  const dingtalk = useQuery(dingtalkAdminQuery());
  const github = useQuery(githubAppQuery());
  const modelTiers = useQuery(modelTiersQuery());
  const unanswered = useInfiniteQuery(userFeedbackListQuery('new')).data?.pages[0].waiting;
  // Sandboxes is a page only where the server has them (GET /users/me `sandboxesAvailable`).
  const me = useQuery(meQuery()).data;
  const sandboxes = me?.sandboxesAvailable === true;
  const services = me?.servicesAvailable === true;
  const orbitModels = me?.orbitModelsAvailable === true;
  const billing = me?.billingAvailable === true;
  const googleOn = google.data
    ? google.data.enabled && google.data.clientId !== '' && google.data.hasSecret && !google.data.secretUnreadable
    : undefined;
  return (
    <nav className="settings-nav autohide-scrollbar" aria-label={t('admin.title')} style={sidebarWidthStyle()}>
      <button type="button" className="settings-back" onClick={() => navigate(settingsReturnPath())}>
        <LeftOutlined />
        <span>{t('admin.backToOrbit')}</span>
      </button>
      <h1 className="settings-title">{t('admin.title')}</h1>
      <div className="settings-nav-groups">
        <NavGroup title={t('admin.navGroupAccounts')}>
          <NavRow
            to="/admin"
            icon={<TeamOutlined />}
            label={t('admin.navUsers')}
            active={/^\/admin\/?$/.test(pathname)}
            trailing={users.data ? <span className="settings-nav-meta">{users.data.length}</span> : undefined}
          />
          <NavRow to="/admin/sign-in" icon={<LoginOutlined />} label={t('admin.navSignIn')} trailing={<OnDot on={googleOn} />} />
        </NavGroup>
        <NavGroup title={t('admin.navGroupSupport')}>
          <NavRow
            to="/admin/user-feedback"
            icon={<MessageOutlined />}
            label={t('admin.navUserFeedback')}
            // The new reports, and those whose sender has replied.
            trailing={unanswered ? <span className="settings-nav-count">{unanswered}</span> : undefined}
          />
          <NavRow to="/admin/help-feedback" icon={<QuestionCircleOutlined />} label={t('admin.navHelpFeedback')} />
        </NavGroup>
        <NavGroup title={t('admin.navGroupServer')}>
          <NavRow to="/admin/email" icon={<MailOutlined />} label={t('admin.navEmail')} trailing={<OnDot on={email.data?.on} />} />
          <NavRow
            to="/admin/model-tiers"
            icon={<OrderedListOutlined />}
            label={t('admin.navModelTiers')}
            trailing={modelTiers.data ? <span className="settings-nav-meta">{modelTiers.data.rows.length}</span> : undefined}
          />
          {sandboxes && <NavRow to="/admin/sandboxes" icon={<CloudServerOutlined />} label={t('admin.navSandboxes')} />}
          {services && <NavRow to="/admin/apps" icon={<CloudAppIcon />} label={t('admin.navServices')} />}
          {orbitModels && <NavRow to="/admin/orbit-models" icon={<RobotOutlined />} label={t('admin.navOrbitModels')} />}
          {billing && <NavRow to="/admin/billing" icon={<CreditCardOutlined />} label={t('admin.navBilling')} />}
        </NavGroup>
        <NavGroup title={t('admin.navGroupIntegrations')}>
          <NavRow
            to="/admin/integrations"
            icon={<ApiOutlined />}
            label={t('admin.navFeishuBots')}
            // Its own address only: the other integrations' pages sit under it.
            active={/^\/admin\/integrations\/?$/.test(pathname)}
            trailing={<OnDot on={feishu.data?.allowed} />}
          />
          <NavRow
            to="/admin/integrations/dingtalk"
            icon={<ApiOutlined />}
            label={t('admin.navDingTalkBots')}
            trailing={<OnDot on={dingtalk.data?.allowed} />}
          />
          <NavRow
            to="/admin/integrations/github"
            icon={<GithubOutlined />}
            label={t('admin.navGithubApp')}
            trailing={<OnDot on={github.data ? githubAppOn(github.data) : undefined} />}
          />
        </NavGroup>
      </div>
    </nav>
  );
}
