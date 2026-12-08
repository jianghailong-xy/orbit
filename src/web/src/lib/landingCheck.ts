/** Approved landing-check baseline/hold & legacy confirmation copy; native clients mirror these words. */
export const LANDING_CHECK_COPY = {
  LABEL: 'Landing check',
  CONFIRM_TITLE: 'Change project integration settings?',
  CONFIRM_ACTION: 'Confirm',
  APPLIES: 'Applies to the next claimed landing job.',
  WAITING: 'Waiting for baseline fix',
  RESUMES: 'Landings resume automatically when this open item is resolved.',
  BASELINE_BODY: 'The project branch with the latest main fails its checks without this task.',
  HELD: 'Landings on hold',
  UPSTREAM: 'Upstream',
  TIP: 'Project tip',
  BASELINE: 'Combined baseline',
  VIEW_HELD: 'View held tasks',
} as const;

export const baselineTitle = (branch: string): string => `Baseline checks failing on ${branch}`;

export const baselineAttribution = (passed: boolean): string =>
  `Checked the project branch with main, without this task · ${passed ? 'passes' : 'also fails'}`;
