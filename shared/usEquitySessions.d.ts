export const US_EQUITY_EXCEPTIONAL_FULL_DAY_CLOSURES_V1: ReadonlySet<string>;
export function usEquityMarketHolidayDates(year: number): Set<string>;
export function isUsEquityExceptionalFullDayClosure(value: string | Date): boolean;
export function isUsEquityMarketHoliday(value: string | Date): boolean;
export function isUsEquityTradingSession(value: string | Date): boolean;
export function usEquitySessionOnOrBefore(date: string): string | null;
export function coversUsEquitySessions(sessions: ReadonlySet<string>, from: string, through: string): boolean;
export function elapsedUsEquityTradingSessions(from: string | Date, to: string | Date): number;
