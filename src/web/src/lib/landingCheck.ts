import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** Approved landing-check baseline/hold & legacy confirmation copy; native clients mirror these words. */
export function landingCheckCopy(t: TranslateFn = englishT) {
  return {
    LABEL: t('projects.landingCheckLabel'),
    CONFIRM_TITLE: t('projects.landingCheckConfirmTitle'),
    CONFIRM_ACTION: t('common.confirm'),
    APPLIES: t('projects.landingCheckApplies'),
    WAITING: t('projects.landingCheckWaiting'),
    RESUMES: t('projects.landingCheckResumes'),
    BASELINE_BODY: t('projects.landingCheckBaselineBody'),
    HELD: t('projects.landingCheckHeld'),
    UPSTREAM: t('projects.landingCheckUpstream'),
    TIP: t('projects.landingCheckTip'),
    BASELINE: t('projects.landingCheckBaseline'),
    VIEW_HELD: t('projects.landingCheckViewHeld'),
  };
}
export const LANDING_CHECK_COPY = landingCheckCopy();

export const baselineTitle = (branch: string, t: TranslateFn = englishT): string =>
  t('projects.landingBaselineTitle', { branch });

export const baselineAttribution = (passed: boolean, t: TranslateFn = englishT): string =>
  t(passed ? 'projects.landingBaselinePasses' : 'projects.landingBaselineAlsoFails');
