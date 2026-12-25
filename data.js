/**
 * Aurum Signals — Low-Battery, Low-Storage Market Data Adapter (15m + 1H + 4H)
 * Connects to Binance public REST + WebSocket streams for real-time 15m candles
 * on BTCUSDT, ETHUSDT, and PAXGUSDT (spot gold proxy).
 * Optimizations:
 *  - Compact 96-bar 15m window (24h) + 60-bar 1H/4H trend snapshots refreshed only every 15 min
 *  - Eco mode uses 30s REST polling instead of persistent WebSocket (saves iPhone radio battery)
 *  - Automatic sleep/pause when backgrounded (visibilitychange / pagehide)
 *  - Throttled WebSocket emissions in Standard mode
 */
(function (global) {
  'use strict';

  const MAX_BARS = 96;
  const HTF_BARS = 60;

  const ASSETS = [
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
      note: 'PAXG gold proxy'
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
      note: 'Binance BTCUSDT'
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
      note: 'Binance ETHUSDT'
    }
  ];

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
    const baseSeed = asset.id === 'XAUUSD' ? 20261224 : asset.id === 'BTCUSD' ? 991423 : 774312;
    const rng = createRng(baseSeed + seedOffset);
    const intervalMs = intervalMin * 60 * 1000;
    const nowAligned = Math.floor(Date.now() / intervalMs) * intervalMs;
    const scaleVol = asset.volPerBar * Math.sqrt(intervalMin / 15);
    const candles = [];
    let price = asset.seedPrice * (1 - trendBias * count * 0.16);
    const regimeOffset = asset.id === 'XAUUSD' ? 0.2 : asset.id === 'BTCUSD' ? 1.1 : 3.9;

    for (let i = count - 1; i >= 0; i--) {
      const time = nowAligned - i * intervalMs;
      const phase = ((count - i) / count) * Math.PI * 2.6 + regimeOffset;
      const drift = Math.sin(phase) * scaleVol * 0.35 + trendBias;
      const open = price;
      const close = Math.max(open * 0.6, open * (1 + drift + gaussian(rng) * scaleVol));
      const high = Math.max(open, close) + Math.abs(gaussian(rng)) * scaleVol * 0.5 * open;
      const low = Math.min(open, close) - Math.abs(gaussian(rng)) * scaleVol * 0.5 * open;
      const baseVol = (asset.id === 'BTCUSD' ? 420 : asset.id === 'ETHUSD' ? 3800 : 190) * (intervalMin / 15);
      candles.push({
        time,
        open: Number(open.toFixed(asset.decimals)),
        high: Number(high.toFixed(asset.decimals)),
        low: Number(low.toFixed(asset.decimals)),
        close: Number(close.toFixed(asset.decimals)),
        volume: Math.round(baseVol * (0.65 + rng() * 0.8))
      });
      price = close;
    }

    const scale = asset.seedPrice / candles[candles.length - 1].close;
    for (const c of candles) {
      c.open = Number((c.open * scale).toFixed(asset.decimals));
      c.high = Number((c.high * scale).toFixed(asset.decimals));
      c.low = Number((c.low * scale).toFixed(asset.decimals));
      c.close = Number((c.close * scale).toFixed(asset.decimals));
    }
    return candles;
  }

  function generateSeedCandles(asset, count = MAX_BARS) {
    return generateSeedSeries(asset, count, 15, 0, 0);
  }

  function generateSeedHTF(asset, intervalMin) {
    // Give realistic directional HTF bias for demo mode (Gold bullish, BTC bullish, ETH bearish)
    const bias =
      asset.id === 'XAUUSD' ? 0.0005 :
      asset.id === 'BTCUSD' ? 0.0008 :
      -0.0009;
    return generateSeedSeries(asset, HTF_BARS, intervalMin, intervalMin * 17, bias);
  }

  function advanceSimulatedCandle(asset, candles) {
    const intervalMs = 15 * 60 * 1000;
    const last = candles[candles.length - 1];
    const nowBucket = Math.floor(Date.now() / intervalMs) * intervalMs;
    const randNorm = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
    const tickVol = asset.volPerBar * 0.22;

    if (nowBucket > last.time) {
      const open = last.close;
      const close = Math.max(open * 0.85, open * (1 + randNorm() * tickVol));
      candles.push({
        time: nowBucket,
        open: Number(open.toFixed(asset.decimals)),
        high: Number(Math.max(open, close).toFixed(asset.decimals)),
        low: Number(Math.min(open, close).toFixed(asset.decimals)),
        close: Number(close.toFixed(asset.decimals)),
        volume: Math.max(10, Math.round(last.volume * 0.15))
      });
      if (candles.length > MAX_BARS) candles.shift();
    } else {
      const drift = Math.sin(Date.now() / 42000 + asset.seedPrice) * tickVol * 0.18;
      const nextClose = Math.max(last.open * 0.92, last.close * (1 + drift + randNorm() * tickVol));
      last.close = Number(nextClose.toFixed(asset.decimals));
      if (last.close > last.high) last.high = last.close;
      if (last.close < last.low) last.low = last.close;
      last.volume += Math.max(1, Math.round(Math.random() * 14));
    }
  }

  async function fetchBinanceKlines(symbol, interval = '15m', limit = MAX_BARS) {
    const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json();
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

  function createFeedManager({ onUpdate, onStatus }) {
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

    for (const asset of ASSETS) {
      data[asset.id] = generateSeedCandles(asset, MAX_BARS);
      htf1h[asset.id] = generateSeedHTF(asset, 60);
      htf4h[asset.id] = generateSeedHTF(asset, 240);
    }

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

    async function refreshHTF() {
      try {
        await Promise.all(
          ASSETS.map(async (asset) => {
            const [b1h, b4h] = await Promise.all([
              fetchBinanceKlines(asset.symbol, '1h', HTF_BARS),
              fetchBinanceKlines(asset.symbol, '4h', HTF_BARS)
            ]);
            if (b1h.length >= 22) htf1h[asset.id] = b1h;
            if (b4h.length >= 22) htf4h[asset.id] = b4h;
          })
        );
      } catch (_) {}
    }

    function startHTFSchedule() {
      if (htfTimerId) clearInterval(htfTimerId);
      // Only refresh 1H & 4H trend candles once every 15 minutes (~3 KB, negligible battery)
      htfTimerId = setInterval(() => {
        if (!paused && !document.hidden && mode === 'auto') {
          refreshHTF().then(() => onUpdate?.(data, null, htf1h, htf4h));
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
          advanceSimulatedCandle(asset, data[asset.id]);
          // Keep HTF latest close synced to live 15m tick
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
      onStatus?.({ live: true, label: 'Live · Eco 30s' });
      timerId = setInterval(async () => {
        if (paused || document.hidden) return;
        try {
          const results = await Promise.all(
            ASSETS.map((a) => fetchBinanceKlines(a.symbol, '15m', 12))
          );
          const changed = [];
          ASSETS.forEach((asset, idx) => {
            const incoming = results[idx];
            if (!incoming || !incoming.length) return;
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
            const h1 = htf1h[asset.id][htf1h[asset.id].length - 1];
            const h4 = htf4h[asset.id][htf4h[asset.id].length - 1];
            if (h1) h1.close = lp;
            if (h4) h4.close = lp;
            changed.push(asset.id);
          });
          if (changed.length) onUpdate?.(data, changed, htf1h, htf4h);
        } catch (_) {}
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
          onStatus?.({ live: true, label: 'Live · Binance 15m' });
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
            const h1 = htf1h[asset.id][htf1h[asset.id].length - 1];
            const h4 = htf4h[asset.id][htf4h[asset.id].length - 1];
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
        const results = await Promise.all(
          ASSETS.map((a) => fetchBinanceKlines(a.symbol, '15m', MAX_BARS))
        );
        ASSETS.forEach((asset, idx) => {
          if (results[idx] && results[idx].length >= 55) data[asset.id] = results[idx];
        });
        await refreshHTF();
        onUpdate?.(data, null, htf1h, htf4h);
        if (eco) startEcoRestLoop();
        else startWebSocket();
      } catch (_) {
        startSimLoop(eco ? 'Demo · Eco 6s' : 'Demo (offline)');
      }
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
      getData: () => data,
      getHTF1h: () => htf1h,
      getHTF4h: () => htf4h,
      isLive: () => liveActive
    };
  }

  global.MarketFeed = {
    ASSETS,
    MAX_BARS,
    HTF_BARS,
    createFeedManager,
    generateSeedCandles,
    generateSeedHTF
  };
})(window);
