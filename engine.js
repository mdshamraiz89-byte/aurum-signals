/**
 * Aurum Signals v5 — Pro Multi-Timeframe, Historical Trend & Structure Engine
 * Designed for BTC, Gold (XAU/USD), Forex (EUR/USD, GBP/USD, AUD/USD), and Crypto.
 *
 * Includes:
 *  - EMA Ribbon (9, 21, 50, 200)
 *  - Bollinger Bands (20, 2) + Squeeze detection
 *  - Wilder RSI (14) + Stochastic RSI (14, 14, 3)
 *  - MACD (12, 26, 9)
 *  - Wilder ADX (14) + +DI / -DI (chop vs trend strength filter)
 *  - ATR (14) dynamic volatility levels (Entry, SL, TP1, TP2, TP3)
 *  - Historical Market Structure (Swing Highs/Lows, HH/HL, LH/LL, BOS, CHoCH)
 *  - Clustered Historical Support & Resistance Zones + Period High/Low context
 *  - On-device Historical Similar-Setup Backtest (no look-ahead bias)
 *  - Multi-Timeframe Trend Filter (1H / 4H / 1D / 1W context)
 */
(function (global) {
  'use strict';

  function roundPrice(val, decimals = 2) {
    if (!Number.isFinite(val)) return 0;
    const factor = Math.pow(10, decimals);
    return Math.round(val * factor) / factor;
  }

  function calcEMA(values, period) {
    const out = new Array(values.length).fill(null);
    if (!values || values.length < period || period < 1) return out;
    let sum = 0;
    for (let i = 0; i < period; i++) sum += values[i];
    let ema = sum / period;
    out[period - 1] = ema;
    const k = 2 / (period + 1);
    for (let i = period; i < values.length; i++) {
      ema = values[i] * k + ema * (1 - k);
      out[i] = ema;
    }
    return out;
  }

  function calcSMA(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function calcBollinger(values, period = 20, mult = 2) {
    const mid = calcSMA(values, period);
    const upper = new Array(values.length).fill(null);
    const lower = new Array(values.length).fill(null);
    const widthPct = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i++) {
      const m = mid[i];
      let sq = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const d = values[j] - m;
        sq += d * d;
      }
      const sd = Math.sqrt(sq / period);
      upper[i] = m + mult * sd;
      lower[i] = m - mult * sd;
      widthPct[i] = m > 0 ? ((upper[i] - lower[i]) / m) * 100 : 0;
    }
    return { upper, mid, lower, widthPct };
  }

  function calcRSI(values, period = 14) {
    const out = new Array(values.length).fill(null);
    if (values.length <= period) return out;
    let gainSum = 0;
    let lossSum = 0;
    for (let i = 1; i <= period; i++) {
      const diff = values[i] - values[i - 1];
      if (diff >= 0) gainSum += diff;
      else lossSum += Math.abs(diff);
    }
    let avgGain = gainSum / period;
    let avgLoss = lossSum / period;
    out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

    for (let i = period + 1; i < values.length; i++) {
      const diff = values[i] - values[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
    return out;
  }

  function calcStochRSI(rsiSeries, stochPeriod = 14, smoothK = 3) {
    const raw = new Array(rsiSeries.length).fill(null);
    for (let i = stochPeriod; i < rsiSeries.length; i++) {
      let minR = Infinity;
      let maxR = -Infinity;
      let valid = true;
      for (let j = i - stochPeriod + 1; j <= i; j++) {
        const v = rsiSeries[j];
        if (v === null) { valid = false; break; }
        if (v < minR) minR = v;
        if (v > maxR) maxR = v;
      }
      if (!valid) continue;
      raw[i] = maxR === minR ? 50 : ((rsiSeries[i] - minR) / (maxR - minR)) * 100;
    }
    const k = new Array(raw.length).fill(null);
    for (let i = 0; i < raw.length; i++) {
      if (i < smoothK - 1) continue;
      let sum = 0;
      let ok = true;
      for (let j = i - smoothK + 1; j <= i; j++) {
        if (raw[j] === null) { ok = false; break; }
        sum += raw[j];
      }
      if (ok) k[i] = sum / smoothK;
    }
    return k;
  }

  function calcMACD(values, fast = 12, slow = 26, signalPeriod = 9) {
    const emaFast = calcEMA(values, fast);
    const emaSlow = calcEMA(values, slow);
    const macdLine = values.map((_, i) =>
      emaFast[i] !== null && emaSlow[i] !== null ? emaFast[i] - emaSlow[i] : null
    );
    const validStart = macdLine.findIndex((v) => v !== null);
    const signalLine = new Array(values.length).fill(null);
    const histogram = new Array(values.length).fill(null);
    if (validStart !== -1) {
      const sigSlice = calcEMA(macdLine.slice(validStart), signalPeriod);
      for (let i = 0; i < sigSlice.length; i++) {
        const idx = validStart + i;
        signalLine[idx] = sigSlice[i];
        if (macdLine[idx] !== null && sigSlice[i] !== null) {
          histogram[idx] = macdLine[idx] - sigSlice[i];
        }
      }
    }
    return { macdLine, signalLine, histogram };
  }

  function calcATR(candles, period = 14) {
    const out = new Array(candles.length).fill(null);
    if (candles.length <= period) return out;
    const tr = [candles[0].high - candles[0].low];
    for (let i = 1; i < candles.length; i++) {
      const h = candles[i].high;
      const l = candles[i].low;
      const pc = candles[i - 1].close;
      tr.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
    let sum = 0;
    for (let i = 1; i <= period; i++) sum += tr[i];
    let atr = sum / period;
    out[period] = atr;
    for (let i = period + 1; i < candles.length; i++) {
      atr = (atr * (period - 1) + tr[i]) / period;
      out[i] = atr;
    }
    return out;
  }

  function calcADX(candles, period = 14) {
    const n = candles.length;
    const adx = new Array(n).fill(null);
    const plusDI = new Array(n).fill(null);
    const minusDI = new Array(n).fill(null);
    if (n <= period * 2) return { adx, plusDI, minusDI };

    const tr = [0];
    const pDM = [0];
    const mDM = [0];
    for (let i = 1; i < n; i++) {
      const up = candles[i].high - candles[i - 1].high;
      const dn = candles[i - 1].low - candles[i].low;
      pDM.push(up > dn && up > 0 ? up : 0);
      mDM.push(dn > up && dn > 0 ? dn : 0);
      tr.push(Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - candles[i - 1].close),
        Math.abs(candles[i].low - candles[i - 1].close)
      ));
    }

    let sTR = 0, sPDM = 0, sMDM = 0;
    for (let i = 1; i <= period; i++) {
      sTR += tr[i]; sPDM += pDM[i]; sMDM += mDM[i];
    }
    const dxArr = [];
    for (let i = period; i < n; i++) {
      if (i > period) {
        sTR = sTR - sTR / period + tr[i];
        sPDM = sPDM - sPDM / period + pDM[i];
        sMDM = sMDM - sMDM / period + mDM[i];
      }
      const pdi = sTR > 0 ? (sPDM / sTR) * 100 : 0;
      const mdi = sTR > 0 ? (sMDM / sTR) * 100 : 0;
      plusDI[i] = pdi;
      minusDI[i] = mdi;
      const dx = pdi + mdi > 0 ? (Math.abs(pdi - mdi) / (pdi + mdi)) * 100 : 0;
      dxArr.push({ idx: i, dx });
    }

    if (dxArr.length >= period) {
      let curAdx = dxArr.slice(0, period).reduce((a, b) => a + b.dx, 0) / period;
      adx[dxArr[period - 1].idx] = curAdx;
      for (let i = period; i < dxArr.length; i++) {
        curAdx = (curAdx * (period - 1) + dxArr[i].dx) / period;
        adx[dxArr[i].idx] = curAdx;
      }
    }
    return { adx, plusDI, minusDI };
  }

  function clusterLevels(prices, tolerancePct = 0.008) {
    if (!prices.length) return [];
    const sorted = [...prices].sort((a, b) => a - b);
    const clusters = [];
    for (const p of sorted) {
      const existing = clusters.find((c) => Math.abs(c.price - p) / c.price <= tolerancePct);
      if (existing) {
        existing.sum += p;
        existing.count += 1;
        existing.price = existing.sum / existing.count;
      } else {
        clusters.push({ sum: p, count: 1, price: p });
      }
    }
    return clusters
      .sort((a, b) => b.count - a.count)
      .map((c) => ({ price: c.price, touches: c.count }));
  }

  function analyzeMarketStructure(candles, decimals = 2) {
    const n = candles.length;
    const w = 3; // fractal pivot window
    const pivotHighs = [];
    const pivotLows = [];

    for (let i = w; i < n - w; i++) {
      let isHigh = true;
      let isLow = true;
      for (let j = i - w; j <= i + w; j++) {
        if (j === i) continue;
        if (candles[j].high >= candles[i].high) isHigh = false;
        if (candles[j].low <= candles[i].low) isLow = false;
      }
      if (isHigh) pivotHighs.push({ idx: i, price: candles[i].high, time: candles[i].time });
      if (isLow) pivotLows.push({ idx: i, price: candles[i].low, time: candles[i].time });
    }

    const lastClose = candles[n - 1].close;
    let windowHigh = -Infinity;
    let windowLow = Infinity;
    for (const c of candles) {
      if (c.high > windowHigh) windowHigh = c.high;
      if (c.low < windowLow) windowLow = c.low;
    }

    const distFromHighPct = windowHigh > 0 ? ((lastClose - windowHigh) / windowHigh) * 100 : 0;
    const distFromLowPct = windowLow > 0 ? ((lastClose - windowLow) / windowLow) * 100 : 0;
    const rangePos = windowHigh > windowLow ? ((lastClose - windowLow) / (windowHigh - windowLow)) * 100 : 50;

    // Classify sequence (last 2 pivot highs & lows)
    let trend = 'RANGE';
    let label = 'Range / Consolidation';
    let event = 'NONE';
    const ph1 = pivotHighs[pivotHighs.length - 1];
    const ph2 = pivotHighs[pivotHighs.length - 2];
    const pl1 = pivotLows[pivotLows.length - 1];
    const pl2 = pivotLows[pivotLows.length - 2];

    if (ph1 && ph2 && pl1 && pl2) {
      const hh = ph1.price > ph2.price;
      const hl = pl1.price > pl2.price;
      const lh = ph1.price < ph2.price;
      const ll = pl1.price < pl2.price;

      if (hh && hl) {
        trend = 'UPTREND';
        label = 'HH / HL Uptrend';
      } else if (lh && ll) {
        trend = 'DOWNTREND';
        label = 'LH / LL Downtrend';
      } else if (hh && ll) {
        trend = 'VOLATILE';
        label = 'Expansion / Volatile';
      } else {
        trend = 'RANGE';
        label = 'Tightening / Wedge';
      }

      // Detect Break of Structure (BOS) or Change of Character (CHoCH)
      if (lastClose > ph1.price) {
        event = trend === 'DOWNTREND' ? 'CHoCH BULL' : 'BOS BULL';
      } else if (lastClose < pl1.price) {
        event = trend === 'UPTREND' ? 'CHoCH BEAR' : 'BOS BEAR';
      }
    }

    // Cluster major historical S/R zones across all loaded bars
    const avgBarRange = (windowHigh - windowLow) / Math.max(1, lastClose);
    const tol = Math.max(0.004, Math.min(0.018, avgBarRange * 0.06));
    const resClusters = clusterLevels(pivotHighs.map((p) => p.price), tol)
      .filter((z) => z.price > lastClose * 1.001)
      .sort((a, b) => a.price - b.price)
      .slice(0, 3)
      .map((z) => ({ price: roundPrice(z.price, decimals), touches: z.touches, type: 'R' }));

    const supClusters = clusterLevels(pivotLows.map((p) => p.price), tol)
      .filter((z) => z.price < lastClose * 0.999)
      .sort((a, b) => b.price - a.price)
      .slice(0, 3)
      .map((z) => ({ price: roundPrice(z.price, decimals), touches: z.touches, type: 'S' }));

    // Recent swing bounds for tighter SL anchoring
    const recent = candles.slice(-14);
    const swingLow = Math.min(...recent.map((c) => c.low));
    const swingHigh = Math.max(...recent.map((c) => c.high));

    return {
      trend,
      label,
      event,
      windowHigh: roundPrice(windowHigh, decimals),
      windowLow: roundPrice(windowLow, decimals),
      distFromHighPct,
      distFromLowPct,
      rangePos,
      swingLow,
      swingHigh,
      supports: supClusters,
      resistances: resClusters,
      pivotCount: pivotHighs.length + pivotLows.length
    };
  }

  /**
   * Scans strictly historical bars (no look-ahead bias) for similar indicator setups
   * and measures empirical forward TP1 vs SL win rate.
   */
  function backtestSimilarSetups(candles, side, slMult, tp1Mult, pre) {
    const { ema9, ema21, ema50, rsi, macdHist, atr } = pre;
    const n = candles.length;
    const lookForward = 16;
    const curRSI = rsi[n - 1] ?? 50;
    const wantLong = side === 'LONG';
    const ratioTP = tp1Mult / Math.max(0.5, slMult);

    let matches = 0;
    let wins = 0;
    let losses = 0;
    let retSum = 0;

    for (let i = 52; i < n - lookForward - 1; i++) {
      if (ema9[i] === null || ema21[i] === null || ema50[i] === null || rsi[i] === null || macdHist[i] === null || !atr[i]) {
        continue;
      }
      const trendMatch = wantLong
        ? (ema9[i] > ema21[i] && ema21[i] >= ema50[i] * 0.998)
        : (ema9[i] < ema21[i] && ema21[i] <= ema50[i] * 1.002);
      if (!trendMatch) continue;

      const momMatch = wantLong ? macdHist[i] >= 0 : macdHist[i] <= 0;
      if (!momMatch) continue;

      // Avoid clustered adjacent bars (min 4-bar gap per setup)
      if (Math.abs(rsi[i] - curRSI) > 16) continue;

      const entry = candles[i].close;
      const risk = atr[i] * slMult;
      const sl = wantLong ? entry - risk : entry + risk;
      const tp = wantLong ? entry + risk * ratioTP : entry - risk * ratioTP;

      let outcome = 0; // 1 win, -1 loss, 0 timeout
      for (let j = i + 1; j <= i + lookForward; j++) {
        const bar = candles[j];
        if (wantLong) {
          if (bar.low <= sl) { outcome = -1; break; }
          if (bar.high >= tp) { outcome = 1; break; }
        } else {
          if (bar.high >= sl) { outcome = -1; break; }
          if (bar.low <= tp) { outcome = 1; break; }
        }
      }

      const fwdClose = candles[i + lookForward].close;
      const fwdRet = wantLong ? ((fwdClose - entry) / entry) * 100 : ((entry - fwdClose) / entry) * 100;
      matches++;
      retSum += fwdRet;
      if (outcome === 1) wins++;
      else if (outcome === -1) losses++;
      i += 3; // debounce overlapping setups
    }

    const resolved = wins + losses;
    const winRate = resolved > 0 ? Math.round((wins / resolved) * 100) : (matches > 0 ? 50 : null);
    const avgReturnPct = matches > 0 ? retSum / matches : 0;

    let verdict = 'INSUFFICIENT';
    if (resolved >= 4) {
      if (winRate >= 62) verdict = 'STRONG EDGE';
      else if (winRate >= 52) verdict = 'FAVORABLE';
      else if (winRate >= 42) verdict = 'MIXED';
      else verdict = 'LOW EDGE';
    } else if (matches > 0) {
      verdict = 'LOW SAMPLE';
    }

    return { matches, resolved, wins, losses, winRate, avgReturnPct, verdict };
  }

  function resampleCandles(candles, factor) {
    const out = [];
    if (!candles || candles.length < factor) return out;
    for (let i = 0; i + factor <= candles.length; i += factor) {
      const slice = candles.slice(i, i + factor);
      out.push({
        time: slice[0].time,
        open: slice[0].open,
        high: Math.max(...slice.map((c) => c.high)),
        low: Math.min(...slice.map((c) => c.low)),
        close: slice[slice.length - 1].close,
        volume: slice.reduce((a, c) => a + c.volume, 0)
      });
    }
    return out;
  }

  function analyzeHTF(candles, label) {
    if (!candles || candles.length < 22) {
      return { label, trend: 'NEUTRAL', strength: 0, rsi: 50, ema9: null, ema21: null, ema50: null };
    }
    const closes = candles.map((c) => c.close);
    const n = closes.length - 1;
    const e9 = calcEMA(closes, 9);
    const e21 = calcEMA(closes, 21);
    const e50 = closes.length >= 50 ? calcEMA(closes, 50) : calcEMA(closes, Math.min(closes.length - 1, 34));
    const rsi = calcRSI(closes, Math.min(14, closes.length - 2));

    const lastC = closes[n];
    const v9 = e9[n] ?? lastC;
    const v21 = e21[n] ?? lastC;
    const v50 = e50[n] ?? v21;
    const r = rsi[n] ?? 50;

    let pts = 0;
    if (v9 > v21) pts += 1; else if (v9 < v21) pts -= 1;
    if (v21 > v50) pts += 1; else if (v21 < v50) pts -= 1;
    if (lastC > v21) pts += 1; else if (lastC < v21) pts -= 1;
    if (r >= 55) pts += 0.5; else if (r <= 45) pts -= 0.5;

    const trend = pts >= 1.5 ? 'BULL' : pts <= -1.5 ? 'BEAR' : 'NEUTRAL';
    return {
      label,
      trend,
      strength: Math.round((Math.abs(pts) / 3.5) * 100),
      rsi: r,
      ema9: v9,
      ema21: v21,
      ema50: v50
    };
  }

  function analyze(candles, options = {}) {
    const {
      slMult = 1.5,
      tp1Mult = 2.25,
      tp2Mult = 3.75,
      minConfidence = 55,
      decimals = 2,
      timeframe = '15m',
      candles1h = null,
      candles4h = null,
      candles1d = null,
      mtfFilter = '1h_4h'
    } = options;

    if (!candles || candles.length < 55) return null;

    const closes = candles.map((c) => c.close);
    const volumes = candles.map((c) => c.volume);
    const n = candles.length - 1;
    const last = candles[n];
    const prev = candles[n - 1];

    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);
    const ema50 = calcEMA(closes, 50);
    const ema200 = closes.length >= 200 ? calcEMA(closes, 200) : new Array(closes.length).fill(null);
    const bb = calcBollinger(closes, 20, 2);
    const rsi = calcRSI(closes, 14);
    const stochRsi = calcStochRSI(rsi, 14, 3);
    const macd = calcMACD(closes, 12, 26, 9);
    const atr = calcATR(candles, 14);
    const adxObj = calcADX(candles, 14);
    const structure = analyzeMarketStructure(candles, decimals);

    const e9 = ema9[n];
    const e21 = ema21[n];
    const e50 = ema50[n];
    const e200 = ema200[n];
    const e9Prev = ema9[n - 1];
    const e21Prev = ema21[n - 1];
    const rsiNow = rsi[n] ?? 50;
    const rsiPrev = rsi[n - 1] ?? rsiNow;
    const stochNow = stochRsi[n] ?? 50;
    const macdNow = macd.macdLine[n];
    const sigNow = macd.signalLine[n];
    const histNow = macd.histogram[n];
    const histPrev = macd.histogram[n - 1];
    const atrNow = atr[n] || last.close * 0.005;
    const adxNow = adxObj.adx[n] ?? 20;
    const pdiNow = adxObj.plusDI[n] ?? 20;
    const mdiNow = adxObj.minusDI[n] ?? 20;
    const bbUp = bb.upper[n];
    const bbLo = bb.lower[n];
    const bbWidth = bb.widthPct[n] ?? 2;

    const avgVolSlice = volumes.slice(Math.max(0, n - 20), n);
    const avgVol = avgVolSlice.reduce((a, b) => a + b, 0) / Math.max(1, avgVolSlice.length);
    const volRatio = avgVol > 0 ? last.volume / avgVol : 1;

    let score = 0;
    const factors = [];

    // 1. EMA Ribbon (9/21/50)
    if (e9 > e21 && e21 > e50) {
      score += 22;
      if (e9Prev <= e21Prev) score += 5;
      factors.push({ label: 'EMA Stack (9/21/50)', value: 'Bullish', detail: e9Prev <= e21Prev ? 'Fresh 9/21 bull cross above EMA 50' : 'Aligned bullish ribbon', bias: 'bull' });
    } else if (e9 < e21 && e21 < e50) {
      score -= 22;
      if (e9Prev >= e21Prev) score -= 5;
      factors.push({ label: 'EMA Stack (9/21/50)', value: 'Bearish', detail: e9Prev >= e21Prev ? 'Fresh 9/21 bear cross below EMA 50' : 'Aligned bearish ribbon', bias: 'bear' });
    } else if (e9 > e21) {
      score += 9;
      factors.push({ label: 'EMA Stack (9/21/50)', value: 'Recovering', detail: 'Short EMA turning up above EMA 21', bias: 'bull' });
    } else {
      score -= 9;
      factors.push({ label: 'EMA Stack (9/21/50)', value: 'Weakening', detail: 'Short EMA slipping under EMA 21', bias: 'bear' });
    }

    // 2. Macro EMA 200 (institutional trend line on TradingView)
    if (e200 !== null) {
      const above200 = last.close >= e200;
      score += above200 ? 12 : -12;
      const pct200 = ((last.close - e200) / e200) * 100;
      factors.push({
        label: 'EMA 200 (Macro)',
        value: `${above200 ? '+' : ''}${pct200.toFixed(1)}%`,
        detail: above200 ? 'Trading above institutional EMA 200 support' : 'Trading below institutional EMA 200 resistance',
        bias: above200 ? 'bull' : 'bear'
      });
    }

    // 3. Historical Market Structure (HH/HL, LH/LL, BOS, CHoCH)
    if (structure.trend === 'UPTREND') {
      score += 14;
    } else if (structure.trend === 'DOWNTREND') {
      score -= 14;
    }
    if (structure.event === 'BOS BULL' || structure.event === 'CHoCH BULL') score += 8;
    else if (structure.event === 'BOS BEAR' || structure.event === 'CHoCH BEAR') score -= 8;
    factors.push({
      label: 'Market Structure',
      value: structure.event !== 'NONE' ? structure.event : structure.trend,
      detail: `${structure.label} · ${structure.pivotCount} swings scanned`,
      bias: structure.trend === 'UPTREND' || structure.event.includes('BULL') ? 'bull' : structure.trend === 'DOWNTREND' || structure.event.includes('BEAR') ? 'bear' : 'neutral'
    });

    // 4. RSI (14) + StochRSI timing
    if (rsiNow <= 32) {
      score += 16;
      factors.push({ label: 'RSI / StochRSI', value: `${rsiNow.toFixed(0)} / ${stochNow.toFixed(0)}`, detail: 'Oversold — mean-reversion bounce setup', bias: 'bull' });
    } else if (rsiNow >= 68) {
      score -= 16;
      factors.push({ label: 'RSI / StochRSI', value: `${rsiNow.toFixed(0)} / ${stochNow.toFixed(0)}`, detail: 'Overbought — pullback risk elevated', bias: 'bear' });
    } else if (rsiNow > 52 && rsiNow >= rsiPrev) {
      score += 10;
      factors.push({ label: 'RSI / StochRSI', value: `${rsiNow.toFixed(0)} / ${stochNow.toFixed(0)}`, detail: 'Bullish momentum expanding cleanly', bias: 'bull' });
    } else if (rsiNow < 48 && rsiNow <= rsiPrev) {
      score -= 10;
      factors.push({ label: 'RSI / StochRSI', value: `${rsiNow.toFixed(0)} / ${stochNow.toFixed(0)}`, detail: 'Bearish momentum pressing lower', bias: 'bear' });
    } else {
      factors.push({ label: 'RSI / StochRSI', value: `${rsiNow.toFixed(0)} / ${stochNow.toFixed(0)}`, detail: 'Neutral momentum zone', bias: 'neutral' });
    }

    // 5. MACD (12/26/9)
    if (histNow !== null && histPrev !== null) {
      if (histNow > 0 && histPrev <= 0) {
        score += 18;
        factors.push({ label: 'MACD (12/26/9)', value: 'Bull Cross', detail: 'Fresh upward crossover', bias: 'bull' });
      } else if (histNow < 0 && histPrev >= 0) {
        score -= 18;
        factors.push({ label: 'MACD (12/26/9)', value: 'Bear Cross', detail: 'Fresh downward crossover', bias: 'bear' });
      } else if (histNow > 0 && histNow >= histPrev) {
        score += 11;
        factors.push({ label: 'MACD (12/26/9)', value: 'Rising +', detail: 'Bullish histogram accelerating', bias: 'bull' });
      } else if (histNow < 0 && histNow <= histPrev) {
        score -= 11;
        factors.push({ label: 'MACD (12/26/9)', value: 'Falling −', detail: 'Bearish histogram accelerating', bias: 'bear' });
      } else {
        factors.push({ label: 'MACD (12/26/9)', value: histNow > 0 ? 'Cooling +' : 'Cooling −', detail: 'Momentum slowing near pivot', bias: 'neutral' });
      }
    }

    // 6. ADX (14) Trend Strength & Chop Filter
    const adxRegime = adxNow >= 28 ? 'Strong Trend' : adxNow >= 20 ? 'Trending' : 'Weak / Chop';
    if (adxNow >= 22) {
      score += pdiNow > mdiNow ? 10 : -10;
      factors.push({ label: 'ADX (14) Strength', value: `${adxNow.toFixed(0)} · ${adxRegime}`, detail: `+DI ${pdiNow.toFixed(0)} vs −DI ${mdiNow.toFixed(0)}`, bias: pdiNow > mdiNow ? 'bull' : 'bear' });
    } else {
      // Dampen weak sideways signals slightly
      score = Math.round(score * 0.82);
      factors.push({ label: 'ADX (14) Strength', value: `${adxNow.toFixed(0)} · Chop`, detail: 'Low trend strength — signals tempered', bias: 'neutral' });
    }

    // 7. Bollinger Bands (20, 2) position
    if (bbUp !== null && bbLo !== null) {
      if (last.close <= bbLo * 1.001) {
        score += 6;
        factors.push({ label: 'Bollinger (20,2)', value: 'Lower Band', detail: `Price testing lower volatility band (W ${bbWidth.toFixed(1)}%)`, bias: 'bull' });
      } else if (last.close >= bbUp * 0.999) {
        score -= 6;
        factors.push({ label: 'Bollinger (20,2)', value: 'Upper Band', detail: `Price stretched at upper band (W ${bbWidth.toFixed(1)}%)`, bias: 'bear' });
      } else {
        factors.push({ label: 'Bollinger (20,2)', value: `W ${bbWidth.toFixed(1)}%`, detail: bbWidth < 2.2 ? 'Volatility squeeze — breakout brewing' : 'Normal range inside bands', bias: 'neutral' });
      }
    }

    // 8. Volume confirmation
    const bullBar = last.close >= last.open;
    if (volRatio >= 1.25) {
      score += bullBar ? 8 : -8;
      factors.push({ label: 'Volume Surge', value: `${volRatio.toFixed(2)}×`, detail: `Above 20-bar avg backing ${bullBar ? 'buyers' : 'sellers'}`, bias: bullBar ? 'bull' : 'bear' });
    }

    // Provisional side for Historical Similar-Setup Backtest
    const prelimSide = score >= 0 ? 'LONG' : 'SHORT';
    const backtest = backtestSimilarSetups(candles, prelimSide, slMult, tp1Mult, {
      ema9, ema21, ema50, rsi, macdHist: macd.histogram, atr
    });

    if (backtest.verdict === 'STRONG EDGE') score += prelimSide === 'LONG' ? 8 : -8;
    else if (backtest.verdict === 'LOW EDGE') score += prelimSide === 'LONG' ? -8 : 8;

    factors.push({
      label: 'Historical Edge',
      value: backtest.winRate !== null ? `${backtest.winRate}% (${backtest.resolved})` : 'Low sample',
      detail: backtest.resolved > 0
        ? `${backtest.wins}W / ${backtest.losses}L on prior similar ${timeframe} setups`
        : `${backtest.matches} similar bars in history`,
      bias: backtest.verdict === 'STRONG EDGE' || backtest.verdict === 'FAVORABLE'
        ? (prelimSide === 'LONG' ? 'bull' : 'bear')
        : 'neutral'
    });

    // 9. Higher-Timeframe (1H / 4H / 1D) Trend Filter
    const bars1h = candles1h && candles1h.length >= 22 ? candles1h : resampleCandles(candles, timeframe === '5m' ? 12 : 4);
    const bars4h = candles4h && candles4h.length >= 22 ? candles4h : resampleCandles(bars1h, 4);
    const htf1h = analyzeHTF(bars1h, '1H');
    const htf4h = analyzeHTF(bars4h, '4H');
    const htf1d = candles1d && candles1d.length >= 22 ? analyzeHTF(candles1d, '1D') : null;

    const clampedScore = Math.max(-100, Math.min(100, Math.round(score)));
    let confidence = Math.round(Math.min(97, Math.max(24, Math.abs(clampedScore) * 0.88 + 22)));
    const side = clampedScore >= 0 ? 'LONG' : 'SHORT';

    let rawAction = 'WAIT';
    if (clampedScore >= 50 && confidence >= minConfidence) rawAction = 'STRONG BUY';
    else if (clampedScore >= 20) rawAction = 'BUY';
    else if (clampedScore <= -50 && confidence >= minConfidence) rawAction = 'STRONG SELL';
    else if (clampedScore <= -20) rawAction = 'SELL';

    let action = rawAction;
    let mtfStatus = 'neutral';
    let mtfMessage = 'MTF filter off (active TF only)';
    const wantBull = side === 'LONG';
    const wantBear = side === 'SHORT';
    const skipMtfOnHigher = timeframe === '1d' || timeframe === '1w';

    if (skipMtfOnHigher) {
      mtfStatus = 'aligned';
      mtfMessage = `Macro ${timeframe.toUpperCase()} view — structure & history drive signal`;
    } else if (mtfFilter === '1h') {
      const blk = (wantBull && htf1h.trend === 'BEAR') || (wantBear && htf1h.trend === 'BULL');
      const aln = (wantBull && htf1h.trend === 'BULL') || (wantBear && htf1h.trend === 'BEAR');
      if (rawAction !== 'WAIT' && blk) {
        action = 'WAIT';
        mtfStatus = 'filtered';
        mtfMessage = `Entry blocked: ${timeframe} ${rawAction} fights 1H ${htf1h.trend}`;
      } else if (rawAction !== 'WAIT' && aln) {
        confidence = Math.min(98, confidence + 7);
        mtfStatus = 'aligned';
        mtfMessage = `Confirmed by 1H ${htf1h.trend} trend`;
      } else {
        mtfMessage = `1H trend is ${htf1h.trend}`;
      }
    } else if (mtfFilter === '1h_4h') {
      const h1Blk = (wantBull && htf1h.trend === 'BEAR') || (wantBear && htf1h.trend === 'BULL');
      const h4Blk = (wantBull && htf4h.trend === 'BEAR') || (wantBear && htf4h.trend === 'BULL');
      const h1Aln = (wantBull && htf1h.trend === 'BULL') || (wantBear && htf1h.trend === 'BEAR');
      const h4Aln = (wantBull && htf4h.trend === 'BULL') || (wantBear && htf4h.trend === 'BEAR');
      if (rawAction !== 'WAIT' && (h1Blk || h4Blk)) {
        const who = h1Blk && h4Blk ? '1H & 4H' : h4Blk ? '4H' : '1H';
        const dir = h4Blk ? htf4h.trend : htf1h.trend;
        action = 'WAIT';
        mtfStatus = 'filtered';
        mtfMessage = `Entry blocked: ${timeframe} ${rawAction} fights ${who} ${dir} trend`;
      } else if (rawAction !== 'WAIT' && h1Aln && h4Aln) {
        confidence = Math.min(98, confidence + 10);
        mtfStatus = 'aligned';
        mtfMessage = `High-conviction: ${timeframe} + 1H + 4H all ${wantBull ? 'BULLISH' : 'BEARISH'}`;
      } else if (rawAction !== 'WAIT' && (h1Aln || h4Aln)) {
        confidence = Math.min(96, confidence + 4);
        mtfStatus = 'aligned';
        mtfMessage = `Partial MTF match (1H ${htf1h.trend} · 4H ${htf4h.trend})`;
      } else {
        mtfMessage = `HTF filter active (1H ${htf1h.trend} · 4H ${htf4h.trend})`;
      }
    }

    const exitBias = htf1h.trend === 'BEAR' && htf4h.trend === 'BEAR'
      ? 'EXIT LONGS'
      : htf1h.trend === 'BULL' && htf4h.trend === 'BULL'
      ? 'EXIT SHORTS'
      : 'HOLD / TRAIL SL';

    // ATR + Swing-Structure-Aware Entry / SL / TP1 / TP2 / TP3
    const entry = roundPrice(last.close, decimals);
    const atrRisk = atrNow * slMult;
    let sl, tp1, tp2, tp3;
    if (side === 'LONG') {
      const structLow = structure.swingLow - atrNow * 0.25;
      const riskDist = Math.min(Math.max(entry - structLow, atrNow * 0.9), Math.max(atrRisk, atrNow * 1.15));
      sl = roundPrice(entry - riskDist, decimals);
      tp1 = roundPrice(entry + riskDist * (tp1Mult / slMult), decimals);
      tp2 = roundPrice(entry + riskDist * (tp2Mult / slMult), decimals);
      tp3 = roundPrice(entry + riskDist * ((tp2Mult + 1.5) / slMult), decimals);
    } else {
      const structHigh = structure.swingHigh + atrNow * 0.25;
      const riskDist = Math.min(Math.max(structHigh - entry, atrNow * 0.9), Math.max(atrRisk, atrNow * 1.15));
      sl = roundPrice(entry + riskDist, decimals);
      tp1 = roundPrice(Math.max(entry * 0.55, entry - riskDist * (tp1Mult / slMult)), decimals);
      tp2 = roundPrice(Math.max(entry * 0.40, entry - riskDist * (tp2Mult / slMult)), decimals);
      tp3 = roundPrice(Math.max(entry * 0.25, entry - riskDist * ((tp2Mult + 1.5) / slMult)), decimals);
    }

    const rUnit = Math.abs(entry - sl);
    return {
      timestamp: last.time,
      timeframe,
      price: entry,
      prevClose: prev.close,
      action,
      rawAction,
      side,
      score: clampedScore,
      confidence,
      entry,
      sl,
      tp1,
      tp2,
      tp3,
      rr1: rUnit > 0 ? Math.abs(tp1 - entry) / rUnit : 0,
      rr2: rUnit > 0 ? Math.abs(tp2 - entry) / rUnit : 0,
      rr3: rUnit > 0 ? Math.abs(tp3 - entry) / rUnit : 0,
      riskPct: entry > 0 ? (rUnit / entry) * 100 : 0,
      atr: atrNow,
      atrPct: entry > 0 ? (atrNow / entry) * 100 : 0,
      rsi: rsiNow,
      stochRsi: stochNow,
      adx: adxNow,
      adxRegime,
      plusDI: pdiNow,
      minusDI: mdiNow,
      ema9Value: e9,
      ema21Value: e21,
      ema50Value: e50,
      ema200Value: e200,
      macdValue: macdNow,
      macdSignal: sigNow,
      macdHist: histNow,
      volRatio,
      structure,
      backtest,
      factors,
      mtf: { h1: htf1h, h4: htf4h, d1: htf1d, status: mtfStatus, message: mtfMessage, exitBias },
      series: { ema9, ema21, ema50, ema200, bbUpper: bb.upper, bbMid: bb.mid, bbLower: bb.lower, rsi, stochRsi }
    };
  }

  global.SignalEngine = {
    calcEMA,
    calcSMA,
    calcBollinger,
    calcRSI,
    calcStochRSI,
    calcMACD,
    calcATR,
    calcADX,
    analyzeMarketStructure,
    backtestSimilarSetups,
    resampleCandles,
    analyzeHTF,
    analyze,
    roundPrice
  };
})(window);
