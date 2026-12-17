import pino from "pino";

/**
 * Structured logger. Level from LOG_LEVEL (default info). Pretty output is opt-in
 * via LOG_PRETTY=1 so logs stay as clean JSON in production (VPS) by default.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  ...(process.env.LOG_PRETTY === "1"
    ? { transport: { target: "pino-pretty", options: { translateTime: "SYS:HH:MM:ss", ignore: "pid,hostname" } } }
    : {}),
});

export type Logger = typeof logger;
