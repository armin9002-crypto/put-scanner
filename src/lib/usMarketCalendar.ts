import {
  calendarDateIso as canonicalCalendarDateIso,
  calendarDaysBetween as canonicalCalendarDaysBetween,
  usMarketDateIso as canonicalUsMarketDateIso,
} from '../../shared/marketDate.js';
import { normalizeMarketTimestamp } from './marketTimestamp.ts';

const DAY_MS = 86_400_000;
const holidayCache = new Map<number, Set<string>>();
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

/**
 * Versioned, static full-day U.S. equity closures that are not recurring
 * holidays. This intentionally excludes early closes and venue-specific
 * outages. Trading-session age/freshness uses this set; calendar-day DTE does not.
 */
export const US_EQUITY_EXCEPTIONAL_FULL_DAY_CLOSURES_V1: ReadonlySet<string> = new Set([
  '2004-06-11', // National day of mourning for President Ronald Reagan.
  '2012-10-29', // Hurricane Sandy.
  '2012-10-30', // Hurricane Sandy.
  '2018-12-05', // National day of mourning for President George H.W. Bush.
  '2025-01-09', // National day of mourning for President Jimmy Carter.
]);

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

function isoDate(year: number, month: number, day: number): string {
  return `${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`;
}

function dateFromIso(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T12:00:00Z`);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  return dateKey(date) === value ? date : null;
}

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function observedFixedHoliday(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  const weekday = date.getUTCDay();
  if (weekday === 6) date.setUTCDate(date.getUTCDate() - 1);
  else if (weekday === 0) date.setUTCDate(date.getUTCDate() + 1);
  return dateKey(date);
}

function nthWeekday(year: number, month: number, weekday: number, occurrence: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1, 12));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return isoDate(year, month, 1 + offset + (occurrence - 1) * 7);
}

function lastWeekday(year: number, month: number, weekday: number): string {
  const last = new Date(Date.UTC(year, month, 0, 12));
  const offset = (last.getUTCDay() - weekday + 7) % 7;
  last.setUTCDate(last.getUTCDate() - offset);
  return dateKey(last);
}

function easterSunday(year: number): Date {
  // Gregorian computus, valid for the modern calendar years used by market data.
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day, 12));
}

function goodFriday(year: number): string {
  const easter = easterSunday(year);
  easter.setUTCDate(easter.getUTCDate() - 2);
  return dateKey(easter);
}

/** Observed U.S. equity-market closure dates. Early closes are intentionally not included. */
export function usEquityMarketHolidayDates(year: number): Set<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const holidays = new Set<string>([
    // The exchanges stay open on December 31 when January 1 is Saturday.
    new Date(Date.UTC(year, 0, 1)).getUTCDay() === 6 ? isoDate(year, 1, 1) : observedFixedHoliday(year, 1, 1),
    nthWeekday(year, 1, 1, 3), // Martin Luther King Jr. Day
    nthWeekday(year, 2, 1, 3), // Presidents Day
    goodFriday(year),
    lastWeekday(year, 5, 1), // Memorial Day
    observedFixedHoliday(year, 7, 4),
    nthWeekday(year, 9, 1, 1), // Labor Day
    nthWeekday(year, 11, 4, 4), // Thanksgiving
    observedFixedHoliday(year, 12, 25),
  ]);
  // Juneteenth became a regular NYSE/Nasdaq closure in 2022.
  if (year >= 2022) holidays.add(observedFixedHoliday(year, 6, 19));
  for (const closure of US_EQUITY_EXCEPTIONAL_FULL_DAY_CLOSURES_V1) {
    if (closure.startsWith(`${year}-`)) holidays.add(closure);
  }
  holidayCache.set(year, holidays);
  return holidays;
}

export function isUsEquityExceptionalFullDayClosure(value: string | Date): boolean {
  const date = typeof value === 'string' ? dateFromIso(value) : value;
  return date ? US_EQUITY_EXCEPTIONAL_FULL_DAY_CLOSURES_V1.has(dateKey(date)) : false;
}

export function isUsEquityMarketHoliday(value: string | Date): boolean {
  const date = typeof value === 'string' ? dateFromIso(value) : value;
  if (!date) return false;
  const year = date.getUTCFullYear();
  // Include adjacent years because observed New Year's dates can cross the year boundary.
  return [year - 1, year, year + 1].some(candidate => usEquityMarketHolidayDates(candidate).has(dateKey(date)));
}

export function isUsEquityTradingSession(value: string | Date): boolean {
  const date = typeof value === 'string' ? dateFromIso(value) : value;
  if (!date) return false;
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !isUsEquityMarketHoliday(date);
}

export function usEquitySessionOnOrBefore(date: string): string | null {
  const cursor = dateFromIso(date);
  if (!cursor) return null;
  while (!isUsEquityTradingSession(cursor)) cursor.setUTCDate(cursor.getUTCDate() - 1);
  return dateKey(cursor);
}

/** A missing expected daily observation makes provider event silence inconclusive. */
export function coversUsEquitySessions(sessions: ReadonlySet<string>, from: string, through: string): boolean {
  const cursor = dateFromIso(from);
  const end = dateFromIso(through);
  if (!cursor || !end || cursor > end || end.getTime() - cursor.getTime() > 36600 * DAY_MS) return false;
  for (; cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    if (isUsEquityTradingSession(cursor) && !sessions.has(dateKey(cursor))) return false;
  }
  return true;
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

export function elapsedUsEquityTradingSessions(from: string | Date, to: string | Date): number {
  const start = typeof from === 'string' ? dateFromIso(from) : new Date(from.getTime());
  const end = typeof to === 'string' ? dateFromIso(to) : new Date(to.getTime());
  if (!start || !end || start.getTime() >= end.getTime()) return 0;
  let cursor = start.getTime() + DAY_MS;
  const endTime = end.getTime();
  let sessions = 0;
  while (cursor <= endTime) {
    if (isUsEquityTradingSession(new Date(cursor))) sessions += 1;
    cursor += DAY_MS;
  }
  return sessions;
}
