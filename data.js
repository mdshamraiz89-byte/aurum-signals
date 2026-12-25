/**
 * Aurum Signals — Low-Battery, Low-Storage Market Data Adapter (15m + 1H + 4H)
 * Supports built-in Gold (PAXGUSDT), BTC, ETH + user-added custom Binance pairs.
 * Optimizations:
 *  - Compact 96-bar 15m window (24h) + 60-bar 1H/4H trend snapshots refreshed every 15 min
 *  - Eco mode uses 30s REST polling instead of persistent WebSocket (saves iPhone radio battery)
 *  - Automatic sleep/pause when backgrounded (visibilitychange / pagehide)
 *  - Throttled WebSocket emissions in Standard mode
 */
(function (global) {
  'use strict';

  const MAX_BARS = 96;
  const HTF_BARS = 60;
  const MAX_ASSETS = 12;

  const DEFAULT_ASSETS = [
    {
      id: 'XAUUSD',
      symbol: 'PAXGUSDT',
      display: 'XAU / USD',
      name: 'Gold Spot',
      shortName: 'Gold',
      decimals: 2,
      seedPrice: 3637.5,
      volPerBar: 0.0024,
      unit: 'oz',
      note: 'PAXG gold proxy',
      builtin: true
    },
    {
      id: 'BTCUSD',
      symbol: 'BTCUSDT',
      display: 'BTC / USD',
      name: 'Bitcoin',
      shortName: 'BTC',
      decimals: 2,
      seedPrice: 49348.0,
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
      decimals: 2,
      seedPrice: 1563.4,
      volPerBar: 0.0065,
      unit: 'ETH',
      note: 'Binance ETHUSDT',
      builtin: true
    }
  ];

  // Backward-compatible mutable registry (defaults + custom user coins)
  const ASSETS = DEFAULT_ASSETS.map((a) => ({ ...a }));

  const POPULAR_COINS = [
    { symbol: 'SOL', name: 'Solana', seed: 138.5 },
    { symbol: 'XRP', name: 'Ripple', seed: 1.92 },
    { symbol: 'BNB', name: 'BNB', seed: 615.0 },
    { symbol: 'DOGE', name: 'Dogecoin', seed: 0.245 },
    { symbol: 'ADA', name: 'Cardano', seed: 0.68 },
    { symbol: 'AVAX', name: 'Avalanche', seed: 28.4 },
    { symbol: 'LINK', name: 'Chainlink', seed: 16.8 },
    { symbol: 'SUI', name: 'Sui', seed: 2.85 },
    { symbol: 'PEPE', name: 'Pepe', seed: 0.0000125 },
    { symbol: 'TON', name: 'Toncoin', seed: 4.15 }
  ];

  function inferDecimals(price) {
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) return 2;
    if (p >= 10) return 2;
    if (p >= 1) return 3;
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

  function generateSeedSeries(asset, count, intervalMin, seedOffset, trendBias = 0) {
    const baseSeed =
      asset.id === 'XAUUSD' ? 20261224 :
      asset.id === 'BTCUSD' ? 991423 :
      asset.id === 'ETHUSD' ? 774312 :
      hashString(asset.id);
    const rng = createRng(baseSeed + seedOffset);
    const intervalMs = intervalMin * 60 * 1000;
    const nowAligned = Math.floor(Date.now() / intervalMs) * intervalMs;
    const dec = asset.decimals ?? inferDecimals(asset.seedPrice);
    const vol = asset.volPerBar || 0.008;
    const scaleVol = vol * Math.sqrt(intervalMin / 15);
    const candles = [];
    let price = (asset.seedPrice || 10) * (1 - trendBias * count * 0.16);
    const regimeOffset = (baseSeed % 62) / 10;

    for (let i = count - 1; i >= 0; i--) {
      const time = nowAligned - i * intervalMs;
      const phase = ((count - i) / count) * Math.PI * 2.6 + regimeOffset;
      const drift = Math.sin(phase) * scaleVol * 0.35 + trendBias;
      const open = price;
      const close = Math.max(open * 0.6, open * (1 + drift + gaussian(rng) * scaleVol));
      const high = Math.max(open, close) + Math.abs(gaussian(rng)) * scaleVol * 0.5 * open;
      const low = Math.min(open, close) - Math.abs(gaussian(rng)) * scaleVol * 0.5 * open;
      const baseVol = (asset.id === 'BTCUSD' ? 420 : asset.id === 'ETHUSD' ? 3800 : 1200) * (intervalMin / 15);
      candles.push({
        time,
        open: Number(open.toFixed(dec)),
        high: Number(high.toFixed(dec)),
        low: Number(low.toFixed(dec)),
        close: Number(close.toFixed(dec)),
        volume: Math.round(baseVol * (0.65 + rng() * 0.8))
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

  function generateSeedCandles(asset, count = MAX_BARS) {
    return generateSeedSeries(asset, count, 15, 0, 0);
  }

  function generateSeedHTF(asset, intervalMin) {
    const bias =
      asset.id === 'XAUUSD' ? 0.0005 :
      asset.id === 'BTCUSD' ? 0.0008 :
      asset.id === 'ETHUSD' ? -0.0009 :
      ((hashString(asset.id) % 3) - 1) * 0.0006;
    return generateSeedSeries(asset, HTF_BARS, intervalMin, intervalMin * 17, bias);
  }

  function advanceSimulatedCandle(asset, candles) {
    const intervalMs = 15 * 60 * 1000;
    const last = candles[candles.length - 1];
    if (!last) return;
    const dec = asset.decimals ?? inferDecimals(last.close);
    const vol = asset.volPerBar || 0.008;
    const nowBucket = Math.floor(Date.now() / intervalMs) * intervalMs;
    const randNorm = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
    const tickVol = vol * 0.22;

    if (nowBucket > last.time) {
      const open = last.close;
      const close = Math.max(open * 0.85, open * (1 + randNorm() * tickVol));
      candles.push({
        time: nowBucket,
        open: Number(open.toFixed(dec)),
        high: Number(Math.max(open, close).toFixed(dec)),
        low: Number(Math.min(open, close).toFixed(dec)),
        close: Number(close.toFixed(dec)),
        volume: Math.max(10, Math.round(last.volume * 0.15))
      });
      if (candles.length > MAX_BARS) candles.shift();
    } else {
      const drift = Math.sin(Date.now() / 42000 + (asset.seedPrice || 1)) * tickVol * 0.18;
      const nextClose = Math.max(last.open * 0.92, last.close * (1 + drift + randNorm() * tickVol));
      last.close = Number(nextClose.toFixed(dec));
      if (last.close > last.high) last.high = last.close;
      if (last.close < last.low) last.low = last.close;
      last.volume += Math.max(1, Math.round(Math.random() * 14));
    }
  }

  async function fetchBinanceKlines(symbol, interval = '15m', limit = MAX_BARS) {
    const url = `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`;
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
        throw err;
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
      throw err;
    }
  }

  function sanitizeCustomAsset(raw) {
    const norm = normalizeSymbol(raw.symbol || raw.id);
    if (!norm) return null;
    const price = Number(raw.seedPrice) > 0 ? Number(raw.seedPrice) : 10;
    const dec = typeof raw.decimals === 'number' ? raw.decimals : inferDecimals(price);
    return {
      id: norm.id,
      symbol: norm.symbol,
      display: raw.display || norm.display,
      name: (raw.name || norm.base).trim().slice(0, 24),
      shortName: (raw.shortName || norm.base).toUpperCase().slice(0, 8),
      decimals: dec,
      seedPrice: price,
      volPerBar: Number(raw.volPerBar) > 0 ? Number(raw.volPerBar) : 0.0085,
      unit: norm.base,
      note: raw.note || `Binance ${norm.symbol}`,
      builtin: false
    };
  }

  function createFeedManager({ onUpdate, onStatus, initialCustomAssets = [] }) {
    const data = {};
    const htf1h = {};
    const htf4h = {};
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

    function seedAssetData(asset) {
      if (!data[asset.id] || data[asset.id].length < 20) {
        data[asset.id] = generateSeedCandles(asset, MAX_BARS);
      }
      if (!htf1h[asset.id] || htf1h[asset.id].length < 20) {
        htf1h[asset.id] = generateSeedHTF(asset, 60);
      }
      if (!htf4h[asset.id] || htf4h[asset.id].length < 20) {
        htf4h[asset.id] = generateSeedHTF(asset, 240);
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
      ASSETS.forEach(seedAssetData);
    }

    syncCustomAssets(initialCustomAssets);

    function stopAll() {
      if (ws) {
        try { ws.onclose = null; ws.close(); } catch (_) {}
        ws = null;
      }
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
      onUpdate?.(data, changed, htf1h, htf4h);
    }

    async function refreshHTF(targetAssets = ASSETS) {
      try {
        await Promise.all(
          targetAssets.map(async (asset) => {
            try {
              const [b1h, b4h] = await Promise.all([
                fetchBinanceKlines(asset.symbol, '1h', HTF_BARS),
                fetchBinanceKlines(asset.symbol, '4h', HTF_BARS)
              ]);
              if (b1h.length >= 22) htf1h[asset.id] = b1h;
              if (b4h.length >= 22) htf4h[asset.id] = b4h;
            } catch (_) {}
          })
        );
      } catch (_) {}
    }

    function startHTFSchedule() {
      if (htfTimerId) clearInterval(htfTimerId);
      htfTimerId = setInterval(() => {
        if (!paused && !document.hidden && mode === 'auto') {
          refreshHTF(ASSETS).then(() => onUpdate?.(data, null, htf1h, htf4h));
        }
      }, 15 * 60 * 1000);
    }

    function startSimLoop(reason = 'Demo · Eco 6s') {
      stopAll();
      onStatus?.({ live: false, label: reason });
      onUpdate?.(data, null, htf1h, htf4h);
      if (paused) return;
      const interval = eco ? 6000 : 2800;
      timerId = setInterval(() => {
        if (paused || document.hidden) return;
        for (const asset of ASSETS) {
          seedAssetData(asset);
          advanceSimulatedCandle(asset, data[asset.id]);
          const lastPrice = data[asset.id][data[asset.id].length - 1].close;
          const h1 = htf1h[asset.id][htf1h[asset.id].length - 1];
          const h4 = htf4h[asset.id][htf4h[asset.id].length - 1];
          if (h1) { h1.close = lastPrice; h1.high = Math.max(h1.high, lastPrice); h1.low = Math.min(h1.low, lastPrice); }
          if (h4) { h4.close = lastPrice; h4.high = Math.max(h4.high, lastPrice); h4.low = Math.min(h4.low, lastPrice); }
        }
        onUpdate?.(data, null, htf1h, htf4h);
      }, interval);
    }

    function startEcoRestLoop() {
      stopAll();
      liveActive = true;
      onStatus?.({ live: true, label: `Live · Eco 30s (${ASSETS.length})` });
      timerId = setInterval(async () => {
        if (paused || document.hidden) return;
        const snapshot = ASSETS.slice();
        const changed = [];
        await Promise.all(
          snapshot.map(async (asset) => {
            try {
              const incoming = await fetchBinanceKlines(asset.symbol, '15m', 12);
              if (!incoming || !incoming.length) return;
              if (!data[asset.id]) data[asset.id] = [];
              const target = data[asset.id];
              for (const bar of incoming) {
                const last = target[target.length - 1];
                if (last && last.time === bar.time) target[target.length - 1] = bar;
                else if (!last || bar.time > last.time) {
                  target.push(bar);
                  if (target.length > MAX_BARS) target.shift();
                }
              }
              const lp = target[target.length - 1].close;
              const h1 = htf1h[asset.id]?.[htf1h[asset.id].length - 1];
              const h4 = htf4h[asset.id]?.[htf4h[asset.id].length - 1];
              if (h1) h1.close = lp;
              if (h4) h4.close = lp;
              changed.push(asset.id);
            } catch (_) {}
          })
        );
        if (changed.length) onUpdate?.(data, changed, htf1h, htf4h);
      }, 30000);
      startHTFSchedule();
    }

    function startWebSocket() {
      const streams = ASSETS.map((a) => `${a.symbol.toLowerCase()}@kline_15m`).join('/');
      const wsUrl = `wss://stream.binance.com:9443/stream?streams=${streams}`;
      const throttleMs = eco ? 4000 : 1600;
      try {
        ws = new WebSocket(wsUrl);
        ws.onopen = () => {
          liveActive = true;
          onStatus?.({ live: true, label: `Live · Binance (${ASSETS.length})` });
          startHTFSchedule();
        };
        ws.onmessage = (evt) => {
          if (paused || document.hidden) return;
          try {
            const msg = JSON.parse(evt.data);
            const k = msg?.data?.k;
            if (!k) return;
            const asset = ASSETS.find((a) => a.symbol === k.s);
            if (!asset) return;
            if (!data[asset.id]) data[asset.id] = [];
            const candles = data[asset.id];
            const bar = {
              time: Number(k.t),
              open: Number(k.o),
              high: Number(k.h),
              low: Number(k.l),
              close: Number(k.c),
              volume: Number(k.v)
            };
            const last = candles[candles.length - 1];
            if (last && last.time === bar.time) candles[candles.length - 1] = bar;
            else {
              candles.push(bar);
              if (candles.length > MAX_BARS) candles.shift();
            }
            const h1 = htf1h[asset.id]?.[htf1h[asset.id].length - 1];
            const h4 = htf4h[asset.id]?.[htf4h[asset.id].length - 1];
            if (h1) h1.close = bar.close;
            if (h4) h4.close = bar.close;
            dirtyAssets.add(asset.id);
            if (Date.now() - lastEmit >= throttleMs) flushDirty();
          } catch (_) {}
        };
        ws.onerror = () => {
          if (!liveActive) startSimLoop('Demo (offline)');
        };
        ws.onclose = () => {
          if (!paused && mode === 'auto' && liveActive) {
            liveActive = false;
            onStatus?.({ live: false, label: 'Reconnecting…' });
            reconnectTimer = setTimeout(() => {
              if (!paused && mode === 'auto') start(mode, eco);
            }, 8000);
          }
        };
      } catch (_) {
        startSimLoop('Demo (offline)');
      }
    }

    async function start(nextMode = mode, nextEco = eco) {
      mode = nextMode;
      eco = nextEco;
      paused = false;
      stopAll();
      if (mode === 'sim') {
        startSimLoop(eco ? 'Demo · Eco 6s' : 'Demo · 2.8s');
        return;
      }
      onStatus?.({ live: false, label: 'Connecting…' });
      try {
        const snapshot = ASSETS.slice();
        let anyOk = false;
        await Promise.all(
          snapshot.map(async (asset) => {
            try {
              const rows = await fetchBinanceKlines(asset.symbol, '15m', MAX_BARS);
              if (rows && rows.length >= 55) {
                data[asset.id] = rows;
                asset.decimals = inferDecimals(rows[rows.length - 1].close);
                asset.seedPrice = rows[rows.length - 1].close;
                anyOk = true;
              }
            } catch (_) {}
          })
        );
        if (!anyOk) throw new Error('Offline');
        await refreshHTF(snapshot);
        onUpdate?.(data, null, htf1h, htf4h);
        if (eco) startEcoRestLoop();
        else startWebSocket();
      } catch (_) {
        startSimLoop(eco ? 'Demo · Eco 6s' : 'Demo (offline)');
      }
    }

    async function validateAndAddAsset(rawSymbol, { customName = '', fallbackPrice = 0 } = {}) {
      if (ASSETS.length >= MAX_ASSETS) {
        return { ok: false, error: `Watchlist full (max ${MAX_ASSETS} coins to save battery). Remove one first.` };
      }
      const norm = normalizeSymbol(rawSymbol);
      if (!norm) {
        return { ok: false, error: 'Enter a valid symbol like SOL, XRP, DOGE, or PEPE.' };
      }
      if (ASSETS.some((a) => a.symbol === norm.symbol || a.id === norm.id)) {
        return { ok: false, error: `${norm.base} (${norm.symbol}) is already in your watchlist.` };
      }

      const popular = POPULAR_COINS.find((p) => p.symbol === norm.base);
      let asset = sanitizeCustomAsset({
        id: norm.id,
        symbol: norm.symbol,
        display: norm.display,
        name: customName || popular?.name || norm.base,
        shortName: norm.base,
        seedPrice: Number(fallbackPrice) > 0 ? Number(fallbackPrice) : (popular?.seed || 10),
        note: `Binance ${norm.symbol}`
      });

      if (mode === 'auto') {
        try {
          const rows15 = await fetchBinanceKlines(norm.symbol, '15m', MAX_BARS);
          if (!rows15 || rows15.length < 55) {
            return { ok: false, error: `Not enough 15m history on Binance for ${norm.symbol}.` };
          }
          const lastPrice = rows15[rows15.length - 1].close;
          asset.seedPrice = lastPrice;
          asset.decimals = inferDecimals(lastPrice);
          asset.note = `Binance ${norm.symbol}`;
          data[asset.id] = rows15;

          // Fetch 1H/4H trend snapshots in parallel (best-effort)
          await refreshHTF([asset]);
          seedAssetData(asset);
        } catch (err) {
          if (err.invalidSymbol) {
            return { ok: false, error: `${norm.symbol} not found on Binance Spot. Try another ticker or pair.` };
          }
          // Network/offline fallback: let user add it in simulated mode
          asset.decimals = inferDecimals(asset.seedPrice);
          asset.note = 'Simulated demo (offline)';
          seedAssetData(asset);
        }
      } else {
        asset.decimals = inferDecimals(asset.seedPrice);
        asset.note = 'Simulated demo';
        seedAssetData(asset);
      }

      ASSETS.push(asset);
      // If using live WebSocket, reconnect to subscribe the new coin stream
      if (!paused && mode === 'auto' && !eco && liveActive) {
        startWebSocket();
      } else if (liveActive && mode === 'auto' && eco) {
        onStatus?.({ live: true, label: `Live · Eco 30s (${ASSETS.length})` });
      }
      onUpdate?.(data, [asset.id], htf1h, htf4h);
      return { ok: true, asset, simulated: asset.note.includes('Simulated') };
    }

    function removeAsset(assetId) {
      const idx = ASSETS.findIndex((a) => a.id === assetId && !a.builtin);
      if (idx === -1) return false;
      ASSETS.splice(idx, 1);
      delete data[assetId];
      delete htf1h[assetId];
      delete htf4h[assetId];
      if (!paused && mode === 'auto' && !eco && liveActive) {
        startWebSocket();
      } else if (liveActive && mode === 'auto' && eco) {
        onStatus?.({ live: true, label: `Live · Eco 30s (${ASSETS.length})` });
      }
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
      start(mode, eco);
    }

    return {
      start,
      stop: stopAll,
      pause,
      resume,
      setEco: (flag) => {
        if (eco !== flag) {
          eco = flag;
          if (!paused) start(mode, eco);
        }
      },
      syncCustomAssets,
      validateAndAddAsset,
      removeAsset,
      getAssets: () => ASSETS,
      getData: () => data,
      getHTF1h: () => htf1h,
      getHTF4h: () => htf4h,
      isLive: () => liveActive
    };
  }

  global.MarketFeed = {
    DEFAULT_ASSETS,
    ASSETS,
    POPULAR_COINS,
    MAX_BARS,
    HTF_BARS,
    MAX_ASSETS,
    inferDecimals,
    normalizeSymbol,
    createFeedManager,
    generateSeedCandles,
    generateSeedHTF
  };
})(window);
