// Formatting durations and times for the dashboard.

const DAY = 24 * 60;

/** 45 -> "45m", 70 -> "1h 10m", 1500 -> "1d 1h". */
export function duration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** How long ago an ISO time was, relative to `now` (ms): "40s", "12m", "1h 5m". */
export function ago(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const seconds = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  return seconds < 60 ? `${Math.floor(seconds)}s` : duration(seconds / 60);
}

/** A schedule minute as a GMT clock time; minutes past midnight wrap (1530 -> "1:30"). */
export function gmt(minute: number): string {
  const m = ((minute % DAY) + DAY) % DAY;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/** A sheet (GMT) minute as a clock time in the viewer's own time zone, e.g. "23:30" for 22:30 GMT in Brno. */
export function yourTime(minute: number, locale?: string): string {
  const d = new Date();
  d.setUTCHours(0, minute % DAY, 0, 0);
  return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** Minutes since midnight as a 24-hour clock: 90 -> "01:30", 1530 -> "01:30" (it wraps). */
export function clock(minute: number): string {
  const m = ((Math.round(minute) % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** The viewer's time zone, short: "CET", "GMT+1", "IST". */
export function tzName(at: Date = new Date(), locale?: string): string {
  return new Intl.DateTimeFormat(locale, { timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? "local time";
}

/** "Dec 4, 01:30" for tooltips. */
export function shortDateTime(iso: string | null): string {
  return iso
    ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "";
}

export function clockTime(ms: number, seconds = true): string {
  return new Date(ms).toLocaleTimeString(undefined, seconds ? undefined : { hour: "2-digit", minute: "2-digit" });
}
