/** The time of day on the assistant panel's cards: no leading zero on the hour in English (2:25 AM), 02:25 otherwise. */
export const clockTime = (locale: string) => ({ hour: locale === 'en' ? 'numeric' : '2-digit', minute: '2-digit' }) as const;
