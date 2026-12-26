/**
 * Aurum Signals v5 — Global Multi-Timeframe Market Data Adapter
 * Supports Gold (PAXGUSDT), BTC, ETH, Forex (EUR/USD, GBP/USD, AUD/USD) & any Binance Spot crypto.
 * Uses data-api.binance.vision (global, CORS=*, no geo-block) with api.binance.com fallback.
 *
 * Timeframes: 5m, 15m, 1h, 4h, 1d, 1w — fetches 300 historical bars per active TF (5.8 yrs on 1W!)
 * Keeps localStorage tiny (candles stay only in RAM with smart per-TF TTL caching).
 */
(function (global) {
  'use strict';

  const HISTORY_BARS = 300;
  const HTF_BARS = 80;
  const MAX_ASSETS = 14;
  const API_BASES = [
    'https://data-api.binance.vision',
    'https://api.binance.com'
  ];

  const TIMEFRAMES = [
    { id: '5m',  label: '5m',  ms: 5 * 60 * 1000,         ttlMs: 18 * 1000 },
    { id: '15m', label: '15m', ms: 15 * 60 * 1000,        ttlMs: 28 * 1000 },
    { id: '1h',  label: '1H',  ms: 60 * 60 * 1000,        ttlMs: 90 * 1000 },
    { id: '4h',  label: '4H',  ms: 4 * 60 * 60 * 1000,    ttlMs: 4 * 60 * 1000 },
    { id: '1d',  label: '1D',  ms: 24 * 60 * 60 * 1000,   ttlMs: 12 * 60 * 1000 },
    { id: '1w',  label: '1W',  ms: 7 * 24 * 60 * 60 * 1000, ttlMs: 30 * 60 * 1000 }
  ];

  function getTimeframeMeta(tf) {
    return TIMEFRAMES.find((t) => t.id === tf) || TIMEFRAMES[1];
  }

  function getCandleCloseRemainingMs(tf) {
    const meta = getTimeframeMeta(tf);
    const now = Date.now();
    // Weekly candles on Binance close Monday 00:00 UTC (offset Thu 1970-01-01 +4 days)
    if (tf === '1w') {
      const offset = 4 * 24 * 60 * 60 * 1000;
      const elapsed = (now - offset) % meta.ms;
      return Math.max(0, meta.ms - elapsed);
    }
    return Math.max(0, meta.ms - (now % meta.ms));
  }

  const DEFAULT_ASSETS = [
    {
      id: 'XAUUSD',
      symbol: 'PAXGUSDT',
      display: 'XAU / USD',
      name: 'Gold Spot',
      shortName: 'Gold',
      category: 'metal',
      decimals: 2,
      seedPrice: 3612.82,
      volPerBar: 0.0024,
      unit: 'oz',
      note: 'PAXG Gold Proxy',
      builtin: true
    },
    {
      id: 'BTCUSD',
      symbol: 'BTCUSDT',
      display: 'BTC / USD',
      name: 'Bitcoin',
      shortName: 'BTC',
      category: 'crypto',
      decimals: 2,
      seedPrice: 49044.08,
      volPerBar: 0.0052,
      unit: 'BTC',
      note: 'Binance BTCUSDT',
      builtin: true
    },
    {
      id: 'ETHUSD',
      symbol: 'ETHUSDT',
      display: 'ETH / USD',
      name: 'Ethereum',
      shortName: 'ETH',
      category: 'crypto',
      decimals: 2,
      seedPrice: 1559.88,
      volPerBar: 0.0065,
      unit: 'ETH',
      note: 'Binance ETHUSDT',
      builtin: true
    }
  ];

  const ASSETS = DEFAULT_ASSETS.map((a) => ({ ...a }));

  const POPULAR_COINS = [
    { symbol: 'SOL',  name: 'Solana',    seed: 59.86,     category: 'crypto' },
    { symbol: 'XRP',  name: 'Ripple',    seed: 1.92,      category: 'crypto' },
    { symbol: 'BNB',  name: 'BNB',       seed: 615.0,     category: 'crypto' },
    { symbol: 'DOGE', name: 'Dogecoin',  seed: 0.245,     category: 'crypto' },
    { symbol: 'ADA',  name: 'Cardano',   seed: 0.68,      category: 'crypto' },
    { symbol: 'AVAX', name: 'Avalanche', seed: 28.4,      category: 'crypto' },
    { symbol: 'LINK', name: 'Chainlink', seed: 16.8,      category: 'crypto' },
    { symbol: 'SUI',  name: 'Sui',       seed: 2.85,      category: 'crypto' },
    { symbol: 'PEPE', name: 'Pepe',      seed: 0.0000125, category: 'crypto' },
    { symbol: 'TON',  name: 'Toncoin',   seed: 4.15,      category: 'crypto' },
    { symbol: 'EUR',  name: 'Euro / USD',      seed: 1.0703, category: 'forex' },
    { symbol: 'GBP',  name: 'Pound / USD',     seed: 1.1800, category: 'forex' },
    { symbol: 'AUD',  name: 'Aussie / USD',    seed: 0.7252, category: 'forex' }
  ];

  function inferDecimals(price) {
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) return 2;
    if (p >= 10) return 2;
    if (p >= 0.5) return 4;
    if (p >= 0.01) return 4;
    if (p >= 0.0001) return 6;
    return 8;
  }

  function normalizeSymbol(raw) {
    const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!cleaned || cleaned.length < 2 || cleaned.length > 20) return null;

    const knownQuotes = ['USDT', 'USDC', 'FDUSD', 'BUSD', 'BTC', 'ETH'];
    let base = cleaned;
    let quote = 'USDT';

    if (cleaned.endsWith('USDT') && cleaned.length > 4) {
      base = cleaned.slice(0, -4);
      quote = 'USDT';
    } else if (cleaned.endsWith('USD') && cleaned.length > 3) {
      base = cleaned.slice(0, -3);
      quote = 'USDT';
    } else {
      for (const q of knownQuotes) {
        if (cleaned.endsWith(q) && cleaned.length > q.length + 1) {
          base = cleaned.slice(0, -q.length);
          quote = q;
          break;
        }
      }
    }

    if (!base || base.length < 2) return null;
    const symbol = `${base}${quote}`;
    return {
      id: symbol,
      symbol,
      base,
      quote,
      display: `${base} / ${quote === 'USDT' ? 'USD' : quote}`,
      shortName: base
    };
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h) % 2147483640;
  }

  function createRng(seed) {
    let s = seed % 2147483647;
    if (s <= 0) s += 2147483646;
    return function () {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
  }

  function gaussian(rng) {
    const u1 = Math.max(rng(), 1e-7);
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  function generateSeedSeries(asset, count, tf, seedOffset = 0, trendBias = 0) {
    const meta = getTimeframeMeta(tf);
    const baseSeed =
      asset.id === 'XAUUSD' ? 20261224 :
      asset.id === 'BTCUSD' ? 991423 :
      asset.id === 'ETHUSD' ? 774312 :
      hashString(asset.id);
    const rng = createRng(baseSeed + seedOffset + Math.round(meta.ms / 60000));
    const nowAligned = Math.floor(Date.now() / meta.ms) * meta.ms;
    const dec = asset.decimals ?? inferDecimals(asset.seedPrice);
    const intervalMin = meta.ms / 60000;
    const vol = (asset.volPerBar || 0.0065) * Math.min(4.2, Math.sqrt(intervalMin / 15));
    const candles = [];
    let price = (asset.seedPrice || 10) * (1 - trendBias * Math.min(80, count) * 0.14);
    const regimeOffset = (baseSeed % 62) / 10;

    for (let i = count - 1; i >= 0; i--) {
      const time = nowAligned - i * meta.ms;
      const phase = ((count - i) / count) * Math.PI * 3.4 + regimeOffset;
      const drift = Math.sin(phase) * vol * 0.28 + trendBias;
      const open = price;
      const close = Math.max(open * 0.55, open * (1 + drift + gaussian(rng) * vol));
      const high = Math.max(open, close) + Math.abs(gaussian(rng)) * vol * 0.5 * open;
      const low = Math.min(open, close) - Math.abs(gaussian(rng)) * vol * 0.5 * open;
      const baseVol = (asset.id === 'BTCUSD' ? 420 : asset.id === 'ETHUSD' ? 3800 : 1200) * Math.sqrt(intervalMin / 15);
      candles.push({
        time,
        open: Number(open.toFixed(dec)),
        high: Number(high.toFixed(dec)),
        low: Number(low.toFixed(dec)),
        close: Number(close.toFixed(dec)),
        volume: Math.round(baseVol * (0.6 + rng() * 0.9))
      });
      price = close;
    }

    const lastClose = candles[candles.length - 1].close || 1;
    const scale = (asset.seedPrice || lastClose) / lastClose;
    for (const c of candles) {
      c.open = Number((c.open * scale).toFixed(dec));
      c.high = Number((c.high * scale).toFixed(dec));
      c.low = Number((c.low * scale).toFixed(dec));
      c.close = Number((c.close * scale).toFixed(dec));
    }
    return candles;
  }

  function advanceSimulatedCandle(asset, candles, tf = '15m') {
    const meta = getTimeframeMeta(tf);
    const last = candles[candles.length - 1];
    if (!last) return;
    const dec = asset.decimals ?? inferDecimals(last.close);
    const vol = (asset.volPerBar || 0.0065) * 0.2;
    const nowBucket = Math.floor(Date.now() / meta.ms) * meta.ms;
    const randNorm = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;

    if (nowBucket > last.time) {
      const open = last.close;
      const close = Math.max(open * 0.85, open * (1 + randNorm() * vol));
      candles.push({
        time: nowBucket,
        open: Number(open.toFixed(dec)),
        high: Number(Math.max(open, close).toFixed(dec)),
        low: Number(Math.min(open, close).toFixed(dec)),
        close: Number(close.toFixed(dec)),
        volume: Math.max(10, Math.round(last.volume * 0.15))
      });
      if (candles.length > HISTORY_BARS) candles.shift();
    } else {
      const drift = Math.sin(Date.now() / 42000 + (asset.seedPrice || 1)) * vol * 0.18;
      const nextClose = Math.max(last.open * 0.92, last.close * (1 + drift + randNorm() * vol));
      last.close = Number(nextClose.toFixed(dec));
      if (last.close > last.high) last.high = last.close;
      if (last.close < last.low) last.low = last.close;
      last.volume += Math.max(1, Math.round(Math.random() * 14));
    }
  }

  async function fetchBinanceKlines(symbol, interval = '15m', limit = HISTORY_BARS) {
    let lastErr = null;
    for (const base of API_BASES) {
      const url = `${base}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5500);
      try {
        const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        clearTimeout(timer);
        if (!res.ok) {
          let msg = `HTTP ${res.status}`;
          try {
            const j = await res.json();
            if (j && j.msg) msg = j.msg;
          } catch (_) {}
          const err = new Error(msg);
          err.status = res.status;
          err.invalidSymbol = res.status === 400;
          if (err.invalidSymbol) throw err; // Don't retry bad ticker on second host
          lastErr = err;
          continue;
        }
        const rows = await res.json();
        if (!Array.isArray(rows) || !rows.length) {
          const err = new Error('No market data returned');
          err.invalidSymbol = true;
          throw err;
        }
        return rows.map((r) => ({
          time: Number(r[0]),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5])
        }));
      } catch (err) {
        clearTimeout(timer);
        if (err.invalidSymbol) throw err;
        lastErr = err;
      }
    }
    throw lastErr || new Error('Network unavailable');
  }

  function sanitizeCustomAsset(raw) {
    const norm = normalizeSymbol(raw.symbol || raw.id);
    if (!norm) return null;
    const price = Number(raw.seedPrice) > 0 ? Number(raw.seedPrice) : 10;
    const dec = typeof raw.decimals === 'number' ? raw.decimals : inferDecimals(price);
    const pop = POPULAR_COINS.find((p) => p.symbol === norm.base);
    return {
      id: norm.id,
      symbol: norm.symbol,
      display: raw.display || norm.display,
      name: (raw.name || pop?.name || norm.base).trim().slice(0, 24),
      shortName: (raw.shortName || norm.base).toUpperCase().slice(0, 8),
      category: raw.category || pop?.category || 'crypto',
      decimals: dec,
      seedPrice: price,
      volPerBar: Number(raw.volPerBar) > 0 ? Number(raw.volPerBar) : (pop?.category === 'forex' ? 0.0012 : 0.0075),
      unit: norm.base,
      note: raw.note || `Binance ${norm.symbol}`,
      builtin: false
    };
  }

  function createFeedManager({ onUpdate, onStatus, initialCustomAssets = [], initialTimeframe = '15m' }) {
    // Per-timeframe candle cache: cache[tf][assetId] = candles[]
    const cache = {};
    const fetchedAt = {}; // fetchedAt[`${assetId}:${tf}`] = timestamp
    TIMEFRAMES.forEach((t) => { cache[t.id] = {}; });

    let activeTf = TIMEFRAMES.some((t) => t.id === initialTimeframe) ? initialTimeframe : '15m';
    let mode = 'auto';
    let eco = true;
    let paused = false;
    let ws = null;
    let timerId = null;
    let htfTimerId = null;
    let reconnectTimer = null;
    let liveActive = false;
    let lastEmit = 0;
    const dirtyAssets = new Set();

    function seedAssetTf(asset, tf) {
      if (!cache[tf]) cache[tf] = {};
      if (!cache[tf][asset.id] || cache[tf][asset.id].length < 25) {
        const bias = tf === '1h' || tf === '4h' || tf === '1d'
          ? (asset.id === 'XAUUSD' ? 0.0004 : asset.id === 'BTCUSD' ? 0.0006 : asset.id === 'ETHUSD' ? -0.0007 : 0)
          : 0;
        const count = (tf === '1h' || tf === '4h' || tf === '1d') ? HTF_BARS : HISTORY_BARS;
        cache[tf][asset.id] = generateSeedSeries(asset, count, tf, tf === activeTf ? 0 : 1000, bias);
      }
    }

    function syncCustomAssets(list = []) {
      ASSETS.length = 0;
      DEFAULT_ASSETS.forEach((a) => ASSETS.push({ ...a }));
      const seen = new Set(ASSETS.map((a) => a.id));
      for (const raw of list) {
        if (ASSETS.length >= MAX_ASSETS) break;
        const clean = sanitizeCustomAsset(raw);
        if (!clean || seen.has(clean.id)) continue;
        seen.add(clean.id);
        ASSETS.push(clean);
      }
      ASSETS.forEach((a) => {
        seedAssetTf(a, activeTf);
        seedAssetTf(a, '1h');
        seedAssetTf(a, '4h');
        seedAssetTf(a, '1d');
      });
    }

    syncCustomAssets(initialCustomAssets);

    function emitUpdate(changedIds = null) {
      onUpdate?.(cache[activeTf], changedIds, cache['1h'], cache['4h'], cache['1d'], activeTf);
    }

    function stopAll() {
      if (ws) { try { ws.onclose = null; ws.close(); } catch (_) {} ws = null; }
      if (timerId) { clearInterval(timerId); timerId = null; }
      if (htfTimerId) { clearInterval(htfTimerId); htfTimerId = null; }
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      liveActive = false;
      dirtyAssets.clear();
    }

    function flushDirty() {
      if (!dirtyAssets.size || paused) return;
      const changed = Array.from(dirtyAssets);
      dirtyAssets.clear();
      lastEmit = Date.now();
      emitUpdate(changed);
    }

    async function fetchTfForAsset(asset, tf, limit = HISTORY_BARS, force = false) {
      const key = `${asset.id}:${tf}`;
      const meta = getTimeframeMeta(tf);
      if (!force && cache[tf]?.[asset.id]?.length >= 55 && Date.now() - (fetchedAt[key] || 0) < meta.ttlMs) {
        return true;
      }
      try {
        const rows = await fetchBinanceKlines(asset.symbol, tf, limit);
        if (rows && rows.length >= 25) {
          cache[tf][asset.id] = rows;
          fetchedAt[key] = Date.now();
          const lastPrice = rows[rows.length - 1].close;
          asset.seedPrice = lastPrice;
          asset.decimals = inferDecimals(lastPrice);
          return true;
        }
      } catch (_) {}
      return false;
    }

    async function refreshHTF(targetAssets = ASSETS) {
      await Promise.all(
        targetAssets.map((a) => Promise.all([
          fetchTfForAsset(a, '1h', HTF_BARS, false),
          fetchTfForAsset(a, '4h', HTF_BARS, false),
          fetchTfForAsset(a, '1d', HTF_BARS, false)
        ]))
      );
    }

    function startHTFSchedule() {
      if (htfTimerId) clearInterval(htfTimerId);
      htfTimerId = setInterval(() => {
        if (!paused && !document.hidden && mode === 'auto') {
          refreshHTF(ASSETS).then(() => emitUpdate(null));
        }
      }, 15 * 60 * 1000);
    }

    function syncHTFLastPrice(assetId, price) {
      ['1h', '4h', '1d'].forEach((tf) => {
        const arr = cache[tf]?.[assetId];
        if (!arr || !arr.length) return;
        const bar = arr[arr.length - 1];
        bar.close = price;
        if (price > bar.high) bar.high = price;
        if (price < bar.low) bar.low = price;
      });
    }

    function startSimLoop(reason = 'Demo · Eco 6s') {
      stopAll();
      onStatus?.({ live: false, label: reason });
      emitUpdate(null);
      if (paused) return;
      const interval = eco ? 6000 : 2800;
      timerId = setInterval(() => {
        if (paused || document.hidden) return;
        for (const a of ASSETS) {
          seedAssetTf(a, activeTf);
          advanceSimulatedCandle(a, cache[activeTf][a.id], activeTf);
          const lp = cache[activeTf][a.id][cache[activeTf][a.id].length - 1].close;
          syncHTFLastPrice(a.id, lp);
        }
        emitUpdate(null);
      }, interval);
    }

    function startEcoRestLoop() {
      stopAll();
      liveActive = true;
      const tfLabel = getTimeframeMeta(activeTf).label;
      onStatus?.({ live: true, label: `Live · ${tfLabel} Eco` });
      timerId = setInterval(async () => {
        if (paused || document.hidden) return;
        const snapshot = ASSETS.slice();
        const changed = [];
        await Promise.all(
          snapshot.map(async (asset) => {
            try {
              const incoming = await fetchBinanceKlines(asset.symbol, activeTf, 8);
              if (!incoming || !incoming.length) return;
              if (!cache[activeTf][asset.id]) cache[activeTf][asset.id] = [];
              const target = cache[activeTf][asset.id];
              for (const bar of incoming) {
                const last = target[target.length - 1];
                if (last && last.time === bar.time) target[target.length - 1] = bar;
                else if (!last || bar.time > last.time) {
                  target.push(bar);
                  if (target.length > HISTORY_BARS) target.shift();
                }
              }
              syncHTFLastPrice(asset.id, target[target.length - 1].close);
              changed.push(asset.id);
            } catch (_) {}
          })
        );
        if (changed.length) emitUpdate(changed);
      }, 30000);
      startHTFSchedule();
    }

    function startWebSocket() {
      const streams = ASSETS.map((a) => `${a.symbol.toLowerCase()}@kline_${activeTf}`).join('/');
      const wsUrl = `wss://stream.binance.com:9443/stream?streams=${streams}`;
      const throttleMs = eco ? 4000 : 1500;
      try {
        ws = new WebSocket(wsUrl);
        ws.onopen = () => {
          liveActive = true;
          onStatus?.({ live: true, label: `Live · ${getTimeframeMeta(activeTf).label} WS` });
          startHTFSchedule();
        };
        ws.onmessage = (evt) => {
          if (paused || document.hidden) return;
          try {
            const msg = JSON.parse(evt.data);
            const k = msg?.data?.k;
            if (!k || k.i !== activeTf) return;
            const asset = ASSETS.find((a) => a.symbol === k.s);
            if (!asset) return;
            const candles = cache[activeTf][asset.id] || [];
            const bar = {
              time: Number(k.t), open: Number(k.o), high: Number(k.h),
              low: Number(k.l), close: Number(k.c), volume: Number(k.v)
            };
            const last = candles[candles.length - 1];
            if (last && last.time === bar.time) candles[candles.length - 1] = bar;
            else { candles.push(bar); if (candles.length > HISTORY_BARS) candles.shift(); }
            cache[activeTf][asset.id] = candles;
            syncHTFLastPrice(asset.id, bar.close);
            dirtyAssets.add(asset.id);
            if (Date.now() - lastEmit >= throttleMs) flushDirty();
          } catch (_) {}
        };
        ws.onerror = () => {
          if (!liveActive) startEcoRestLoop();
        };
        ws.onclose = () => {
          if (!paused && mode === 'auto' && liveActive) {
            liveActive = false;
            onStatus?.({ live: false, label: 'Reconnecting…' });
            reconnectTimer = setTimeout(() => {
              if (!paused && mode === 'auto') start(mode, eco, activeTf);
            }, 8000);
          }
        };
      } catch (_) {
        startEcoRestLoop();
      }
    }

    async function start(nextMode = mode, nextEco = eco, nextTf = activeTf) {
      mode = nextMode;
      eco = nextEco;
      activeTf = TIMEFRAMES.some((t) => t.id === nextTf) ? nextTf : '15m';
      paused = false;
      stopAll();
      ASSETS.forEach((a) => seedAssetTf(a, activeTf));

      if (mode === 'sim') {
        startSimLoop(`Demo · ${getTimeframeMeta(activeTf).label}`);
        return;
      }

      onStatus?.({ live: false, label: `Loading ${getTimeframeMeta(activeTf).label} history…` });
      emitUpdate(null); // Immediate render from seed/cache while fetching 300 real bars

      try {
        const snapshot = ASSETS.slice();
        const results = await Promise.all(
          snapshot.map((a) => fetchTfForAsset(a, activeTf, HISTORY_BARS, false))
        );
        if (!results.some(Boolean)) throw new Error('Offline');
        await refreshHTF(snapshot);
        emitUpdate(null);
        if (eco) startEcoRestLoop();
        else startWebSocket();
      } catch (_) {
        startSimLoop(`Demo · ${getTimeframeMeta(activeTf).label}`);
      }
    }

    async function setTimeframe(tf) {
      if (!TIMEFRAMES.some((t) => t.id === tf)) return;
      activeTf = tf;
      ASSETS.forEach((a) => seedAssetTf(a, activeTf));
      emitUpdate(null); // Instant switch UI
      await start(mode, eco, activeTf);
    }

    async function validateAndAddAsset(rawSymbol, { customName = '', fallbackPrice = 0 } = {}) {
      if (ASSETS.length >= MAX_ASSETS) {
        return { ok: false, error: `Watchlist full (max ${MAX_ASSETS} symbols). Remove one first.` };
      }
      const norm = normalizeSymbol(rawSymbol);
      if (!norm) {
        return { ok: false, error: 'Enter a valid symbol like SOL, XRP, EUR, GBP, or PEPE.' };
      }
      if (ASSETS.some((a) => a.symbol === norm.symbol || a.id === norm.id)) {
        return { ok: false, error: `${norm.base} (${norm.symbol}) is already in your watchlist.` };
      }
      const pop = POPULAR_COINS.find((p) => p.symbol === norm.base);
      const asset = sanitizeCustomAsset({
        id: norm.id, symbol: norm.symbol, display: norm.display,
        name: customName || pop?.name || norm.base, shortName: norm.base,
        category: pop?.category || 'crypto',
        seedPrice: Number(fallbackPrice) > 0 ? Number(fallbackPrice) : (pop?.seed || 10),
        note: `Binance ${norm.symbol}`
      });

      if (mode === 'auto') {
        try {
          const rows = await fetchBinanceKlines(norm.symbol, activeTf, HISTORY_BARS);
          if (!rows || rows.length < 30) {
            return { ok: false, error: `Not enough ${activeTf} history on Binance for ${norm.symbol}.` };
          }
          const lastPrice = rows[rows.length - 1].close;
          asset.seedPrice = lastPrice;
          asset.decimals = inferDecimals(lastPrice);
          cache[activeTf][asset.id] = rows;
          fetchedAt[`${asset.id}:${activeTf}`] = Date.now();
          await refreshHTF([asset]);
        } catch (err) {
          if (err.invalidSymbol) {
            return { ok: false, error: `${norm.symbol} not found on Binance Spot. Try another ticker or Forex pair (EUR, GBP, AUD).` };
          }
          asset.note = 'Simulated demo (offline)';
        }
      } else {
        asset.note = 'Simulated demo';
      }

      ASSETS.push(asset);
      seedAssetTf(asset, activeTf);
      seedAssetTf(asset, '1h');
      seedAssetTf(asset, '4h');
      seedAssetTf(asset, '1d');

      if (!paused && mode === 'auto' && !eco && liveActive) startWebSocket();
      emitUpdate([asset.id]);
      return { ok: true, asset, simulated: asset.note.includes('Simulated') };
    }

    function removeAsset(assetId) {
      const idx = ASSETS.findIndex((a) => a.id === assetId && !a.builtin);
      if (idx === -1) return false;
      ASSETS.splice(idx, 1);
      TIMEFRAMES.forEach((t) => { delete cache[t.id]?.[assetId]; });
      if (!paused && mode === 'auto' && !eco && liveActive) startWebSocket();
      return true;
    }

    function pause() {
      if (paused) return;
      paused = true;
      stopAll();
      onStatus?.({ live: false, label: 'Paused (battery saver)' });
    }

    function resume() {
      if (!paused) return;
      start(mode, eco, activeTf);
    }

    return {
      start,
      stop: stopAll,
      pause,
      resume,
      setTimeframe,
      getTimeframe: () => activeTf,
      setEco: (flag) => {
        if (eco !== flag) { eco = flag; if (!paused) start(mode, eco, activeTf); }
      },
      syncCustomAssets,
      validateAndAddAsset,
      removeAsset,
      getAssets: () => ASSETS,
      getData: () => cache[activeTf],
      getHTF1h: () => cache['1h'],
      getHTF4h: () => cache['4h'],
      getHTF1d: () => cache['1d'],
      isLive: () => liveActive
    };
  }

  global.MarketFeed = {
    DEFAULT_ASSETS,
    ASSETS,
    POPULAR_COINS,
    TIMEFRAMES,
    HISTORY_BARS,
    HTF_BARS,
    MAX_ASSETS,
    getTimeframeMeta,
    getCandleCloseRemainingMs,
    inferDecimals,
    normalizeSymbol,
    createFeedManager,
    generateSeedSeries
  };
})(window);
