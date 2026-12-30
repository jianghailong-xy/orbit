/** The account a push came from. Named on it when the person it goes to is in more than one (docs/team-design.md §8.2). */
export interface PushAccount {
  id: string;
  name: string;
}

/** An alert's APNs body, naming the account: its id to open the app in, and its name, which iOS shows under the title. */
export function namingAccount(body: string, account: PushAccount): string {
  const { aps, ...routing } = JSON.parse(body) as { aps: { alert: { title: string; body: string } } } & Record<string, unknown>;
  return JSON.stringify({
    aps: { ...aps, alert: { ...aps.alert, subtitle: account.name } },
    ...routing,
    accountID: account.id,
    accountName: account.name,
  });
}

/** An alert's title where there is no line of its own for the account's name: Android and the browser. */
export function titleNamingAccount(title: string, accountName: unknown): string {
  return typeof accountName === 'string' ? `${title} · ${accountName}` : title;
}
