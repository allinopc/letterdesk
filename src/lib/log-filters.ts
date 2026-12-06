const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Converts a calendar day in Asia/Shanghai into its UTC start instant. */
export function parseShanghaiDateStart(value: string | null): Date | null | undefined {
  if (!value) return undefined;
  const match = ISO_DATE.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const calendar = new Date(0);
  calendar.setUTCHours(0, 0, 0, 0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  return new Date(calendar.getTime() - SHANGHAI_OFFSET_MS);
}

export function nextShanghaiDateStart(start: Date): Date {
  return new Date(start.getTime() + 24 * 60 * 60 * 1000);
}

export function escapeLogSearchPattern(search: string): string {
  const query = search.trim().slice(0, 200).replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_");
  return `%${query}%`;
}
