import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ExclamationCircleOutlined } from '@ant-design/icons';
import {
  wikiSpaceSettings,
  type WikiMaintenanceSettings,
  type WikiReviewMode,
  type WikiSystemModelStatus,
} from '@orbit/shared';
import { wikiHealthQuery, wikiSpacesQuery, wikiSpaceWorkspacesQuery, wikiSystemModelQuery, workspacesQuery } from '../lib/queries';
import { useToast } from '../lib/toast';
import { wikiSpacePath, type WikiSpaceRow } from '../lib/wiki';
import { wikiSpaceNames } from '../lib/wikiSpace';
import {
  WIKI_DEFAULT_REVIEW_MODE,
  wikiModeLabel,
  wikiModeNote,
  WIKI_MODE_ORDER,
  wikiLookbackLabel,
  wikiModeFallback,
  wikiRunsADay,
  wikiWorkspaceLabel,
  wikiSettingsPath,
} from '../lib/wikiReviewMode';
import { addWikiWorkspace, leaveWikiWorkspaceOut, runWikiMaintenanceNow, updateWikiSpace, useWikiWrite, type WikiSpaceUpdate } from '../lib/wikiWrites';
import {
  wikiRepoCard,
  wikiRunNow,
} from '../lib/wikiRepoCard';
import { useConfirm } from './ui/ConfirmDialog';
import { useMoveWikiToTrash } from './WikiTrashDialog';
import { WikiModelLine, WikiPrivacyNote } from './WikiSystemModel';
import { WikiSetUpDialog } from './WikiSetUpDialog';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Menu } from './ui/Menu';
import { Radio, RadioGroup } from './ui/Radio';
import { Switch } from './ui/Switch';
import { useManagedRunnerId } from '../lib/managedRunner';
import { SettingsHeader } from './settings/SettingsBlocks';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';

/** The link in the page's head back to the wiki itself (docs/mocks/wiki-settings-to-settings ⑥). */
export const WIKI_OPEN_WIKI = 'Open wiki ›';

/** The wikis in Settings' Wikis group, by the name each is called everywhere, in that name's order. */
export function wikisByName(spaces: readonly WikiSpaceRow[]): { space: WikiSpaceRow; name: string }[] {
  const names = wikiSpaceNames(spaces);
  return spaces
    .map((space) => ({ space, name: names.get(space.id) ?? space.title }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Settings → Wikis → one wiki, at `/settings/wikis/:space` (docs/mocks/wiki-settings-to-settings): the wiki its address
 * names, or a line saying there is none — gone, in Trash, or the wiki switched off on this server.
 */
export function SettingsWikiPage() {
  useLocale();
  const { space: slug } = useParams();
  const spaces = useQuery(wikiSpacesQuery());
  if (spaces.isPending) return null;
  const space = spaces.data?.find((row) => row.slug === slug);
  if (!space) return <p className="settings-empty">{currentTranslator().t('wiki.noSuchSpace')}</p>;
  return <WikiSettingsPage key={space.id} space={space} />;
}

/**
 * Wiki settings (criterion 8, mocks 19–20): which review mode the space runs in, whether Automatic
 * sends spot checks, and the space's Wiki maintenance run.
 *
 * A PAGE OF THE APP'S SETTINGS (docs/mocks/wiki-settings-to-settings): Settings → Wikis → this wiki, headed by the
 * wiki's name and repository with a way back to the wiki itself; the Settings nav is the way back to the rest.
 *
 * EVERY CONTROL WRITES AT ONCE, through the owner's door (`PATCH /wiki/spaces/:id`), which refuses any
 * request that carries a session header — the mode that decides what an agent's writes do is never an
 * agent's to set. The page then reads the space again, so what it shows is what the server kept.
 *
 * THE SERVER EXECUTES THE WIKI (mock 35 ①②), so there is no provider to pick: the workspace is where the repository
 * is read from, and while `GET /wiki/system-model`'s `executor` says the server executes the account's wiki,
 * maintenance names the deployment's System model, read-only with its state, and one sentence says where the
 * wiki's material goes. A read that does not say so — still loading, or a control plane from before it — draws
 * neither.
 */
export function WikiSettingsPage({ space }: { space: WikiSpaceRow }) {
  useLocale();
  const settings = wikiSpaceSettings(space.settings);
  const toast = useToast();
  const write = useWikiWrite((body: WikiSpaceUpdate) => updateWikiSpace(space.id, body));
  const [setUp, setSetUp] = useState(false);

  const save = async (body: WikiSpaceUpdate) => {
    try {
      await write.mutateAsync(body);
      toast.success(currentTranslator().t('wiki.settingsSaved'));
    } catch (error) {
      toast.error(currentTranslator().t('wiki.settingsSaveFailed'), error instanceof Error ? error.message : undefined);
    }
  };

  const fallback = wikiModeFallback(settings);
  const mode = settings.reviewMode;
  const systemModel = useQuery(wikiSystemModelQuery());
  const spaces = useQuery(wikiSpacesQuery());
  const name = wikiSpaceNames(spaces.data ?? [space]).get(space.id) ?? space.title;
  const server = systemModel.data?.executor?.serverExecutes ? systemModel.data : null;

  return (
    <div className="wk-settings">
      <SettingsHeader
        title={name}
        description={space.repoUrlNorm ?? undefined}
        action={<Link className="wk-settings-open" to={wikiSpacePath(space.slug)}>{WIKI_OPEN_WIKI}</Link>}
      />

      <Card
        className="wk-settings-card"
        data-setting-anchor="review-mode"
        title={currentTranslator().t('wiki.reviewMode')}
        extra={<span className="wk-settings-hint">{currentTranslator().t('wiki.reviewModeHint')}</span>}
      >
        {fallback && (
          <div className="wk-warn" role="status">
            <ExclamationCircleOutlined className="ic" />
            <span>{fallback}</span>
          </div>
        )}
        <div className="wk-settings-lead">{currentTranslator().t('wiki.reviewModeLead')}</div>
        <RadioGroup
          className="wk-modes"
          value={mode}
          disabled={write.isPending}
          onValueChange={(value) => void save({ reviewMode: value as WikiReviewMode })}
        >
          {WIKI_MODE_ORDER.map((value) => (
            <div className={`wk-mode${value === mode ? ' on' : ''}`} key={value}>
              <Radio value={value}>
                <span className="wk-mode-t">{wikiModeLabel(value)}</span>
                {value === WIKI_DEFAULT_REVIEW_MODE && <span className="wk-mode-tag">{currentTranslator().t('wiki.modeDefault')}</span>}
              </Radio>
              <div className="wk-mode-d">{wikiModeNote(value)}</div>
            </div>
          ))}
        </RadioGroup>
        <div className="aa-ask wk-floors">
          <b>{currentTranslator().t('wiki.floorsLead')}</b> {currentTranslator().t('wiki.floorsNote')}
        </div>
      </Card>

      <WikiWorkspacesCard space={space} />

      <Card className="wk-settings-card" data-setting-anchor="maintenance" title={<MaintenanceTitle space={space} />}>
        {settings.maintenance.enabled ? (
          <MaintenanceOn
            space={space}
            maintenance={settings.maintenance}
            server={server}
            busy={write.isPending}
            onEdit={() => setSetUp(true)}
            onTurnOff={() => void save({ maintenance: { enabled: false } })}
          />
        ) : (
          <>
            <div className="wk-maint-off">
              <div>
                <div className="wk-maint-t">{currentTranslator().t('wiki.historyMaintenance')}</div>
                <div className="wk-maint-d">{currentTranslator().t('wiki.maintenanceNoteServer')}</div>
              </div>
              <span className="wk-maint-state">
                <span className="wk-dot proposed" aria-hidden="true" /> {currentTranslator().t('wiki.off')}
              </span>
              <Button onClick={() => setSetUp(true)}>{currentTranslator().t('wiki.setUp')}</Button>
            </div>
            {server && <WikiPrivacyNote />}
          </>
        )}
      </Card>

      <WikiTrashCard space={space} name={name} />

      {setUp && (
        <WikiSetUpDialog space={space} onClose={() => setSetUp(false)} />
      )}
    </div>
  );
}

/**
 * The last card of the page (docs/mocks/wiki-trash): it asks first, as nothing else on this page does. The way to Trash
 * is the Settings nav's own row under the Wikis group (docs/mocks/wiki-settings-to-settings ④).
 */
function WikiTrashCard({ space, name }: { space: WikiSpaceRow; name: string }) {
  useLocale();
  const navigate = useNavigate();
  const spaces = useQuery(wikiSpacesQuery());
  // Where the reader goes once it is in Trash: the next wiki in the Wikis group, else Settings itself.
  const [ask, confirmation] = useMoveWikiToTrash((moved) => {
    const rows = wikisByName(spaces.data ?? []).map((row) => row.space);
    const at = rows.findIndex((row) => row.id === moved.id);
    const rest = rows.filter((row) => row.id !== moved.id);
    const next = rest[Math.min(Math.max(at, 0), rest.length - 1)];
    navigate(next ? wikiSettingsPath(next.slug) : '/settings');
  });
  return (
    <Card className="wk-settings-card wk-settings-card--danger" data-setting-anchor="trash" title={currentTranslator().t('wiki.dangerZone')}>
      <div className="wk-delete">
        <div>
          <div className="wk-maint-t">{currentTranslator().t('wiki.trashTitle')}</div>
          <div className="wk-maint-d">{currentTranslator().t('wiki.trashNote')}</div>
        </div>
        <Button danger onClick={() => ask(space, name)}>{currentTranslator().t('wiki.trashOpen')}</Button>
      </div>
      {confirmation}
    </Card>
  );
}

/**
 * The Workspaces card (mock 38, contract `space.workspaces`): the workspaces in this wiki, each with its switch, and
 * the ones with no repository that can be added. Like every control here it writes at once; a row stays on the list
 * when it is turned off, and the list goes by name, so nothing moves under the pointer.
 */
function WikiWorkspacesCard({ space }: { space: WikiSpaceRow }) {
  useLocale();
  const toast = useToast();
  const listed = useQuery(wikiSpaceWorkspacesQuery(space.id));
  const write = useWikiWrite(({ workspaceId, inWiki }: { workspaceId: string; inWiki: boolean }) =>
    inWiki ? addWikiWorkspace(space.id, workspaceId) : leaveWikiWorkspaceOut(space.id, workspaceId),
  );

  const change = async (workspaceId: string, inWiki: boolean) => {
    try {
      await write.mutateAsync({ workspaceId, inWiki });
      toast.success(currentTranslator().t('wiki.settingsSaved'));
    } catch (error) {
      toast.error(currentTranslator().t('wiki.settingsSaveFailed'), error instanceof Error ? error.message : undefined);
    }
  };

  return (
    <Card className="wk-settings-card" data-setting-anchor="workspaces" title={currentTranslator().t('wiki.workspaces')}>
      <div className="wk-settings-lead">{currentTranslator().t('wiki.workspacesLead')}</div>
      {listed.data && (
        <>
          {listed.data.workspaces.length === 0 ? (
            <div className="wk-ws-empty">{currentTranslator().t('wiki.workspacesEmpty')}</div>
          ) : (
            <div className="wk-ws-list">
              {listed.data.workspaces.map((row) => (
                <div className={`wk-ws-row${row.inWiki ? '' : ' off'}`} key={row.id}>
                  <div className="wk-ws-tx">
                    <div className="wk-ws-t">
                      {row.name}
                      {row.runner && <span className="dim"> · {row.runner}</span>}
                    </div>
                    {!row.inWiki && <div className="wk-ws-d">{currentTranslator().t('wiki.workspaceLeftOut')}</div>}
                  </div>
                  <Switch
                    aria-label={row.name}
                    checked={row.inWiki}
                    disabled={write.isPending}
                    onCheckedChange={(inWiki) => void change(row.id, inWiki)}
                  />
                </div>
              ))}
            </div>
          )}
          <div className="wk-ws-foot">
            <div className="wk-ws-note">{space.repoUrlNorm ? currentTranslator().t('wiki.workspacesJoin') : currentTranslator().t('wiki.workspacesJoinNoRepository')}</div>
            {listed.data.addable.length > 0 && (
              <Menu
                align="end"
                disabled={write.isPending}
                trigger={<Button>{currentTranslator().t('wiki.addWorkspace')}</Button>}
                items={[{
                  type: 'group',
                  key: 'addable',
                  label: currentTranslator().t('wiki.addWorkspaceGroup'),
                  children: listed.data.addable.map((row) => ({
                    key: row.id,
                    label: row.runner ? `${row.name} · ${row.runner}` : row.name,
                    onSelect: () => void change(row.id, true),
                  })),
                }]}
              />
            )}
          </div>
        </>
      )}
    </Card>
  );
}

/** The card's title, and beside it the tag of what the last run read when that is less than git (mock 44 ⑤). */
function MaintenanceTitle({ space }: { space: WikiSpaceRow }) {
  useLocale();
  const health = useQuery(wikiHealthQuery(space.id));
  const card = health.data ? wikiRepoCard(health.data, Date.now()) : null;
  return (
    <>
      {currentTranslator().t('wiki.maintenance')}
      {card && <span className={`wk-repo-tag ${card.tag.tone}`}>{card.tag.text}</span>}
    </>
  );
}

/**
 * What the last run read and the ways to set it right (docs/wiki-repo-tiers-design.md §7.3, mock 44 ⑤): the sentence and
 * when it was checked, then Check again and run now — off with its reason when the day is used up or a run is under way —
 * Change workspace…, which opens the same form as Edit, and Use this folder when the folder was refused for sharing too
 * few files with the last snapshot, asked once.
 */
function MaintenanceRepo({ space, onChange }: { space: WikiSpaceRow; onChange: () => void }) {
  useLocale();
  const toast = useToast();
  const health = useQuery(wikiHealthQuery(space.id));
  const run = useWikiWrite((acceptFolder: boolean) => runWikiMaintenanceNow(space.id, acceptFolder));
  const [confirm, holder] = useConfirm();
  const card = health.data ? wikiRepoCard(health.data, Date.now()) : null;
  if (!card) return null;
  const start = async (acceptFolder: boolean) => {
    try {
      await run.mutateAsync(acceptFolder);
      toast.success(currentTranslator().t('wiki.runStarted'));
    } catch (error) {
      toast.error(currentTranslator().t('wiki.runRefused'), error instanceof Error ? error.message : undefined);
    }
  };
  return (
    <div className="wk-repo-card">
      <div className="wk-repo-line">{card.line}</div>
      <div className="wk-repo-actions">
        <Button variant="primary" disabled={!card.canRun} loading={run.isPending} onClick={() => void start(false)}>
          {currentTranslator().t('wiki.checkAndRun')}
        </Button>
        <Button onClick={onChange}>{currentTranslator().t('wiki.changeWorkspace')}</Button>
        {card.useFolder && (
          <Button
            disabled={!card.canRun || run.isPending}
            onClick={() => void confirm({
              title: currentTranslator().t('wiki.useFolderTitle'),
              description: currentTranslator().t('wiki.useFolderNote'),
              confirmText: currentTranslator().t('wiki.useFolder'),
              onConfirm: () => start(true),
            })}
          >
            {currentTranslator().t('wiki.useFolder')}
          </Button>
        )}
      </div>
      {card.blocked && <div className="wk-repo-blocked">{card.blocked}</div>}
      {holder}
    </div>
  );
}

/**
 * Maintenance once it is on: where it reads the repository from, the System model, and how often it may — then
 * Edit and Turn off, with the privacy note.
 */
function MaintenanceOn({
  space,
  maintenance,
  server,
  busy,
  onEdit,
  onTurnOff,
}: {
  space: WikiSpaceRow;
  maintenance: WikiMaintenanceSettings;
  server: WikiSystemModelStatus | null;
  busy: boolean;
  onEdit: () => void;
  onTurnOff: () => void;
}) {
  useLocale();
  const workspaces = useQuery(workspacesQuery());
  const managedRunnerId = useManagedRunnerId();
  const workspace = (workspaces.data ?? []).find((row) => row.id === maintenance.workspaceId);
  const where = workspace ? wikiWorkspaceLabel(workspace, managedRunnerId) : (maintenance.workspaceId ?? '—');
  // Run now, while the repository part above has nothing to set right and so draws no button of its own.
  const toast = useToast();
  const health = useQuery(wikiHealthQuery(space.id));
  const run = useWikiWrite(() => runWikiMaintenanceNow(space.id));
  const runNow = health.data ? wikiRunNow(health.data, Date.now()) : null;
  const start = async () => {
    try {
      await run.mutateAsync(undefined);
      toast.success(currentTranslator().t('wiki.runStarted'));
    } catch (error) {
      toast.error(currentTranslator().t('wiki.runRefused'), error instanceof Error ? error.message : undefined);
    }
  };
  return (
    <>
      <MaintenanceRepo space={space} onChange={onEdit} />
      <div className="wk-maint-rows">
        <span className="k">{currentTranslator().t('wiki.status')}</span>
        <span className="v">
          <span className="wk-dot on" aria-hidden="true" /> {currentTranslator().t('wiki.on')}
        </span>
        <span className="k">{currentTranslator().t('wiki.repoFrom')}</span>
        <span className="v">{where}</span>
        {server && (
          <>
            <span className="k">{currentTranslator().t('wiki.model')}</span>
            <span className="v">
              <WikiModelLine model={server} />
            </span>
          </>
        )}
        <span className="k">{currentTranslator().t('wiki.dailyLimit')}</span>
        <span className="v">{wikiRunsADay(maintenance.dailyRunLimit)}</span>
        <span className="k">{currentTranslator().t('wiki.lookback')}</span>
        <span className="v">{wikiLookbackLabel(maintenance.lookbackDays)}</span>
      </div>
      {server && <WikiPrivacyNote />}
      <div className="wk-maint-foot">
        <Button onClick={onEdit} disabled={busy}>
          {currentTranslator().t('wiki.maintenanceEdit')}
        </Button>
        {runNow && (
          <Button disabled={!runNow.canRun} loading={run.isPending} onClick={() => void start()}>
            {currentTranslator().t('wiki.runNow')}
          </Button>
        )}
        <Button variant="text" danger onClick={onTurnOff} disabled={busy}>
          {currentTranslator().t('wiki.turnOff')}
        </Button>
      </div>
      {runNow?.blocked && <div className="wk-repo-blocked">{runNow.blocked}</div>}
    </>
  );
}
