const DAY_MS = 86_400_000;
const holidayCache = new Map();

/**
 * Versioned, static full-day U.S. equity closures that are not recurring
 * holidays. This intentionally excludes early closes and venue-specific
 * outages. Trading-session age/freshness uses this set; calendar-day DTE does not.
 */
export const US_EQUITY_EXCEPTIONAL_FULL_DAY_CLOSURES_V1 = new Set([
  '2004-06-11', // National day of mourning for President Ronald Reagan.
  '2012-10-29', // Hurricane Sandy.
  '2012-10-30', // Hurricane Sandy.
  '2018-12-05', // National day of mourning for President George H.W. Bush.
  '2025-01-09', // National day of mourning for President Jimmy Carter.
]);

function isoDate(year, month, day) {
  return `${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`;
}

function dateFromIso(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T12:00:00Z`);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  return dateKey(date) === value ? date : null;
}

function dateKey(date) {
  return date.toISOString().slice(0, 10);
}

function observedFixedHoliday(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  const weekday = date.getUTCDay();
  if (weekday === 6) date.setUTCDate(date.getUTCDate() - 1);
  else if (weekday === 0) date.setUTCDate(date.getUTCDate() + 1);
  return dateKey(date);
}

function nthWeekday(year, month, weekday, occurrence) {
  const first = new Date(Date.UTC(year, month - 1, 1, 12));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return isoDate(year, month, 1 + offset + (occurrence - 1) * 7);
}

function lastWeekday(year, month, weekday) {
  const last = new Date(Date.UTC(year, month, 0, 12));
  const offset = (last.getUTCDay() - weekday + 7) % 7;
  last.setUTCDate(last.getUTCDate() - offset);
  return dateKey(last);
}

function easterSunday(year) {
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

function goodFriday(year) {
  const easter = easterSunday(year);
  easter.setUTCDate(easter.getUTCDate() - 2);
  return dateKey(easter);
}

/** Observed U.S. equity-market closure dates. Early closes are intentionally not included. */
export function usEquityMarketHolidayDates(year) {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const holidays = new Set([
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

export function isUsEquityExceptionalFullDayClosure(value) {
  const date = typeof value === 'string' ? dateFromIso(value) : value;
  return date ? US_EQUITY_EXCEPTIONAL_FULL_DAY_CLOSURES_V1.has(dateKey(date)) : false;
}

export function isUsEquityMarketHoliday(value) {
  const date = typeof value === 'string' ? dateFromIso(value) : value;
  if (!date) return false;
  const year = date.getUTCFullYear();
  // Include adjacent years because observed New Year's dates can cross the year boundary.
  return [year - 1, year, year + 1].some(candidate => usEquityMarketHolidayDates(candidate).has(dateKey(date)));
}

export function isUsEquityTradingSession(value) {
  const date = typeof value === 'string' ? dateFromIso(value) : value;
  if (!date) return false;
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !isUsEquityMarketHoliday(date);
}

export function usEquitySessionOnOrBefore(date) {
  const cursor = dateFromIso(date);
  if (!cursor) return null;
  while (!isUsEquityTradingSession(cursor)) cursor.setUTCDate(cursor.getUTCDate() - 1);
  return dateKey(cursor);
}

/** A missing expected daily observation makes provider event silence inconclusive. */
export function coversUsEquitySessions(sessions, from, through) {
  const cursor = dateFromIso(from);
  const end = dateFromIso(through);
  if (!cursor || !end || cursor > end || end.getTime() - cursor.getTime() > 36600 * DAY_MS) return false;
  for (; cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    if (isUsEquityTradingSession(cursor) && !sessions.has(dateKey(cursor))) return false;
  }
  return true;
}

export function elapsedUsEquityTradingSessions(from, to) {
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
