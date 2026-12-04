import {
  calendarDateIso as canonicalCalendarDateIso,
  calendarDaysBetween as canonicalCalendarDaysBetween,
  usMarketDateIso as canonicalUsMarketDateIso,
} from '../../shared/marketDate.js';
import { normalizeMarketTimestamp } from './marketTimestamp.ts';

import { elapsedUsEquityTradingSessions, isUsEquityTradingSession } from '../../shared/usEquitySessions.js';
export * from '../../shared/usEquitySessions.js';

const EASTERN_MARKET_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const EASTERN_OFFSET_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  timeZoneName: 'longOffset',
});

export type MarketDateInput = Date | number | string;

export function calendarDateIso(value: MarketDateInput | null | undefined): string | null {
  return canonicalCalendarDateIso(value);
}

export function usMarketDateIso(value: MarketDateInput = new Date()): string {
  return canonicalUsMarketDateIso(value) ?? '';
}

export function calendarDaysBetween(start: string | null | undefined, end: string | null | undefined): number | null {
  return canonicalCalendarDaysBetween(start, end);
}

const STRUCTURAL_TIMESTAMP_NOW_MS = Number.MAX_SAFE_INTEGER;

function normalizedSessionDate(value: MarketDateInput | null | undefined): string | null {
  if (value == null) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return canonicalCalendarDateIso(value.trim());
  }
  const timestamp = normalizeMarketTimestamp(value, {
    nowMs: STRUCTURAL_TIMESTAMP_NOW_MS,
    maxFutureSkewMs: 0,
  });
  return timestamp == null ? null : canonicalUsMarketDateIso(timestamp) ?? null;
}

/**
 * Count completed U.S. equity sessions since an exact option contract's last trade.
 * The input is normalized to New York market dates before the session calendar is used.
 */
export function exactOptionTradeSessionAge(
  lastTrade: MarketDateInput | null | undefined,
  asOf: MarketDateInput = new Date(),
): number | null {
  const lastTradeDate = normalizedSessionDate(lastTrade);
  const evaluationDate = normalizedSessionDate(asOf);
  if (!lastTradeDate || !evaluationDate || lastTradeDate > evaluationDate || !isUsEquityTradingSession(lastTradeDate)) return null;
  return elapsedUsEquityTradingSessions(lastTradeDate, evaluationDate);
}

/** True only during the regular 09:30–16:00 America/New_York equity session. */
export function isUsEquityRegularSession(value: MarketDateInput): boolean {
  const date = value instanceof Date ? value : new Date(typeof value === 'number' ? value : value);
  if (!Number.isFinite(date.getTime())) return false;
  const parts = Object.fromEntries(EASTERN_MARKET_CLOCK.formatToParts(date).map(part => [part.type, part.value]));
  const sessionDate = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return isUsEquityTradingSession(sessionDate) && minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

function easternDateIso(value: Date): string {
  const parts = Object.fromEntries(EASTERN_MARKET_CLOCK.formatToParts(value).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function easternOffsetMs(value: number): number {
  const zone = EASTERN_OFFSET_CLOCK.formatToParts(new Date(value)).find(part => part.type === 'timeZoneName')?.value ?? 'GMT';
  const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(zone);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0);
  return (match[1] === '-' ? -1 : 1) * minutes * 60_000;
}

function easternSessionOpenAt(dateIso: string): number {
  const nominalUtc = Date.parse(`${dateIso}T09:30:00Z`);
  return nominalUtc - easternOffsetMs(nominalUtc);
}

/** Return the next 09:30 America/New_York regular-session boundary, if any. */
export function nextUsEquityRegularSessionOpenAt(value: MarketDateInput = Date.now()): number | null {
  const timestamp = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return null;
  const cursor = new Date(`${easternDateIso(new Date(timestamp))}T12:00:00Z`);
  for (let offset = 0; offset < 15; offset += 1) {
    if (isUsEquityTradingSession(cursor)) {
      const openAt = easternSessionOpenAt(cursor.toISOString().slice(0, 10));
      if (openAt > timestamp) return openAt;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return null;
}
