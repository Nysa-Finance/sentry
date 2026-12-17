/**
 * Category console logger — one line per event, grouped by the three tracking categories
 * (MARKET / PRICE FEEDS / TOKEN CONTROLS): time, event, asset/reserve, value vs threshold,
 * status (OK / TRIGGERED / DEGRADED). Colors only on a TTY; plain text otherwise. The
 * structured JSON record still goes to the rotating file via the per-asset logger.
 */
export type Category = "MARKET" | "PRICE FEEDS" | "TOKEN CONTROLS";
export type Status = "OK" | "TRIGGERED" | "DEGRADED" | "WARMUP";

const isTty = process.stdout.isTTY === true;
const c = (code: string, s: string) => (isTty ? `\x1b[${code}m${s}\x1b[0m` : s);
const statusColor: Record<Status, string> = { OK: "32", TRIGGERED: "31", DEGRADED: "33", WARMUP: "90" };
const catColor: Record<Category, string> = { MARKET: "36", "PRICE FEEDS": "35", "TOKEN CONTROLS": "34" };

export interface CatLine {
  category: Category;
  event: string;
  subject: string; // asset or reserve
  detail?: string; // value vs threshold
  status: Status;
}

export function catline(l: CatLine): void {
  const time = new Date().toISOString().slice(11, 19);
  const cat = c(catColor[l.category], l.category.padEnd(14));
  const status = c(statusColor[l.status], l.status.padEnd(9));
  const subject = l.subject.padEnd(10);
  const detail = l.detail ? ` ${l.detail}` : "";
  // eslint-disable-next-line no-console
  console.log(`${c("90", time)} ${cat} ${status} ${subject} ${l.event}${detail}`);
}
