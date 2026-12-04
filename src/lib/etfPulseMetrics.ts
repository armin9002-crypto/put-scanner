import type { ChartPoint } from './chartHistory';
import type { ETFInfo } from './types';
import type { MarketDateInput } from './usMarketCalendar.ts';
import { buildCanonicalYtdView } from '../../shared/ytdBaseline.js';
import {
  UNDERLYING_TECHNICAL_CONFIG,
  assessUnderlyingTechnicalMetrics,
  type UnderlyingMaStack,
  type UnderlyingTechnicalAssessment,
  type UnderlyingTechnicalMetrics,
  type UnderlyingTechnicalState,
} from './underlyingTechnical.ts';

export type EtfPulseTrend = 'Strong Uptrend' | 'Uptrend' | 'Weakening' | 'Downtrend' | 'Neutral';

export interface EtfPulseRow {
  ticker: string;
  name: string;
  type: ETFInfo['type'];
  leverage: string;
  underlying: string;
  price: number | null;
  returns: {
    oneDay: number | null;
    fiveDay: number | null;
    thirtyDay: number | null;
    threeMonth: number | null;
    sixMonth: number | null;
    yearToDate: number | null;
    oneYear: number | null;
  };
  rsi14: number | null;
  rsi14Change5: number | null;
  realizedVolatility20: number | null;
  realizedVolatility60: number | null;
  realizedVolatilityAcceleration: number | null;
  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  distance20: number | null;
  distance50: number | null;
  distance200: number | null;
  sma20Slope5: number | null;
  sma50Slope10: number | null;
  sma200Slope20: number | null;
  persistenceAbove50: number | null;
  persistenceAbove200: number | null;
  recoveryFromLow20: number | null;
  high52Week: number | null;
  low52Week: number | null;
  percentOf52WeekHigh: number | null;
  position52Week: number | null;
  drawdown52Week: number | null;
  recentDrawdown30: number | null;
  technicalAssessment: UnderlyingTechnicalAssessment;
  trend: EtfPulseTrend;
  isOversold: boolean;
  isOverbought: boolean;
  error?: string;
  /** Optional transient authority fields used by Recommendations; row math is unchanged. */
  evidenceFreshness?: 'current' | 'cached-current' | 'retained-stale' | 'unavailable';
  observedAt?: number | null;
  evidenceSource?: string;
  retentionReason?: string | null;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function cleanPoints(points: ChartPoint[], asOfTimestamp?: number): ChartPoint[] {
  return points
    .filter(point => finite(point.price) != null && (!Number.isFinite(asOfTimestamp) || point.timestamp <= (asOfTimestamp as number)))
    .sort((a, b) => a.timestamp - b.timestamp);
}

function safeRatio(numerator: number | null, denominator: number | null): number | null {
  if (numerator == null || denominator == null || denominator <= 0) return null;
  const value = numerator / denominator;
  return Number.isFinite(value) ? value : null;
}

function calculateReturn(clean: ChartPoint[], lookbackTradingDays: number): number | null {
  const latest = clean[clean.length - 1]?.price;
  const prior = clean[clean.length - 1 - lookbackTradingDays]?.price;
  const ratio = safeRatio(finite(latest), finite(prior));
  return ratio == null ? null : ratio - 1;
}

export function calculateYtdReturn(points: ChartPoint[], asOf: MarketDateInput = new Date()): number | null {
  const { baseline, points: yearPoints } = buildCanonicalYtdView(points, asOf);
  const ratio = safeRatio(finite(yearPoints[yearPoints.length - 1]?.price), finite(baseline?.price));
  return ratio == null ? null : ratio - 1;
}

function averagePriceWindow(clean: ChartPoint[], period: number, end: number): number {
  // Keep the original summation order for exact comparisons near a moving-average boundary.
  let total = 0;
  for (let index = end - period; index < end; index += 1) total += clean[index].price;
  return total / period;
}

function calculateSma(clean: ChartPoint[], period: number, end = clean.length): number | null {
  if (end < period) return null;
  const value = averagePriceWindow(clean, period, end);
  return Number.isFinite(value) ? value : null;
}

function calculateSmaSlope(clean: ChartPoint[], period: number, observationLookback: number, current: number | null): number | null {
  const prior = calculateSma(clean, period, clean.length - observationLookback);
  const ratio = safeRatio(current, prior);
  return ratio == null ? null : ratio - 1;
}

function calculatePersistenceAboveSma(clean: ChartPoint[], period: number, observations: number): number | null {
  if (observations <= 0 || clean.length < period + observations - 1) return null;
  let above = 0;
  for (let index = clean.length - observations; index < clean.length; index += 1) {
    const movingAverage = averagePriceWindow(clean, period, index + 1);
    if (clean[index].price >= movingAverage) above += 1;
  }
  return above / observations;
}

function calculateRealizedVolatility(clean: ChartPoint[], period: number): number | null {
  if (clean.length < period + 1) return null;
  const slice = clean.slice(-(period + 1));
  const returns: number[] = [];
  for (let index = 1; index < slice.length; index += 1) {
    const ratio = safeRatio(slice[index].price, slice[index - 1].price);
    if (ratio == null) return null;
    returns.push(ratio - 1);
  }
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / returns.length;
  const realizedVolatility = Math.sqrt(variance) * Math.sqrt(UNDERLYING_TECHNICAL_CONFIG.lookbacks.annualTradingObservations);
  return Number.isFinite(realizedVolatility) ? realizedVolatility : null;
}

function calculateRsi14(clean: ChartPoint[], end = clean.length): number | null {
  const period = UNDERLYING_TECHNICAL_CONFIG.lookbacks.rsi;
  if (end < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let index = end - period; index < end; index += 1) {
    const change = clean[index].price - clean[index - 1].price;
    if (change >= 0) gains += change;
    else losses += Math.abs(change);
  }
  const averageGain = gains / period;
  const averageLoss = losses / period;
  if (averageLoss === 0) return averageGain === 0 ? 50 : 100;
  const rs = averageGain / averageLoss;
  const rsi = 100 - (100 / (1 + rs));
  return Number.isFinite(rsi) ? rsi : null;
}

function calculateRsiChange(clean: ChartPoint[], observationLookback: number, current: number | null): number | null {
  const prior = calculateRsi14(clean, clean.length - observationLookback);
  return current == null || prior == null ? null : current - prior;
}

function calculate52WeekRange(clean: ChartPoint[]): { high52Week: number | null; low52Week: number | null } {
  let high = -Infinity;
  let low = Infinity;
  const start = Math.max(0, clean.length - UNDERLYING_TECHNICAL_CONFIG.lookbacks.year);
  for (let index = start; index < clean.length; index += 1) {
    const { price } = clean[index];
    high = Math.max(high, price);
    low = Math.min(low, price);
  }
  return { high52Week: finite(high), low52Week: finite(low) };
}

export function calculatePercentOf52WeekHigh(latest: number | null, high: number | null): number | null {
  return safeRatio(latest, high);
}

export function calculate52WeekPosition(latest: number | null, low: number | null, high: number | null): number | null {
  if (latest == null || low == null || high == null || high <= low) return null;
  const position = (latest - low) / (high - low);
  return Number.isFinite(position) ? Math.max(0, Math.min(1, position)) : null;
}

export function calculate52WeekDrawdown(latest: number | null, high: number | null): number | null {
  const percent = calculatePercentOf52WeekHigh(latest, high);
  return percent == null ? null : Math.min(0, percent - 1);
}

function calculateRecentDrawdown(clean: ChartPoint[], latest: number | null, period: number): number | null {
  if (latest == null || clean.length < period) return null;
  const recent = clean.slice(-period);
  const recentHigh = Math.max(...recent.map(point => point.price));
  const ratio = safeRatio(latest, Number.isFinite(recentHigh) ? recentHigh : null);
  return ratio == null ? null : Math.min(0, ratio - 1);
}

function calculateRecoveryFromLow(clean: ChartPoint[], latest: number | null, period: number): number | null {
  if (latest == null || clean.length < period) return null;
  const recentLow = Math.min(...clean.slice(-period).map(point => point.price));
  const ratio = safeRatio(latest, Number.isFinite(recentLow) ? recentLow : null);
  return ratio == null ? null : Math.max(0, ratio - 1);
}

function movingAverageStack(sma20: number | null, sma50: number | null, sma200: number | null): UnderlyingMaStack {
  if (sma20 == null || sma50 == null || sma200 == null) return 'UNAVAILABLE';
  if (sma20 > sma50 && sma50 > sma200) return 'BULLISH';
  if (sma20 < sma50 && sma50 < sma200) return 'BEARISH';
  return 'MIXED';
}

export function technicalStateToTrend(state: UnderlyingTechnicalState): EtfPulseTrend {
  if (state === 'STRONG_TREND' || state === 'EXTENDED') return 'Strong Uptrend';
  if (state === 'CONSTRUCTIVE_PULLBACK' || state === 'RECOVERY_RECLAIM') return 'Uptrend';
  if (state === 'OVERSOLD_INTACT' || state === 'TRANSITION_DETERIORATING') return 'Weakening';
  if (state === 'BROKEN_TREND') return 'Downtrend';
  return 'Neutral';
}

type AssessmentDerivedRowField =
  | 'rsi14Change5'
  | 'realizedVolatility60'
  | 'realizedVolatilityAcceleration'
  | 'sma20Slope5'
  | 'sma50Slope10'
  | 'sma200Slope20'
  | 'persistenceAbove50'
  | 'persistenceAbove200'
  | 'recoveryFromLow20'
  | 'technicalAssessment'
  | 'trend'
  | 'isOversold'
  | 'isOverbought';

export type EtfPulseAssessmentSourceRow = Omit<EtfPulseRow, AssessmentDerivedRowField>
  & Partial<Pick<EtfPulseRow, AssessmentDerivedRowField>>;

export function withEtfPulseTechnicalAssessment(row: EtfPulseAssessmentSourceRow): EtfPulseRow {
  const normalized = {
    rsi14Change5: finite(row.rsi14Change5),
    realizedVolatility60: finite(row.realizedVolatility60),
    realizedVolatilityAcceleration: finite(row.realizedVolatilityAcceleration),
    sma20Slope5: finite(row.sma20Slope5),
    sma50Slope10: finite(row.sma50Slope10),
    sma200Slope20: finite(row.sma200Slope20),
    persistenceAbove50: finite(row.persistenceAbove50),
    persistenceAbove200: finite(row.persistenceAbove200),
    recoveryFromLow20: finite(row.recoveryFromLow20),
  };
  const metrics: UnderlyingTechnicalMetrics = {
    latest: finite(row.price),
    returns: {
      oneDay: finite(row.returns.oneDay),
      fiveDay: finite(row.returns.fiveDay),
      thirtyDay: finite(row.returns.thirtyDay),
      threeMonth: finite(row.returns.threeMonth),
      sixMonth: finite(row.returns.sixMonth),
      oneYear: finite(row.returns.oneYear),
    },
    rsi14: finite(row.rsi14),
    rsi14Change5: normalized.rsi14Change5,
    realizedVolatility20: finite(row.realizedVolatility20),
    realizedVolatility60: normalized.realizedVolatility60,
    realizedVolatilityAcceleration: normalized.realizedVolatilityAcceleration,
    sma20: finite(row.sma20),
    sma50: finite(row.sma50),
    sma200: finite(row.sma200),
    distance20: finite(row.distance20),
    distance50: finite(row.distance50),
    distance200: finite(row.distance200),
    sma20Slope5: normalized.sma20Slope5,
    sma50Slope10: normalized.sma50Slope10,
    sma200Slope20: normalized.sma200Slope20,
    persistenceAbove50: normalized.persistenceAbove50,
    persistenceAbove200: normalized.persistenceAbove200,
    maStack: movingAverageStack(finite(row.sma20), finite(row.sma50), finite(row.sma200)),
    recentDrawdown30: finite(row.recentDrawdown30),
    recoveryFromLow20: normalized.recoveryFromLow20,
    percentOf52WeekHigh: finite(row.percentOf52WeekHigh),
    position52Week: finite(row.position52Week),
    drawdown52Week: finite(row.drawdown52Week),
  };
  const technicalAssessment = assessUnderlyingTechnicalMetrics(metrics);
  return {
    ...row,
    ...normalized,
    technicalAssessment,
    trend: technicalStateToTrend(technicalAssessment.state),
    isOversold: metrics.rsi14 != null && metrics.rsi14 < UNDERLYING_TECHNICAL_CONFIG.momentum.oversoldRsi,
    isOverbought: metrics.rsi14 != null && metrics.rsi14 > UNDERLYING_TECHNICAL_CONFIG.extension.overboughtRsi,
  };
}

export function buildEtfPulseRow(etf: ETFInfo, points: ChartPoint[], latestPrice?: number | null, asOfTimestamp?: number): EtfPulseRow {
  const clean = cleanPoints(points, asOfTimestamp);
  const latestClose = finite(clean[clean.length - 1]?.price);
  const latest = Number.isFinite(asOfTimestamp) ? latestClose : finite(latestPrice) ?? latestClose;
  const sma20 = calculateSma(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma20);
  const sma50 = calculateSma(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma50);
  const sma200 = calculateSma(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma200);
  const { high52Week, low52Week } = calculate52WeekRange(clean);
  const distance20 = latest != null && sma20 != null ? latest / sma20 - 1 : null;
  const distance50 = latest != null && sma50 != null ? latest / sma50 - 1 : null;
  const distance200 = latest != null && sma200 != null ? latest / sma200 - 1 : null;
  const thirtyDay = calculateReturn(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.thirtyDayReturn);
  const rsi14 = calculateRsi14(clean);
  const realizedVolatility20 = calculateRealizedVolatility(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.realizedVolatility20);
  const realizedVolatility60 = calculateRealizedVolatility(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.realizedVolatility60);
  const volatilityRatio = safeRatio(realizedVolatility20, realizedVolatility60);

  return withEtfPulseTechnicalAssessment({
    ticker: etf.ticker,
    name: etf.name,
    type: etf.type,
    leverage: etf.leverage,
    underlying: etf.underlying,
    price: latest,
    returns: {
      oneDay: calculateReturn(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.oneDayReturn),
      fiveDay: calculateReturn(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.fiveDayReturn),
      thirtyDay,
      threeMonth: calculateReturn(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.threeMonthReturn),
      sixMonth: calculateReturn(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sixMonthReturn),
      yearToDate: calculateYtdReturn(clean, asOfTimestamp ?? new Date()),
      oneYear: calculateReturn(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.oneYearReturn),
    },
    rsi14,
    rsi14Change5: calculateRsiChange(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.rsiChange, rsi14),
    realizedVolatility20,
    realizedVolatility60,
    realizedVolatilityAcceleration: volatilityRatio,
    sma20,
    sma50,
    sma200,
    distance20,
    distance50,
    distance200,
    sma20Slope5: calculateSmaSlope(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma20, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma20Slope, sma20),
    sma50Slope10: calculateSmaSlope(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma50, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma50Slope, sma50),
    sma200Slope20: calculateSmaSlope(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma200, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma200Slope, sma200),
    persistenceAbove50: calculatePersistenceAboveSma(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma50, UNDERLYING_TECHNICAL_CONFIG.lookbacks.persistence),
    persistenceAbove200: calculatePersistenceAboveSma(clean, UNDERLYING_TECHNICAL_CONFIG.lookbacks.sma200, UNDERLYING_TECHNICAL_CONFIG.lookbacks.persistence),
    high52Week,
    low52Week,
    percentOf52WeekHigh: calculatePercentOf52WeekHigh(latest, high52Week),
    position52Week: calculate52WeekPosition(latest, low52Week, high52Week),
    drawdown52Week: calculate52WeekDrawdown(latest, high52Week),
    recentDrawdown30: calculateRecentDrawdown(clean, latest, UNDERLYING_TECHNICAL_CONFIG.lookbacks.recentDrawdown),
    recoveryFromLow20: calculateRecoveryFromLow(clean, latest, UNDERLYING_TECHNICAL_CONFIG.lookbacks.recoveryLow),
  });
}
