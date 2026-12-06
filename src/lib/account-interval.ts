export const ACCOUNT_INTERVAL_ERROR = "发送间隔需为 1–86400 秒，最多保留 3 位小数。";

export function accountIntervalSecondsToMs(value: string): number | null {
  const text = value.trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(text)) return null;
  const [seconds, fraction = ""] = text.split(".");
  const whole = Number(seconds);
  if (!Number.isSafeInteger(whole) || whole < 1 || whole > 86400) return null;
  const milliseconds = whole * 1000 + Number(fraction.padEnd(3, "0"));
  return milliseconds <= 86400000 ? milliseconds : null;
}

export function accountIntervalMsToSeconds(milliseconds: number): string {
  return String(milliseconds / 1000);
}
