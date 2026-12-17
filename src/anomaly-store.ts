/**
 * Anomaly store — append-only, pretty-printed JSON (indent 2). ONLY snapshots WITH an anomaly
 * (a detector condition met, a degraded state, or an Exit) are written; normal cycles are not.
 * Records are separated by a newline so the file is a readable stream of JSON objects.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function appendAnomaly(path: string, record: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(record, null, 2) + "\n");
}
