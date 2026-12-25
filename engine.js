/**
 * Aurum Signals — Multi-Indicator 15m Technical Engine
 * Computes EMA(9, 21, 50), Wilder RSI(14), MACD(12, 26, 9), ATR(14),
 * Volume confirmation, and pivot Support/Resistance levels to produce
 * structured Entry, TP1, TP2, and Stop-Loss (SL) signals.
 */
(function (global) {
  'use strict';

  function calcEMA(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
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
      const macdSlice = macdLine.slice(validStart);
      const sigSlice = calcEMA(macdSlice, signalPeriod);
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

  function calcSupportResistance(candles, lookback = 36) {
    const slice = candles.slice(-lookback);
    let support = Infinity;
    let resistance = -Infinity;
    for (const c of slice) {
      if (c.low < support) support = c.low;
      if (c.high > resistance) resistance = c.high;
    }
    // Refine recent swing high/low using last 12 bars
    const recent = candles.slice(-12);
    const swingLow = Math.min(...recent.map((c) => c.low));
    const swingHigh = Math.max(...recent.map((c) => c.high));
    return { support, resistance, swingLow, swingHigh };
  }

  function roundPrice(val, decimals) {
    const factor = Math.pow(10, decimals);
    return Math.round(val * factor) / factor;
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
    if (v9 > v21) pts += 1;
    else if (v9 < v21) pts -= 1;
    if (v21 > v50) pts += 1;
    else if (v21 < v50) pts -= 1;
    if (lastC > v21) pts += 1;
    else if (lastC < v21) pts -= 1;
    if (r >= 55) pts += 0.5;
    else if (r <= 45) pts -= 0.5;

    let trend = 'NEUTRAL';
    if (pts >= 1.5) trend = 'BULL';
    else if (pts <= -1.5) trend = 'BEAR';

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
      candles1h = null,
      candles4h = null,
      mtfFilter = '1h_4h' // 'off' | '1h' | '1h_4h'
    } = options;

    if (!candles || candles.length < 55) {
      return null;
    }

    const closes = candles.map((c) => c.close);
    const volumes = candles.map((c) => c.volume);
    const n = candles.length - 1;
    const last = candles[n];
    const prev = candles[n - 1];

    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);
    const ema50 = calcEMA(closes, 50);
    const rsi = calcRSI(closes, 14);
    const macd = calcMACD(closes, 12, 26, 9);
    const atr = calcATR(candles, 14);
    const levels = calcSupportResistance(candles, 40);

    const e9 = ema9[n];
    const e21 = ema21[n];
    const e50 = ema50[n];
    const e9Prev = ema9[n - 1];
    const e21Prev = ema21[n - 1];
    const rsiNow = rsi[n];
    const rsiPrev = rsi[n - 1];
    const macdNow = macd.macdLine[n];
    const sigNow = macd.signalLine[n];
    const histNow = macd.histogram[n];
    const histPrev = macd.histogram[n - 1];
    const atrNow = atr[n] || last.close * 0.004;

    const avgVolSlice = volumes.slice(Math.max(0, n - 20), n);
    const avgVol = avgVolSlice.reduce((a, b) => a + b, 0) / Math.max(1, avgVolSlice.length);
    const volRatio = avgVol > 0 ? last.volume / avgVol : 1;

    // Weighted confluence scoring (-100 to +100)
    let score = 0;
    const factors = [];

    // 1. EMA Trend Alignment (weight: ±30)
    if (e9 > e21 && e21 > e50) {
      score += 26;
      if (e9Prev <= e21Prev) score += 6;
      factors.push({
        label: 'EMA Stack (9/21/50)',
        value: 'Bullish',
        detail: e9Prev <= e21Prev ? 'Fresh 9/21 bullish cross above EMA 50' : 'Price trending above rising EMA ribbon',
        bias: 'bull'
      });
    } else if (e9 < e21 && e21 < e50) {
      score -= 26;
      if (e9Prev >= e21Prev) score -= 6;
      factors.push({
        label: 'EMA Stack (9/21/50)',
        value: 'Bearish',
        detail: e9Prev >= e21Prev ? 'Fresh 9/21 bearish cross below EMA 50' : 'Price trending below falling EMA ribbon',
        bias: 'bear'
      });
    } else if (e9 > e21) {
      score += 12;
      factors.push({
        label: 'EMA Stack (9/21/50)',
        value: 'Recovering',
        detail: 'EMA 9 above 21, awaiting EMA 50 reclaim',
        bias: 'bull'
      });
    } else if (e9 < e21) {
      score -= 12;
      factors.push({
        label: 'EMA Stack (9/21/50)',
        value: 'Weakening',
        detail: 'EMA 9 below 21, awaiting EMA 50 break',
        bias: 'bear'
      });
    } else {
      factors.push({
        label: 'EMA Stack (9/21/50)',
        value: 'Flat',
        detail: 'Moving averages compressed (range)',
        bias: 'neutral'
      });
    }

    // 2. Price Position vs EMA 21 (weight: ±15)
    const distEma21 = ((last.close - e21) / e21) * 100;
    if (last.close > e21 && distEma21 < 1.2) {
      score += 14;
      factors.push({
        label: 'Price vs EMA 21',
        value: `+${distEma21.toFixed(2)}%`,
        detail: 'Holding healthy pullback support above EMA 21',
        bias: 'bull'
      });
    } else if (last.close < e21 && distEma21 > -1.2) {
      score -= 14;
      factors.push({
        label: 'Price vs EMA 21',
        value: `${distEma21.toFixed(2)}%`,
        detail: 'Trading under dynamic EMA 21 resistance',
        bias: 'bear'
      });
    } else if (distEma21 >= 1.2) {
      score += 5;
      factors.push({
        label: 'Price vs EMA 21',
        value: `+${distEma21.toFixed(2)}%`,
        detail: 'Strong trend, slightly extended from mean',
        bias: 'neutral'
      });
    } else {
      score -= 5;
      factors.push({
        label: 'Price vs EMA 21',
        value: `${distEma21.toFixed(2)}%`,
        detail: 'Oversold stretch below EMA 21',
        bias: 'neutral'
      });
    }

    // 3. RSI 14 Momentum (weight: ±24)
    if (rsiNow <= 32) {
      score += 22;
      factors.push({
        label: 'RSI (14)',
        value: rsiNow.toFixed(1),
        detail: 'Oversold zone — mean-reversion buy pressure',
        bias: 'bull'
      });
    } else if (rsiNow >= 68) {
      score -= 22;
      factors.push({
        label: 'RSI (14)',
        value: rsiNow.toFixed(1),
        detail: 'Overbought zone — pullback risk elevated',
        bias: 'bear'
      });
    } else if (rsiNow > 52 && rsiNow < 68 && rsiNow >= rsiPrev) {
      score += 14;
      factors.push({
        label: 'RSI (14)',
        value: rsiNow.toFixed(1),
        detail: 'Bullish momentum expanding cleanly',
        bias: 'bull'
      });
    } else if (rsiNow < 48 && rsiNow > 32 && rsiNow <= rsiPrev) {
      score -= 14;
      factors.push({
        label: 'RSI (14)',
        value: rsiNow.toFixed(1),
        detail: 'Bearish momentum pressing lower',
        bias: 'bear'
      });
    } else {
      factors.push({
        label: 'RSI (14)',
        value: rsiNow.toFixed(1),
        detail: 'Neutral midline zone (no edge)',
        bias: 'neutral'
      });
    }

    // 4. MACD (12, 26, 9) Crossover & Histogram (weight: ±24)
    if (histNow !== null && histPrev !== null) {
      if (histNow > 0 && histPrev <= 0) {
        score += 24;
        factors.push({
          label: 'MACD (12/26/9)',
          value: 'Bull Cross',
          detail: 'Fresh upward crossover on histogram',
          bias: 'bull'
        });
      } else if (histNow < 0 && histPrev >= 0) {
        score -= 24;
        factors.push({
          label: 'MACD (12/26/9)',
          value: 'Bear Cross',
          detail: 'Fresh downward crossover on histogram',
          bias: 'bear'
        });
      } else if (histNow > 0 && histNow >= histPrev) {
        score += 16;
        factors.push({
          label: 'MACD (12/26/9)',
          value: 'Rising +',
          detail: 'Positive histogram expanding',
          bias: 'bull'
        });
      } else if (histNow < 0 && histNow <= histPrev) {
        score -= 16;
        factors.push({
          label: 'MACD (12/26/9)',
          value: 'Falling −',
          detail: 'Negative histogram expanding',
          bias: 'bear'
        });
      } else if (histNow > 0) {
        score += 6;
        factors.push({
          label: 'MACD (12/26/9)',
          value: 'Cooling +',
          detail: 'Above zero line, momentum easing',
          bias: 'neutral'
        });
      } else {
        score -= 6;
        factors.push({
          label: 'MACD (12/26/9)',
          value: 'Cooling −',
          detail: 'Below zero line, selling pressure easing',
          bias: 'neutral'
        });
      }
    }

    // 5. Volume Confirmation (weight: ±10)
    const bullishBar = last.close >= last.open;
    if (volRatio >= 1.25) {
      const dir = bullishBar ? 1 : -1;
      score += dir * 10;
      factors.push({
        label: 'Volume Surge',
        value: `${volRatio.toFixed(2)}×`,
        detail: `Above 20-bar average supporting ${bullishBar ? 'buyers' : 'sellers'}`,
        bias: bullishBar ? 'bull' : 'bear'
      });
    } else {
      factors.push({
        label: 'Volume Ratio',
        value: `${volRatio.toFixed(2)}×`,
        detail: 'Normal intraday participation',
        bias: 'neutral'
      });
    }

    // 6. Higher-Timeframe (1H & 4H) Trend Filter
    const bars1h = candles1h && candles1h.length >= 22 ? candles1h : resampleCandles(candles, 4);
    const bars4h = candles4h && candles4h.length >= 22 ? candles4h : resampleCandles(bars1h, 4);
    const htf1h = analyzeHTF(bars1h, '1H');
    const htf4h = analyzeHTF(bars4h, '4H');

    const clampedBaseScore = Math.max(-100, Math.min(100, score));
    let confidence = Math.round(Math.min(96, Math.max(26, Math.abs(clampedBaseScore) * 0.92 + 24)));

    let rawAction = 'WAIT';
    let side = clampedBaseScore >= 0 ? 'LONG' : 'SHORT';
    if (clampedBaseScore >= 52 && confidence >= minConfidence) {
      rawAction = 'STRONG BUY';
      side = 'LONG';
    } else if (clampedBaseScore >= 22) {
      rawAction = 'BUY';
      side = 'LONG';
    } else if (clampedBaseScore <= -52 && confidence >= minConfidence) {
      rawAction = 'STRONG SELL';
      side = 'SHORT';
    } else if (clampedBaseScore <= -22) {
      rawAction = 'SELL';
      side = 'SHORT';
    }

    // Apply MTF Entry/Exit Filter
    let action = rawAction;
    let mtfStatus = 'aligned'; // 'aligned' | 'filtered' | 'neutral'
    let mtfMessage = 'MTF filter off (15m signals only)';
    const wantBull = side === 'LONG';
    const wantBear = side === 'SHORT';

    const h1Blocks = (wantBull && htf1h.trend === 'BEAR') || (wantBear && htf1h.trend === 'BULL');
    const h4Blocks = (wantBull && htf4h.trend === 'BEAR') || (wantBear && htf4h.trend === 'BULL');
    const h1Aligned = (wantBull && htf1h.trend === 'BULL') || (wantBear && htf1h.trend === 'BEAR');
    const h4Aligned = (wantBull && htf4h.trend === 'BULL') || (wantBear && htf4h.trend === 'BEAR');

    if (mtfFilter === '1h') {
      if (rawAction !== 'WAIT' && h1Blocks) {
        action = 'WAIT';
        mtfStatus = 'filtered';
        mtfMessage = `Entry blocked: 15m ${rawAction} conflicts with 1H ${htf1h.trend} trend`;
      } else if (rawAction !== 'WAIT' && h1Aligned) {
        confidence = Math.min(98, confidence + 7);
        mtfStatus = 'aligned';
        mtfMessage = `Confirmed: 15m ${rawAction} aligned with 1H ${htf1h.trend} trend`;
      } else {
        mtfStatus = 'neutral';
        mtfMessage = `1H trend is ${htf1h.trend} — awaiting clean alignment`;
      }
    } else if (mtfFilter === '1h_4h') {
      if (rawAction !== 'WAIT' && (h1Blocks || h4Blocks)) {
        const who = h1Blocks && h4Blocks ? '1H & 4H' : h4Blocks ? '4H' : '1H';
        const dir = h4Blocks ? htf4h.trend : htf1h.trend;
        action = 'WAIT';
        mtfStatus = 'filtered';
        mtfMessage = `Entry blocked: 15m ${rawAction} fights ${who} ${dir} trend`;
      } else if (rawAction !== 'WAIT' && h1Aligned && h4Aligned) {
        confidence = Math.min(98, confidence + 10);
        mtfStatus = 'aligned';
        mtfMessage = `High-conviction: 15m + 1H + 4H all ${wantBull ? 'BULLISH' : 'BEARISH'}`;
      } else if (rawAction !== 'WAIT' && (h1Aligned || h4Aligned)) {
        confidence = Math.min(96, confidence + 4);
        mtfStatus = 'aligned';
        mtfMessage = `Partial MTF alignment (1H ${htf1h.trend} · 4H ${htf4h.trend})`;
      } else {
        mtfStatus = 'neutral';
        mtfMessage = `HTF filter active (1H ${htf1h.trend} · 4H ${htf4h.trend})`;
      }
    }

    factors.push({
      label: 'HTF Trend (1H / 4H)',
      value: `${htf1h.trend} / ${htf4h.trend}`,
      detail: mtfMessage,
      bias: mtfStatus === 'aligned' && rawAction !== 'WAIT'
        ? (wantBull ? 'bull' : 'bear')
        : mtfStatus === 'filtered'
        ? 'neutral'
        : 'neutral'
    });

    // Exit guidance derived from MTF trend reversals
    const exitBias = htf1h.trend === 'BEAR' && htf4h.trend === 'BEAR'
      ? 'EXIT LONGS'
      : htf1h.trend === 'BULL' && htf4h.trend === 'BULL'
      ? 'EXIT SHORTS'
      : 'HOLD / TRAIL SL';

    // Calculate ATR-based Entry, SL, TP1, TP2 with swing structure alignment
    const entry = roundPrice(last.close, decimals);
    const atrRisk = atrNow * slMult;

    let sl, tp1, tp2;
    if (side === 'LONG') {
      const structuralLow = levels.swingLow - atrNow * 0.25;
      const riskDist = Math.min(
        Math.max(entry - structuralLow, atrNow * 0.9),
        Math.max(atrRisk, atrNow * 1.1)
      );
      sl = roundPrice(entry - riskDist, decimals);
      tp1 = roundPrice(entry + riskDist * (tp1Mult / slMult), decimals);
      tp2 = roundPrice(entry + riskDist * (tp2Mult / slMult), decimals);
    } else {
      const structuralHigh = levels.swingHigh + atrNow * 0.25;
      const riskDist = Math.min(
        Math.max(structuralHigh - entry, atrNow * 0.9),
        Math.max(atrRisk, atrNow * 1.1)
      );
      sl = roundPrice(entry + riskDist, decimals);
      tp1 = roundPrice(entry - riskDist * (tp1Mult / slMult), decimals);
      tp2 = roundPrice(entry - riskDist * (tp2Mult / slMult), decimals);
    }

    const riskPerUnit = Math.abs(entry - sl);
    const rr1 = riskPerUnit > 0 ? Math.abs(tp1 - entry) / riskPerUnit : 0;
    const rr2 = riskPerUnit > 0 ? Math.abs(tp2 - entry) / riskPerUnit : 0;
    const riskPct = entry > 0 ? (riskPerUnit / entry) * 100 : 0;
    const atrPct = entry > 0 ? (atrNow / entry) * 100 : 0;

    return {
      timestamp: last.time,
      price: entry,
      prevClose: prev.close,
      action,
      rawAction,
      side,
      score: clampedBaseScore,
      confidence,
      entry,
      sl,
      tp1,
      tp2,
      rr1,
      rr2,
      riskPct,
      atr: atrNow,
      atrPct,
      rsi: rsiNow,
      ema9Value: e9,
      ema21Value: e21,
      ema50Value: e50,
      macdValue: macdNow,
      macdSignal: sigNow,
      macdHist: histNow,
      volRatio,
      levels,
      factors,
      mtf: {
        h1: htf1h,
        h4: htf4h,
        status: mtfStatus,
        message: mtfMessage,
        exitBias
      },
      series: {
        ema9,
        ema21,
        ema50,
        rsi,
        macd: macd.macdLine,
        signal: macd.signalLine,
        histogram: macd.histogram
      }
    };
  }

  global.SignalEngine = {
    calcEMA,
    calcRSI,
    calcMACD,
    calcATR,
    calcSupportResistance,
    resampleCandles,
    analyzeHTF,
    analyze,
    roundPrice
  };
})(window);
