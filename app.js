(function () {
  'use strict';

  const STORAGE_KEY = 'aurum_signals_state_v2';
  const STARTING_CASH = 10000;
  const MAX_ALERTS = 10;
  const MAX_HISTORY = 100;
  const ASSETS = window.MarketFeed.ASSETS;
  const POPULAR_COINS = window.MarketFeed.POPULAR_COINS || [];
  const MAX_ASSETS = window.MarketFeed.MAX_ASSETS || 12;

  const DEFAULT_SETTINGS = {
    slMult: 1.5,
    tp1Mult: 2.25,
    tp2Mult: 3.75,
    minConfidence: 55,
    mtfFilter: '1h_4h', // '1h_4h' | '1h' | 'off'
    timeframe: '15m',
    riskPct: 1.0,
    feedMode: 'auto',
    eco: true,
    sound: true,
    theme: 'dark',
    tgEnabled: false,
    tgToken: '',
    tgChat: '',
    tgWebhook: '',
    tgStrong: true,
    tgTpSl: true,
    tgHtf: false
  };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('aurum_signals_state_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          cash: typeof parsed.cash === 'number' ? parsed.cash : STARTING_CASH,
          positions: Array.isArray(parsed.positions) ? parsed.positions : [],
          history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY) : [],
          alerts: Array.isArray(parsed.alerts) ? parsed.alerts.slice(0, MAX_ALERTS) : [],
          customAssets: Array.isArray(parsed.customAssets) ? parsed.customAssets : [],
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) }
        };
      }
    } catch (_) {}
    return {
      cash: STARTING_CASH,
      positions: [],
      history: [],
      alerts: [],
      customAssets: [],
      settings: { ...DEFAULT_SETTINGS }
    };
  }

  let state = loadState();
  let selectedAssetId = 'XAUUSD';
  let ticketAssetId = 'XAUUSD';
  let ticketSide = 'LONG';
  let activeTab = 'signals';
  let historyFilter = 'ALL';
  let activeTimeframe = state.settings.timeframe || '15m';
  let showEMA = true;
  let showBB = false;
  let showSR = true;
  let showLevels = true;
  let showRSI = true;
  let zoomBars = 64; // Zoomable visible candle window (28..180)
  let hoverIdx = null;
  let signals = {};
  let lastSignalActions = {};
  let lastHTFTrends = {};
  let feedData = {};
  let htf1hData = {};
  let htf4hData = {};
  let htf1dData = {};
  let toastTimer = null;

  function saveState() {
    try {
      state.alerts = state.alerts.slice(0, MAX_ALERTS);
      state.history = state.history.slice(0, MAX_HISTORY);
      const payload = JSON.stringify(state);
      localStorage.setItem(STORAGE_KEY, payload);
      const kb = (payload.length / 1024).toFixed(1);
      const el = $('storage-usage');
      if (el) el.textContent = `Storage: ${kb} KB`;
    } catch (_) {}
  }

  const $ = (id) => document.getElementById(id);

  function getAsset(id) {
    return ASSETS.find((a) => a.id === id) || ASSETS[0];
  }

  function decimalsFor(assetOrId, priceHint = null) {
    const asset = typeof assetOrId === 'string' ? ASSETS.find((a) => a.id === assetOrId) : assetOrId;
    if (asset && typeof asset.decimals === 'number') return asset.decimals;
    if (priceHint !== null) return window.MarketFeed.inferDecimals(priceHint);
    return 2;
  }

  function fmtMoney(v, decimals = 2) {
    const abs = Math.abs(v);
    const str = abs.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
    return `${v < 0 ? '-' : ''}$${str}`;
  }

  function fmtSignedMoney(v) {
    return `${v >= 0 ? '+' : '-'}$${Math.abs(v).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  }

  function fmtPrice(v, decimals = null) {
    const num = Number(v);
    const d = decimals !== null ? decimals : window.MarketFeed.inferDecimals(num);
    return `$${num.toLocaleString('en-US', {
      minimumFractionDigits: d,
      maximumFractionDigits: d
    })}`;
  }

  function fmtCompactNum(v) {
    const num = Number(v);
    if (!Number.isFinite(num)) return '—';
    if (num >= 10000) return num.toFixed(0);
    if (num >= 100) return num.toFixed(1);
    if (num >= 1) return num.toFixed(2);
    if (num >= 0.01) return num.toFixed(4);
    if (num >= 0.0001) return num.toFixed(6);
    return num.toFixed(8).replace(/0+$/, '');
  }

  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function playChime(bullish = true) {
    if (!state.settings.sound) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(bullish ? 660 : 440, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(bullish ? 880 : 330, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
      setTimeout(() => ctx.close().catch(() => {}), 360);
    } catch (_) {}
  }

  function maybeNotify(title, body) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      new Notification(title, { body, icon: './icons/icon-192.png' });
    } catch (_) {}
  }

  async function sendTelegramAlert(text, { force = false, payload = null } = {}) {
    const s = state.settings;
    if (!force && !s.tgEnabled) return { ok: false, skipped: true };
    const webhook = (s.tgWebhook || '').trim();
    const token = (s.tgToken || '').trim();
    const chatId = (s.tgChat || '').trim();

    if (webhook) {
      try {
        const res = await fetch(webhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload || { text, source: 'Aurum Signals', time: new Date().toISOString() })
        });
        return { ok: res.ok, status: res.status };
      } catch (err) {
        return { ok: false, error: err.message || 'Network/CORS error' };
      }
    }

    if (!token || !chatId) {
      return { ok: false, error: 'Missing Bot Token or Chat ID' };
    }

    try {
      const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true
        })
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) return { ok: true };
      return { ok: false, error: json.description || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: err.message || 'Network error' };
    }
  }

  function badgeClass(action) {
    if (action.includes('BUY') || action === 'BULL') return 'tag-bull';
    if (action.includes('SELL') || action === 'BEAR') return 'tag-bear';
    return 'tag-wait';
  }

  function shortBadge(action) {
    if (action === 'STRONG BUY') return 'S-BUY';
    if (action === 'BUY') return 'BUY';
    if (action === 'STRONG SELL') return 'S-SELL';
    if (action === 'SELL') return 'SELL';
    return 'WAIT';
  }

  function getUnrealizedPnL(pos, price) {
    const diff = pos.side === 'LONG' ? price - pos.entry : pos.entry - price;
    return diff * pos.qty;
  }

  function getTotalEquity() {
    let unrealized = 0;
    for (const pos of state.positions) {
      const sig = signals[pos.assetId];
      if (sig) unrealized += getUnrealizedPnL(pos, sig.price);
    }
    return state.cash + unrealized;
  }

  function computeSignals(changedIds = null) {
    const targetAssets = changedIds
      ? ASSETS.filter((a) => changedIds.includes(a.id))
      : ASSETS;

    for (const asset of targetAssets) {
      const candles = feedData[asset.id];
      if (!candles || candles.length < 55) continue;
      const sig = window.SignalEngine.analyze(candles, {
        slMult: state.settings.slMult,
        tp1Mult: state.settings.tp1Mult,
        tp2Mult: state.settings.tp2Mult,
        minConfidence: state.settings.minConfidence,
        decimals: asset.decimals,
        timeframe: activeTimeframe,
        candles1h: htf1hData[asset.id] || null,
        candles4h: htf4hData[asset.id] || null,
        candles1d: htf1dData[asset.id] || null,
        mtfFilter: state.settings.mtfFilter
      });
      if (!sig) continue;
      signals[asset.id] = sig;

      const htfKey = `${sig.mtf.h1.trend}/${sig.mtf.h4.trend}`;
      const prevHtf = lastHTFTrends[asset.id];
      if (prevHtf && prevHtf !== htfKey) {
        if (state.settings.tgHtf && state.settings.tgEnabled) {
          sendTelegramAlert(
            `<b>${asset.display} HTF Trend Flip</b>\n1H: ${sig.mtf.h1.trend} · 4H: ${sig.mtf.h4.trend}\nExit Guidance: ${sig.mtf.exitBias}\nPrice: ${fmtPrice(sig.price, asset.decimals)}`
          );
        }
      }
      lastHTFTrends[asset.id] = htfKey;

      const prevAction = lastSignalActions[asset.id];
      if (prevAction && prevAction !== sig.action && sig.action !== 'WAIT') {
        state.alerts.unshift({
          id: `${asset.id}-${Date.now()}`,
          assetId: asset.id,
          shortName: asset.shortName,
          decimals: asset.decimals,
          action: sig.action,
          price: sig.price,
          tp1: sig.tp1,
          sl: sig.sl,
          confidence: sig.confidence,
          h1: sig.mtf.h1.trend,
          h4: sig.mtf.h4.trend,
          time: Date.now()
        });
        state.alerts = state.alerts.slice(0, MAX_ALERTS);
        saveState();

        if (sig.action.startsWith('STRONG')) {
          playChime(sig.action.includes('BUY'));
          maybeNotify(
            `${asset.shortName}: ${sig.action} (${sig.confidence}%)`,
            `1H ${sig.mtf.h1.trend} · 4H ${sig.mtf.h4.trend} | E ${fmtPrice(sig.entry, asset.decimals)} TP1 ${fmtPrice(sig.tp1, asset.decimals)} SL ${fmtPrice(sig.sl, asset.decimals)}`
          );
          if (state.settings.tgStrong) {
            sendTelegramAlert(
              `<b>${asset.display} — ${sig.action} (${sig.confidence}%)</b>\n` +
              `Timeframes: 15m · 1H ${sig.mtf.h1.trend} · 4H ${sig.mtf.h4.trend}\n` +
              `Entry: <code>${fmtPrice(sig.entry, asset.decimals)}</code>\n` +
              `TP1: <code>${fmtPrice(sig.tp1, asset.decimals)}</code> (1:${sig.rr1.toFixed(2)})\n` +
              `TP2: <code>${fmtPrice(sig.tp2, asset.decimals)}</code> (1:${sig.rr2.toFixed(2)})\n` +
              `SL: <code>${fmtPrice(sig.sl, asset.decimals)}</code> (${sig.riskPct.toFixed(2)}% risk)`,
              {
                payload: {
                  type: 'STRONG_SIGNAL',
                  asset: asset.display,
                  action: sig.action,
                  confidence: sig.confidence,
                  entry: sig.entry,
                  tp1: sig.tp1,
                  tp2: sig.tp2,
                  sl: sig.sl,
                  h1: sig.mtf.h1.trend,
                  h4: sig.mtf.h4.trend
                }
              }
            );
          }
          showToast(`${asset.shortName} ${sig.action} @ ${fmtPrice(sig.entry, asset.decimals)}`);
        }
      } else if (!prevAction && state.alerts.length < 3) {
        state.alerts.push({
          id: `${asset.id}-init`,
          assetId: asset.id,
          shortName: asset.shortName,
          decimals: asset.decimals,
          action: sig.action,
          price: sig.price,
          tp1: sig.tp1,
          sl: sig.sl,
          confidence: sig.confidence,
          h1: sig.mtf.h1.trend,
          h4: sig.mtf.h4.trend,
          time: Date.now()
        });
      }
      lastSignalActions[asset.id] = sig.action;
    }
  }

  function checkAutoTriggers() {
    let changed = false;
    const remaining = [];
    for (const pos of state.positions) {
      const sig = signals[pos.assetId];
      if (!sig) {
        remaining.push(pos);
        continue;
      }
      const p = sig.price;
      let hit = null;
      if (pos.side === 'LONG') {
        if (p <= pos.sl) hit = { reason: 'SL HIT', exitPrice: pos.sl };
        else if (p >= pos.tp) hit = { reason: 'TP HIT', exitPrice: pos.tp };
      } else {
        if (p >= pos.sl) hit = { reason: 'SL HIT', exitPrice: pos.sl };
        else if (p <= pos.tp) hit = { reason: 'TP HIT', exitPrice: pos.tp };
      }
      if (hit) {
        const pnl = getUnrealizedPnL(pos, hit.exitPrice);
        const dec = decimalsFor(pos.assetId, pos.entry);
        state.cash += pnl;
        state.history.unshift({
          ...pos,
          exitPrice: hit.exitPrice,
          closedAt: Date.now(),
          reason: hit.reason,
          pnl
        });
        playChime(pnl >= 0);
        if (state.settings.tgTpSl) {
          sendTelegramAlert(
            `<b>${pos.shortName} ${hit.reason} (${pos.side})</b>\n` +
            `Entry: <code>${fmtPrice(pos.entry, dec)}</code> → Exit: <code>${fmtPrice(hit.exitPrice, dec)}</code>\n` +
            `P&amp;L: <b>${fmtSignedMoney(pnl)}</b>`
          );
        }
        showToast(`${pos.shortName} ${hit.reason}: ${fmtSignedMoney(pnl)}`);
        changed = true;
      } else {
        remaining.push(pos);
      }
    }
    if (changed) {
      state.positions = remaining;
      saveState();
    }
  }

  function getAsset24hChange(assetId) {
    const candles = feedData[assetId];
    if (!candles || candles.length < 2) return 0;
    const open = candles[0].open;
    const close = candles[candles.length - 1].close;
    return open > 0 ? ((close - open) / open) * 100 : 0;
  }

  function renderAssetStrip() {
    const el = $('asset-strip');
    el.innerHTML = ASSETS.map((asset) => {
      const sig = signals[asset.id];
      const chg = getAsset24hChange(asset.id);
      const isActive = asset.id === selectedAssetId;
      const action = sig ? sig.action : 'WAIT';
      const mtfMini = sig ? `1H:${sig.mtf.h1.trend[0]} 4H:${sig.mtf.h4.trend[0]}` : '';
      return `
        <button class="asset-card ${isActive ? 'active' : ''}" data-asset="${asset.id}" role="tab" aria-selected="${isActive}">
          <div class="asset-top">
            <span class="asset-name">${asset.shortName}</span>
            <span class="asset-tag ${badgeClass(action)}">${shortBadge(action)}</span>
          </div>
          <div class="asset-price num">${sig ? fmtPrice(sig.price, asset.decimals) : '—'}</div>
          <div class="asset-chg num ${chg >= 0 ? 'pos' : 'neg'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% <span class="muted">${mtfMini}</span></div>
        </button>
      `;
    }).join('');
    el.querySelectorAll('.asset-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedAssetId = btn.dataset.asset;
        hoverIdx = null;
        renderAll();
      });
    });
  }

  function renderTicketAssets() {
    const wrap = $('ticket-asset-seg');
    if (!wrap) return;
    wrap.innerHTML = ASSETS.map((a) =>
      `<button data-asset="${a.id}" class="${a.id === ticketAssetId ? 'active' : ''}">${a.shortName}</button>`
    ).join('');
    wrap.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => syncTicketFromSignal(b.dataset.asset));
    });
  }

  function renderHistoryFilters() {
    const wrap = $('history-filters');
    if (!wrap) return;
    const baseFilters = [
      { id: 'ALL', label: 'All' },
      { id: 'WIN', label: 'Wins' },
      { id: 'LOSS', label: 'Losses' },
      ...ASSETS.map((a) => ({ id: a.id, label: a.shortName }))
    ];
    if (!baseFilters.some((f) => f.id === historyFilter)) historyFilter = 'ALL';
    wrap.innerHTML = baseFilters.map((f) =>
      `<button class="chip-toggle ${historyFilter === f.id ? 'active' : ''}" data-filter="${f.id}">${f.label}</button>`
    ).join('');
    wrap.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        historyFilter = b.dataset.filter;
        renderHistory();
      });
    });
  }

  function renderWatchlistManager() {
    const el = $('watchlist-items');
    const countEl = $('wl-count');
    if (countEl) countEl.textContent = ASSETS.length;
    if (!el) return;

    el.innerHTML = ASSETS.map((a) => {
      const sig = signals[a.id];
      const hasOpen = state.positions.some((p) => p.assetId === a.id);
      return `
        <div class="wl-row">
          <div class="wl-left">
            <div class="wl-title">${a.shortName} <span class="muted">· ${a.symbol}</span></div>
            <div class="wl-sub num">${sig ? fmtPrice(sig.price, a.decimals) : '—'} · ${a.name}${hasOpen ? ' · Open trade' : ''}</div>
          </div>
          ${a.builtin
            ? '<span class="muted">Default</span>'
            : `<button class="chip-toggle danger-chip" data-remove-asset="${a.id}">Remove</button>`
          }
        </div>
      `;
    }).join('');

    el.querySelectorAll('[data-remove-asset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.removeAsset;
        const asset = getAsset(id);
        if (state.positions.some((p) => p.assetId === id)) {
          showToast(`Close open ${asset.shortName} position before removing`);
          return;
        }
        window.MarketFeed && feed.removeAsset(id);
        state.customAssets = state.customAssets.filter((c) => c.id !== id && c.symbol !== id);
        delete signals[id];
        delete lastSignalActions[id];
        delete lastHTFTrends[id];
        if (selectedAssetId === id) selectedAssetId = ASSETS[0].id;
        if (ticketAssetId === id) ticketAssetId = ASSETS[0].id;
        saveState();
        syncTicketFromSignal(ticketAssetId);
        renderAll();
        showToast(`Removed ${asset.shortName} from watchlist`);
      });
    });
  }

  function renderPopularCoins() {
    const grid = $('popular-coins-grid');
    if (!grid) return;
    const mkChip = (c) => {
      const exists = ASSETS.some((a) => a.symbol === `${c.symbol}USDT` || a.shortName === c.symbol);
      const label = c.category === 'forex' ? `${c.symbol}/USD` : c.symbol;
      return `<button type="button" class="pop-chip" data-pop-sym="${c.symbol}" data-pop-name="${c.name}" data-pop-seed="${c.seed}" ${exists ? 'disabled' : ''}>${exists ? '✓ ' : '+ '}${label}</button>`;
    };
    const forex = POPULAR_COINS.filter((c) => c.category === 'forex');
    const crypto = POPULAR_COINS.filter((c) => c.category !== 'forex');
    grid.innerHTML = `
      <div style="width:100%" class="cat-label">Crypto</div>
      ${crypto.map(mkChip).join('')}
      <div style="width:100%" class="cat-label">Forex (Live Spot)</div>
      ${forex.map(mkChip).join('')}
    `;
    grid.querySelectorAll('.pop-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleAddCoin(btn.dataset.popSym, btn.dataset.popName, Number(btn.dataset.popSeed));
      });
    });
  }

  function openAddCoinModal() {
    $('add-coin-msg').textContent = '';
    $('add-coin-msg').className = 'modal-msg';
    $('inp-coin-symbol').value = '';
    $('inp-coin-name').value = '';
    $('inp-coin-price').value = '';
    renderPopularCoins();
    $('add-coin-modal').classList.add('open');
    setTimeout(() => $('inp-coin-symbol').focus(), 100);
  }

  function closeAddCoinModal() {
    $('add-coin-modal').classList.remove('open');
  }

  async function handleAddCoin(rawSymbol, customName = '', fallbackPrice = 0) {
    const msgEl = $('add-coin-msg');
    const submitBtn = $('btn-submit-coin');
    msgEl.className = 'modal-msg';
    msgEl.textContent = 'Validating on Binance & fetching 15m/1H/4H data…';
    submitBtn.disabled = true;

    const res = await feed.validateAndAddAsset(rawSymbol, { customName, fallbackPrice });
    submitBtn.disabled = false;

    if (!res.ok) {
      msgEl.className = 'modal-msg err';
      msgEl.textContent = res.error;
      return;
    }

    const asset = res.asset;
    state.customAssets.push({
      id: asset.id,
      symbol: asset.symbol,
      display: asset.display,
      name: asset.name,
      shortName: asset.shortName,
      decimals: asset.decimals,
      seedPrice: asset.seedPrice,
      note: asset.note
    });
    saveState();

    selectedAssetId = asset.id;
    ticketAssetId = asset.id;
    hoverIdx = null;
    computeSignals([asset.id]);
    syncTicketFromSignal(asset.id);
    renderPopularCoins();
    renderAll();

    msgEl.className = 'modal-msg ok';
    msgEl.textContent = res.simulated
      ? `Added ${asset.shortName} (demo mode — offline)`
      : `Added ${asset.display} @ ${fmtPrice(asset.seedPrice, asset.decimals)}`;

    showToast(`Added ${asset.shortName} to watchlist`);
    setTimeout(() => {
      closeAddCoinModal();
      if (activeTab !== 'signals') $('tab-signals').click();
    }, 650);
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function getCanvasDPR() {
    return state.settings.eco
      ? Math.min(window.devicePixelRatio || 1, 1.25)
      : Math.min(window.devicePixelRatio || 1, 2);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function fmtAxisTime(ts) {
    const d = new Date(ts);
    if (activeTimeframe === '1d' || activeTimeframe === '1w') {
      return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }
    if (activeTimeframe === '4h') {
      return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function renderRSIChart(startIdx, visibleLen, sig) {
    const wrap = $('rsi-wrap');
    if (!wrap) return;
    wrap.hidden = !showRSI;
    if (!showRSI || document.hidden || activeTab !== 'signals') return;
    const canvas = $('rsi-chart');
    if (!canvas || !sig.series?.rsi) return;

    const dpr = getCanvasDPR();
    const width = wrap.clientWidth;
    const height = Math.max(54, wrap.clientHeight - 4);
    if (!width || !height) return;
    const tw = Math.round(width * dpr), th = Math.round(height * dpr);
    if (canvas.width !== tw || canvas.height !== th) { canvas.width = tw; canvas.height = th; }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padL = 4, padR = sig.price < 0.01 ? 82 : 70, padT = 8, padB = 8;
    const plotW = width - padL - padR, plotH = height - padT - padB;
    const yOf = (v) => padT + ((100 - Math.max(0, Math.min(100, v))) / 100) * plotH;
    const stepX = plotW / Math.max(1, visibleLen);

    ctx.clearRect(0, 0, width, height);
    // 70 / 30 shaded guide lines
    ctx.strokeStyle = cssVar('--border');
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    [30, 50, 70].forEach((lv) => {
      const y = yOf(lv);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(width - padR, y); ctx.stroke();
    });
    ctx.setLineDash([]);

    ctx.fillStyle = cssVar('--text-dim');
    ctx.font = '9px "SF Mono", ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('70', width - padR + 7, yOf(70));
    ctx.fillText('30', width - padR + 7, yOf(30));

    // RSI 14 line
    const rsiColor = cssVar('--gold');
    ctx.strokeStyle = rsiColor;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < visibleLen; i++) {
      const v = sig.series.rsi[startIdx + i];
      if (v === null || v === undefined) continue;
      const x = padL + i * stepX + stepX / 2;
      if (!started) { ctx.moveTo(x, yOf(v)); started = true; } else ctx.lineTo(x, yOf(v));
    }
    ctx.stroke();

    ctx.fillStyle = sig.rsi >= 70 ? cssVar('--bear') : sig.rsi <= 30 ? cssVar('--bull') : rsiColor;
    ctx.font = 'bold 9.5px "SF Mono", ui-monospace, Menlo, monospace';
    ctx.fillText(`RSI ${sig.rsi.toFixed(1)}`, width - padR + 7, yOf(50));
  }

  function renderCandleChart() {
    if (document.hidden || activeTab !== 'signals') return;
    const canvas = $('candle-chart');
    if (!canvas) return;
    const wrap = canvas.parentElement;
    const dpr = getCanvasDPR();
    const width = wrap.clientWidth;
    const height = wrap.clientHeight;
    if (!width || !height) return;

    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const asset = getAsset(selectedAssetId);
    const allCandles = feedData[selectedAssetId] || [];
    const sig = signals[selectedAssetId];
    const visibleCount = Math.min(allCandles.length, Math.max(28, zoomBars));
    const startIdx = Math.max(0, allCandles.length - visibleCount);
    const candles = allCandles.slice(startIdx);
    if (!candles.length || !sig) return;

    const padLeft = 4;
    const padRight = sig.price < 0.01 ? 82 : 70;
    const padTop = 14;
    const padBottom = 22;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    let minP = Infinity;
    let maxP = -Infinity;
    let maxV = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
      if (c.volume > maxV) maxV = c.volume;
    }
    if (showBB && sig.series?.bbUpper) {
      for (let i = 0; i < candles.length; i++) {
        const up = sig.series.bbUpper[startIdx + i];
        const lo = sig.series.bbLower[startIdx + i];
        if (up !== null && up > maxP) maxP = up;
        if (lo !== null && lo < minP) minP = lo;
      }
    }
    if (showLevels) {
      minP = Math.min(minP, sig.sl, sig.tp1);
      maxP = Math.max(maxP, sig.sl, sig.tp1);
      const span = maxP - minP;
      if (sig.tp2 <= maxP + span * 0.45 && sig.tp2 >= minP - span * 0.45) {
        minP = Math.min(minP, sig.tp2);
        maxP = Math.max(maxP, sig.tp2);
      }
    }
    const padP = (maxP - minP) * 0.09 || asset.seedPrice * 0.004;
    minP -= padP;
    maxP += padP;

    const yOf = (p) => padTop + ((maxP - p) / (maxP - minP)) * plotH;
    const stepX = plotW / candles.length;
    const bodyW = Math.max(1.8, Math.min(9, stepX * 0.65));

    const cBull = cssVar('--bull');
    const cBear = cssVar('--bear');
    const cGold = cssVar('--gold');
    const cE21 = cssVar('--ema21');
    const cE50 = cssVar('--ema50');
    const cE200 = document.documentElement.getAttribute('data-theme') === 'light' ? '#334155' : '#cbd5e1';
    const cBB = '#38bdf8';
    const cBorder = cssVar('--border');
    const cMuted = cssVar('--text-dim');
    const cText = cssVar('--text');
    const cBg = cssVar('--surface');

    ctx.clearRect(0, 0, width, height);

    ctx.font = '10px "SF Mono", ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const ratio = i / 4;
      const p = maxP - (maxP - minP) * ratio;
      const y = Math.round(padTop + plotH * ratio) + 0.5;
      ctx.strokeStyle = cBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight + 4, y);
      ctx.stroke();
      ctx.fillStyle = cMuted;
      ctx.fillText(fmtCompactNum(p), width - padRight + 7, y);
    }

    // Historical S/R Zones
    if (showSR && sig.structure) {
      const zones = [
        ...(sig.structure.resistances || []).slice(0, 2).map((z) => ({ p: z.price, col: 'rgba(239,68,68,0.14)', line: 'rgba(239,68,68,0.45)' })),
        ...(sig.structure.supports || []).slice(0, 2).map((z) => ({ p: z.price, col: 'rgba(16,185,129,0.13)', line: 'rgba(16,185,129,0.45)' }))
      ];
      for (const z of zones) {
        const y = yOf(z.p);
        if (y < padTop || y > padTop + plotH) continue;
        ctx.fillStyle = z.col;
        ctx.fillRect(padLeft, y - 4, plotW, 8);
        ctx.strokeStyle = z.line;
        ctx.lineWidth = 0.8;
        ctx.beginPath(); ctx.moveTo(padLeft, y); ctx.lineTo(width - padRight, y); ctx.stroke();
      }
    }

    // Volume bars
    const volH = plotH * 0.16;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const x = padLeft + i * stepX + stepX / 2;
      const h = maxV > 0 ? (c.volume / maxV) * volH : 0;
      ctx.fillStyle = c.close >= c.open ? 'rgba(16,185,129,0.16)' : 'rgba(239,68,68,0.16)';
      ctx.fillRect(x - bodyW / 2, padTop + plotH - h, bodyW, h);
    }

    const drawSeries = (arr, color, lineW, dash = []) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineW;
      if (dash.length) ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < candles.length; i++) {
        const val = arr[startIdx + i];
        if (val === null || val === undefined) continue;
        const x = padLeft + i * stepX + stepX / 2;
        const y = yOf(val);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    // Bollinger Bands (20, 2)
    if (showBB && sig.series?.bbUpper) {
      drawSeries(sig.series.bbUpper, cBB, 0.9, [3, 3]);
      drawSeries(sig.series.bbLower, cBB, 0.9, [3, 3]);
    }

    // Candles
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const x = padLeft + i * stepX + stepX / 2;
      const isUp = c.close >= c.open;
      ctx.strokeStyle = isUp ? cBull : cBear;
      ctx.fillStyle = isUp ? cBull : cBear;
      ctx.lineWidth = Math.max(0.9, Math.min(1.3, stepX * 0.25));
      ctx.beginPath();
      ctx.moveTo(x, yOf(c.high));
      ctx.lineTo(x, yOf(c.low));
      ctx.stroke();
      const yOpen = yOf(c.open);
      const yClose = yOf(c.close);
      ctx.fillRect(x - bodyW / 2, Math.min(yOpen, yClose), bodyW, Math.max(1.3, Math.abs(yClose - yOpen)));
    }

    // EMA Ribbon (9, 21, 50, 200)
    if (showEMA && sig.series) {
      if (sig.series.ema200) drawSeries(sig.series.ema200, cE200, 1.45);
      drawSeries(sig.series.ema50, cE50, 1.15);
      drawSeries(sig.series.ema21, cE21, 1.25);
      drawSeries(sig.series.ema9, cGold, 1.35);
    }

    if (showLevels) {
      const levelsToDraw = [
        { label: 'TP2', price: sig.tp2, color: cBull, dash: [3, 3], alpha: 0.75 },
        { label: 'TP1', price: sig.tp1, color: cBull, dash: [5, 3], alpha: 1 },
        { label: 'ENT', price: sig.entry, color: cGold, dash: [2, 3], alpha: 0.9 },
        { label: 'SL', price: sig.sl, color: cBear, dash: [5, 3], alpha: 1 }
      ];
      const pillW = padRight - 8;
      for (const lv of levelsToDraw) {
        const y = yOf(lv.price);
        if (y < padTop - 6 || y > padTop + plotH + 6) continue;
        ctx.save();
        ctx.globalAlpha = lv.alpha;
        ctx.strokeStyle = lv.color;
        ctx.lineWidth = 1.15;
        ctx.setLineDash(lv.dash);
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(width - padRight + 4, y);
        ctx.stroke();
        ctx.restore();

        const pillH = 15;
        const px = width - padRight + 5;
        ctx.fillStyle = lv.color;
        roundRect(ctx, px, y - pillH / 2, pillW, pillH, 4);
        ctx.fill();
        ctx.fillStyle = lv.label === 'SL' ? '#ffffff' : '#0b0e13';
        ctx.font = 'bold 8.5px "SF Mono", ui-monospace, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`${lv.label} ${fmtCompactNum(lv.price)}`, px + pillW / 2, y + 0.5);
      }
    }

    ctx.fillStyle = cMuted;
    ctx.font = '10px "SF Mono", ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    for (const idx of [0, Math.floor(candles.length / 2), candles.length - 1]) {
      const c = candles[idx];
      if (!c) continue;
      const x = Math.max(24, Math.min(width - padRight - 14, padLeft + idx * stepX + stepX / 2));
      ctx.fillText(fmtAxisTime(c.time), x, height - 8);
    }

    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length) {
      const c = candles[hoverIdx];
      const cx = padLeft + hoverIdx * stepX + stepX / 2;
      const cy = yOf(c.close);
      ctx.save();
      ctx.strokeStyle = cText;
      ctx.globalAlpha = 0.35;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, padTop);
      ctx.lineTo(cx, padTop + plotH);
      ctx.moveTo(padLeft, cy);
      ctx.lineTo(width - padRight, cy);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = cText;
      ctx.strokeStyle = cBg;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      $('chart-ohlc').textContent =
        `${fmtAxisTime(c.time)}  O ${fmtCompactNum(c.open)}  H ${fmtCompactNum(c.high)}  L ${fmtCompactNum(c.low)}  C ${fmtCompactNum(c.close)}`;
    } else {
      const e200Txt = sig.ema200Value ? `  ·  E200 ${fmtCompactNum(sig.ema200Value)}` : '';
      $('chart-ohlc').textContent =
        `RSI ${sig.rsi.toFixed(1)}  ·  ADX ${sig.adx.toFixed(0)}${e200Txt}`;
    }

    renderRSIChart(startIdx, candles.length, sig);
  }

  function renderSignalPanel() {
    const asset = getAsset(selectedAssetId);
    const sig = signals[selectedAssetId];
    if (!sig) return;

    const dec = asset.decimals;
    const chg = getAsset24hChange(selectedAssetId);
    $('chart-price').textContent = fmtPrice(sig.price, dec);
    const deltaEl = $('chart-delta');
    deltaEl.textContent = `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% (24h)`;
    deltaEl.className = `delta-badge num ${chg >= 0 ? 'tag-bull' : 'tag-bear'}`;
    $('chart-atr').textContent = `ATR ${fmtPrice(sig.atr, dec)} (${sig.atrPct.toFixed(2)}%)`;

    $('sig-subtitle').textContent = `${asset.display} · 15m ${asset.note}`;
    const badge = $('sig-badge');
    badge.textContent = sig.action === 'WAIT' && sig.mtf.status === 'filtered' ? 'WAIT (MTF)' : sig.action;
    badge.className = `signal-badge ${badgeClass(sig.action)}`;
    $('sig-conf').textContent = `${sig.confidence}% confidence`;

    const scoreEl = $('sig-score');
    scoreEl.textContent = `${sig.score >= 0 ? '+' : ''}${sig.score}`;
    scoreEl.className = `score-val num ${sig.score >= 20 ? 'pos' : sig.score <= -20 ? 'neg' : ''}`;

    const bar = $('sig-conf-bar');
    bar.style.width = `${sig.confidence}%`;
    bar.style.background = sig.action.includes('BUY')
      ? 'var(--bull)'
      : sig.action.includes('SELL')
      ? 'var(--bear)'
      : 'var(--warn)';

    const c15 = sig.rawAction.includes('BUY') ? 'pos' : sig.rawAction.includes('SELL') ? 'neg' : '';
    const m15 = $('mtf-15m');
    m15.textContent = shortBadge(sig.rawAction);
    m15.className = c15;

    const tfMeta = window.MarketFeed.getTimeframeMeta(activeTimeframe);
    if ($('header-tf-pill')) $('header-tf-pill').textContent = tfMeta.label;
    if ($('mtf-active-k')) $('mtf-active-k').textContent = tfMeta.label;
    document.querySelectorAll('#tf-bar .tf-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.tf === activeTimeframe)
    );

    const setTrendChip = (id, t) => {
      const el = $(id);
      if (!el) return;
      el.textContent = t;
      el.className = t === 'BULL' ? 'pos' : t === 'BEAR' ? 'neg' : 'muted';
    };
    setTrendChip('mtf-1h', sig.mtf.h1.trend);
    setTrendChip('mtf-4h', sig.mtf.h4.trend);
    setTrendChip('mtf-1d', sig.mtf.d1 ? sig.mtf.d1.trend : '—');
    const ex = $('mtf-exit');
    ex.textContent = sig.mtf.exitBias;
    ex.className = sig.mtf.exitBias === 'EXIT LONGS' ? 'neg' : sig.mtf.exitBias === 'EXIT SHORTS' ? 'pos' : '';

    const note = $('mtf-note');
    note.textContent = sig.mtf.message;
    note.className = `mtf-note ${sig.mtf.status === 'filtered' ? 'warn' : sig.mtf.status === 'aligned' && sig.action !== 'WAIT' ? 'ok' : ''}`;

    $('lvl-entry').textContent = fmtPrice(sig.entry, dec);
    $('lvl-entry-sub').textContent = `${sig.side} · ${tfMeta.label}`;
    $('lvl-tp1').textContent = fmtPrice(sig.tp1, dec);
    $('lvl-rr1').textContent = `1 : ${sig.rr1.toFixed(2)} R`;
    $('lvl-tp2').textContent = fmtPrice(sig.tp2, dec);
    $('lvl-rr2').textContent = `1 : ${sig.rr2.toFixed(2)} R`;
    if ($('lvl-tp3')) $('lvl-tp3').textContent = fmtPrice(sig.tp3, dec);
    if ($('lvl-rr3')) $('lvl-rr3').textContent = `(1 : ${sig.rr3.toFixed(2)} R)`;
    $('lvl-sl').textContent = fmtPrice(sig.sl, dec);
    $('lvl-sl-sub').textContent = `${sig.riskPct.toFixed(2)}% risk`;
    $('sig-updated').textContent = `Updated ${fmtTime(Date.now())}`;

    // Populate Historical Trend & Backtest Review Card
    const barsCount = (feedData[selectedAssetId] || []).length;
    if ($('hist-bars-label')) $('hist-bars-label').textContent = `${barsCount} ${tfMeta.label} bars scanned`;
    if (sig.structure && $('hist-struct')) {
      const st = sig.structure;
      $('hist-struct').textContent = st.trend;
      $('hist-struct').className = `hist-v ${st.trend === 'UPTREND' ? 'pos' : st.trend === 'DOWNTREND' ? 'neg' : ''}`;
      $('hist-event').textContent = st.event !== 'NONE' ? st.event : st.label;
      if ($('hist-hl')) $('hist-hl').textContent = fmtCompactNum(st.windowHigh);
      if ($('hist-hl-sub')) $('hist-hl-sub').textContent = `Low ${fmtCompactNum(st.windowLow)} (${st.distFromHighPct.toFixed(1)}%)`;
      if ($('sr-pills')) {
        const resPills = (st.resistances || []).slice(0, 2).map((z) =>
          `<span class="sr-pill res num">R ${fmtPrice(z.price, dec)} · ${z.touches}×</span>`
        );
        const supPills = (st.supports || []).slice(0, 2).map((z) =>
          `<span class="sr-pill sup num">S ${fmtPrice(z.price, dec)} · ${z.touches}×</span>`
        );
        $('sr-pills').innerHTML = (resPills.concat(supPills)).join('') || '<span class="muted">No clustered historical pivots yet</span>';
      }
    }
    if ($('hist-adx')) {
      $('hist-adx').textContent = `${sig.adx.toFixed(1)}`;
      $('hist-adx').className = `hist-v num ${sig.adx >= 25 ? (sig.plusDI >= sig.minusDI ? 'pos' : 'neg') : ''}`;
      $('hist-adx-sub').textContent = sig.adxRegime;
    }
    if (sig.backtest && $('hist-wr')) {
      const bt = sig.backtest;
      $('hist-wr').textContent = bt.winRate !== null ? `${bt.winRate}% · ${bt.verdict}` : bt.verdict;
      $('hist-wr').className = `hist-v num ${bt.verdict === 'STRONG EDGE' || bt.verdict === 'FAVORABLE' ? 'pos' : bt.verdict === 'LOW EDGE' ? 'neg' : ''}`;
      $('hist-wr-sub').textContent = bt.resolved > 0
        ? `${bt.wins}W / ${bt.losses}L (${bt.avgReturnPct >= 0 ? '+' : ''}${bt.avgReturnPct.toFixed(2)}% avg)`
        : `${bt.matches} matching past bars`;
    }

    const tradeBtn = $('btn-paper-trade');
    tradeBtn.textContent = `Paper ${sig.side} ${asset.shortName}`;
    tradeBtn.className = `btn btn-primary ${sig.side === 'LONG' ? 'long-btn' : 'short-btn'}`;

    $('factors-list').innerHTML = sig.factors.map((f) => {
      const cls = f.bias === 'bull' ? 'tag-bull' : f.bias === 'bear' ? 'tag-bear' : 'tag-wait';
      return `
        <div class="factor-row">
          <div class="factor-left">
            <div class="factor-name">${f.label}</div>
            <div class="factor-detail">${f.detail}</div>
          </div>
          <span class="factor-pill num ${cls}">${f.value}</span>
        </div>
      `;
    }).join('');

    $('alert-log').innerHTML = state.alerts.length
      ? state.alerts.slice(0, 8).map((a) => {
          const ad = decimalsFor(a.assetId, a.price);
          return `
            <div class="alert-item">
              <div>
                <div><strong>${a.shortName}</strong> · <span class="${a.action.includes('BUY') ? 'pos' : a.action.includes('SELL') ? 'neg' : ''}">${a.action}</span> (${a.confidence}%) ${a.h1 ? `<span class="muted">1H:${a.h1[0]} 4H:${a.h4[0]}</span>` : ''}</div>
                <div class="alert-meta num">Entry ${fmtPrice(a.price, ad)} · TP1 ${fmtPrice(a.tp1, ad)} · SL ${fmtPrice(a.sl, ad)}</div>
              </div>
              <span class="muted num">${fmtTime(a.time)}</span>
            </div>
          `;
        }).join('')
      : '<div class="empty-state">Watching 15m + 1H/4H candles for aligned signals…</div>';
  }

  function syncTicketFromSignal(assetId = ticketAssetId, sideOverride = null) {
    const asset = getAsset(assetId);
    const sig = signals[asset.id];
    if (!sig) return;
    ticketAssetId = asset.id;
    ticketSide = sideOverride || sig.side;

    renderTicketAssets();
    document.querySelectorAll('#ticket-side-seg button').forEach((b) =>
      b.classList.toggle('active', b.dataset.side === ticketSide)
    );

    const dec = asset.decimals;
    const riskDist = Math.abs(sig.entry - sig.sl);
    $('inp-entry').value = sig.entry.toFixed(dec);
    if (ticketSide === sig.side) {
      $('inp-sl').value = sig.sl.toFixed(dec);
      $('inp-tp').value = sig.tp1.toFixed(dec);
    } else if (ticketSide === 'LONG') {
      $('inp-sl').value = (sig.entry - riskDist).toFixed(dec);
      $('inp-tp').value = (sig.entry + riskDist * (state.settings.tp1Mult / state.settings.slMult)).toFixed(dec);
    } else {
      $('inp-sl').value = (sig.entry + riskDist).toFixed(dec);
      $('inp-tp').value = (sig.entry - riskDist * (state.settings.tp1Mult / state.settings.slMult)).toFixed(dec);
    }
    updateTicketCalculations();
  }

  function updateTicketCalculations() {
    const equity = Math.max(0, getTotalEquity());
    const riskPct = Number($('inp-risk').value) || 1;
    const riskAmt = equity * (riskPct / 100);
    const entry = Number($('inp-entry').value) || 0;
    const sl = Number($('inp-sl').value) || 0;
    const tp = Number($('inp-tp').value) || 0;
    const lev = Number($('inp-lev').value) || 1;

    $('risk-pct-label').textContent = `${riskPct.toFixed(1)}% (${fmtMoney(riskAmt)})`;
    const riskPerUnit = Math.abs(entry - sl);
    const rewardPerUnit = Math.abs(tp - entry);
    const qty = riskPerUnit > 0 ? riskAmt / riskPerUnit : 0;
    const notional = qty * entry;
    const margin = lev > 0 ? notional / lev : notional;
    const rr = riskPerUnit > 0 ? rewardPerUnit / riskPerUnit : 0;

    const asset = getAsset(ticketAssetId);
    const qtyStr = qty >= 1000 ? qty.toLocaleString('en-US', { maximumFractionDigits: 0 }) : qty >= 1 ? qty.toFixed(2) : qty.toFixed(4);
    $('calc-qty').textContent = qty > 0 ? `${qtyStr} ${asset.unit}` : '—';
    $('calc-margin').textContent = margin > 0 ? fmtMoney(margin) : '—';
    $('calc-rr').textContent = rr > 0 ? `1 : ${rr.toFixed(2)}` : '—';

    const openBtn = $('btn-open-position');
    openBtn.textContent = `Open Paper ${ticketSide}`;
    openBtn.className = `btn btn-primary ${ticketSide === 'LONG' ? 'long-btn' : 'short-btn'}`;
  }

  function renderPortfolio() {
    let unrealized = 0;
    for (const pos of state.positions) {
      const sig = signals[pos.assetId];
      if (sig) unrealized += getUnrealizedPnL(pos, sig.price);
    }
    const realized = state.history.reduce((acc, t) => acc + t.pnl, 0);
    const equity = state.cash + unrealized;

    $('pf-equity').textContent = fmtMoney(equity);
    const unEl = $('pf-unrealized');
    unEl.textContent = fmtSignedMoney(unrealized);
    unEl.className = `stat-v num ${unrealized >= 0 ? 'pos' : 'neg'}`;
    const reEl = $('pf-realized');
    reEl.textContent = fmtSignedMoney(realized);
    reEl.className = `stat-v num ${realized >= 0 ? 'pos' : 'neg'}`;
    $('ticket-avail').textContent = `Cash: ${fmtMoney(state.cash)}`;
    $('open-count').textContent = state.positions.length;
    renderTicketAssets();

    const navBadge = $('nav-open-badge');
    navBadge.textContent = state.positions.length;
    navBadge.hidden = state.positions.length === 0;

    const list = $('positions-list');
    if (!state.positions.length) {
      list.innerHTML = '<div class="empty-state">No open paper positions yet. Tap "Paper Trade This Signal" on the Signals tab to test a setup risk-free.</div>';
      return;
    }

    list.innerHTML = state.positions.map((pos) => {
      const sig = signals[pos.assetId];
      const mark = sig ? sig.price : pos.entry;
      const dec = decimalsFor(pos.assetId, pos.entry);
      const pnl = getUnrealizedPnL(pos, mark);
      const pct = pos.margin > 0 ? (pnl / pos.margin) * 100 : 0;
      const totalSpan = Math.abs(pos.tp - pos.sl) || 1;
      const progress = pos.side === 'LONG'
        ? ((mark - pos.sl) / totalSpan) * 100
        : ((pos.sl - mark) / totalSpan) * 100;
      const clampedProg = Math.max(0, Math.min(100, progress));
      const exitWarn = sig && (
        (pos.side === 'LONG' && sig.mtf.exitBias === 'EXIT LONGS') ||
        (pos.side === 'SHORT' && sig.mtf.exitBias === 'EXIT SHORTS')
      );
      const qtyStr = pos.qty >= 1000 ? pos.qty.toLocaleString('en-US', { maximumFractionDigits: 0 }) : pos.qty >= 1 ? pos.qty.toFixed(2) : pos.qty.toFixed(4);

      return `
        <div class="pos-card">
          <div class="pos-head">
            <div class="pos-title">
              <span class="asset-tag ${pos.side === 'LONG' ? 'tag-bull' : 'tag-bear'}">${pos.side} ${pos.leverage}×</span>
              <span>${pos.shortName}</span>
              ${exitWarn ? '<span class="asset-tag tag-wait">HTF EXIT WARN</span>' : ''}
            </div>
            <div class="pos-pnl num ${pnl >= 0 ? 'pos' : 'neg'}">
              ${fmtSignedMoney(pnl)} <span class="muted">(${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)</span>
            </div>
          </div>
          <div class="pos-levels num">
            <div>Entry<strong>${fmtPrice(pos.entry, dec)}</strong></div>
            <div>Mark<strong>${fmtPrice(mark, dec)}</strong></div>
            <div>Size<strong>${qtyStr}</strong></div>
            <div>SL<strong class="neg">${fmtPrice(pos.sl, dec)}</strong></div>
            <div>TP<strong class="pos">${fmtPrice(pos.tp, dec)}</strong></div>
            <div>Risk<strong>${fmtMoney(pos.riskAmt)}</strong></div>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${clampedProg}%; background:${pnl >= 0 ? 'var(--bull)' : 'var(--bear)'}"></div>
          </div>
          <div class="pos-actions">
            <button data-be="${pos.id}">SL → Breakeven</button>
            <button class="close-btn" data-close="${pos.id}">Close Now</button>
          </div>
        </div>
      `;
    }).join('');

    list.querySelectorAll('[data-be]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pos = state.positions.find((p) => p.id === btn.dataset.be);
        if (!pos) return;
        pos.sl = pos.entry;
        saveState();
        showToast(`${pos.shortName} SL moved to breakeven`);
        renderPortfolio();
      });
    });

    list.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = state.positions.findIndex((p) => p.id === btn.dataset.close);
        if (idx === -1) return;
        const pos = state.positions[idx];
        const mark = signals[pos.assetId]?.price || pos.entry;
        const pnl = getUnrealizedPnL(pos, mark);
        state.cash += pnl;
        state.history.unshift({
          ...pos,
          exitPrice: mark,
          closedAt: Date.now(),
          reason: 'MANUAL',
          pnl
        });
        state.positions.splice(idx, 1);
        saveState();
        showToast(`Closed ${pos.shortName}: ${fmtSignedMoney(pnl)}`);
        renderAll();
      });
    });
  }

  function renderHistory() {
    renderHistoryFilters();
    const h = state.history;
    const wins = h.filter((t) => t.pnl > 0);
    const losses = h.filter((t) => t.pnl <= 0);
    const grossWin = wins.reduce((a, t) => a + t.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
    const netPnl = h.reduce((a, t) => a + t.pnl, 0);

    $('stat-winrate').textContent = h.length ? `${Math.round((wins.length / h.length) * 100)}%` : '—';
    $('stat-trades').textContent = h.length;
    $('stat-pf').textContent = grossLoss > 0 ? (grossWin / grossLoss).toFixed(2) : grossWin > 0 ? '∞' : '—';

    let peak = STARTING_CASH;
    let eq = STARTING_CASH;
    let maxDD = 0;
    const curve = [STARTING_CASH];
    for (const t of [...h].reverse()) {
      eq += t.pnl;
      curve.push(eq);
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxDD) maxDD = dd;
    }
    $('stat-dd').textContent = `${maxDD.toFixed(1)}%`;
    const eqEl = $('eq-change');
    eqEl.textContent = fmtSignedMoney(netPnl);
    eqEl.className = `num ${netPnl >= 0 ? 'pos' : 'neg'}`;

    renderEquityCurve(curve);

    const filtered = h.filter((t) => {
      if (historyFilter === 'ALL') return true;
      if (historyFilter === 'WIN') return t.pnl > 0;
      if (historyFilter === 'LOSS') return t.pnl <= 0;
      return t.assetId === historyFilter;
    });

    const list = $('history-list');
    if (!filtered.length) {
      list.innerHTML = '<div class="empty-state">No closed trades match this filter yet.</div>';
      return;
    }

    list.innerHTML = filtered.map((t) => {
      const dec = decimalsFor(t.assetId, t.entry);
      return `
        <div class="alert-item">
          <div>
            <div>
              <strong>${t.shortName}</strong>
              <span class="asset-tag ${t.side === 'LONG' ? 'tag-bull' : 'tag-bear'}">${t.side}</span>
              <span class="muted">${t.reason}</span>
            </div>
            <div class="alert-meta num">${fmtPrice(t.entry, dec)} → ${fmtPrice(t.exitPrice, dec)} · ${fmtTime(t.closedAt)}</div>
          </div>
          <div class="num strong ${t.pnl >= 0 ? 'pos' : 'neg'}">${fmtSignedMoney(t.pnl)}</div>
        </div>
      `;
    }).join('');
  }

  function renderEquityCurve(curve) {
    if (document.hidden || activeTab !== 'history') return;
    const canvas = $('equity-chart');
    if (!canvas) return;
    const wrap = canvas.parentElement;
    const dpr = getCanvasDPR();
    const width = wrap.clientWidth;
    const height = wrap.clientHeight;
    if (!width || !height) return;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const minV = Math.min(...curve) * 0.996;
    const maxV = Math.max(...curve) * 1.004;
    const pad = 16;
    const plotW = width - pad * 2;
    const plotH = height - pad * 2;
    const xOf = (i) => pad + (curve.length <= 1 ? plotW / 2 : (i / (curve.length - 1)) * plotW);
    const yOf = (v) => pad + ((maxV - v) / Math.max(1, maxV - minV)) * plotH;
    const positive = curve[curve.length - 1] >= curve[0];
    const lineColor = cssVar(positive ? '--bull' : '--bear');
    const cBorder = cssVar('--border');

    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = cBorder;
    ctx.lineWidth = 1;
    const baseY = yOf(STARTING_CASH);
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pad, baseY);
    ctx.lineTo(width - pad, baseY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    curve.forEach((v, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(v));
      else ctx.lineTo(xOf(i), yOf(v));
    });
    if (curve.length === 1) {
      ctx.moveTo(pad, baseY);
      ctx.lineTo(width - pad, baseY);
    }
    ctx.stroke();

    const lastV = curve[curve.length - 1];
    ctx.fillStyle = lineColor;
    ctx.font = 'bold 11px "SF Mono", ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(fmtMoney(lastV), width - pad, Math.max(12, yOf(lastV) - 8));
  }

  function renderAll() {
    if (document.hidden) return;
    renderAssetStrip();
    if (activeTab === 'signals') {
      renderCandleChart();
      renderSignalPanel();
    } else if (activeTab === 'trade') {
      renderPortfolio();
    } else if (activeTab === 'history') {
      renderHistory();
    } else {
      renderWatchlistManager();
      const navBadge = $('nav-open-badge');
      navBadge.textContent = state.positions.length;
      navBadge.hidden = state.positions.length === 0;
    }
  }

  function applyThemeAndPower() {
    const { theme, eco } = state.settings;
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-power', eco ? 'eco' : 'normal');
    $('meta-theme-color').setAttribute(
      'content',
      theme === 'dark' ? (eco ? '#000000' : '#0b0e13') : '#f4f5f7'
    );
    saveState();
    renderAll();
  }

  function updateTgStatus() {
    const el = $('tg-status');
    if (!el) return;
    if (!state.settings.tgEnabled) {
      el.textContent = 'Telegram alerts paused (toggle switch ON above to activate)';
      el.className = 'muted';
    } else if (state.settings.tgWebhook) {
      el.textContent = 'Active via Custom Webhook URL';
      el.className = 'muted pos';
    } else if (state.settings.tgToken && state.settings.tgChat) {
      el.textContent = 'Active via Telegram Bot API';
      el.className = 'muted pos';
    } else {
      el.textContent = 'Enter Bot Token & Chat ID (or Webhook URL)';
      el.className = 'muted neg';
    }
  }

  function bindEvents() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', on);
        });
        document.querySelectorAll('.tab-view').forEach((v) =>
          v.classList.toggle('active', v.id === `view-${activeTab}`)
        );
        if (activeTab === 'trade') updateTicketCalculations();
        renderAll();
      });
    });

    // Add Custom Crypto modal
    $('btn-open-add-coin').addEventListener('click', openAddCoinModal);
    $('btn-settings-add-coin').addEventListener('click', openAddCoinModal);
    $('btn-close-add-coin').addEventListener('click', closeAddCoinModal);
    $('add-coin-modal').addEventListener('click', (e) => {
      if (e.target === $('add-coin-modal')) closeAddCoinModal();
    });
    $('form-add-coin').addEventListener('submit', (e) => {
      e.preventDefault();
      handleAddCoin(
        $('inp-coin-symbol').value.trim(),
        $('inp-coin-name').value.trim(),
        Number($('inp-coin-price').value) || 0
      );
    });

    $('btn-theme').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      applyThemeAndPower();
    });
    $('btn-sound').addEventListener('click', () => {
      state.settings.sound = !state.settings.sound;
      $('set-sound').checked = state.settings.sound;
      $('btn-sound').classList.toggle('muted-state', !state.settings.sound);
      saveState();
      showToast(state.settings.sound ? 'Signal chime enabled' : 'Signal chime muted');
    });

    // Dedicated Timeframe Selector Bar (5m / 15m / 1H / 4H / 1D / 1W)
    document.querySelectorAll('#tf-bar .tf-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tf = btn.dataset.tf;
        if (!tf || tf === activeTimeframe) return;
        activeTimeframe = tf;
        state.settings.timeframe = tf;
        hoverIdx = null;
        saveState();
        document.querySelectorAll('#tf-bar .tf-btn').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        try { if (navigator.vibrate) navigator.vibrate(8); } catch (_) {}
        feed.setTimeframe(tf);
        updateCountdown();
        showToast(`Switched to ${btn.textContent} chart & signals`);
      });
    });

    $('toggle-ema').addEventListener('click', (e) => {
      showEMA = !showEMA;
      e.target.classList.toggle('active', showEMA);
      renderCandleChart();
    });
    $('toggle-bb')?.addEventListener('click', (e) => {
      showBB = !showBB;
      e.target.classList.toggle('active', showBB);
      renderCandleChart();
    });
    $('toggle-sr')?.addEventListener('click', (e) => {
      showSR = !showSR;
      e.target.classList.toggle('active', showSR);
      renderCandleChart();
    });
    $('toggle-levels').addEventListener('click', (e) => {
      showLevels = !showLevels;
      e.target.classList.toggle('active', showLevels);
      renderCandleChart();
    });
    $('toggle-rsi')?.addEventListener('click', (e) => {
      showRSI = !showRSI;
      e.target.classList.toggle('active', showRSI);
      renderCandleChart();
    });
    $('btn-zoom-in')?.addEventListener('click', () => {
      zoomBars = Math.max(28, zoomBars - 18);
      hoverIdx = null;
      renderCandleChart();
    });
    $('btn-zoom-out')?.addEventListener('click', () => {
      zoomBars = Math.min(200, zoomBars + 22);
      hoverIdx = null;
      renderCandleChart();
    });

    const canvas = $('candle-chart');
    const handlePointer = (clientX) => {
      const sig = signals[selectedAssetId];
      const allCandles = feedData[selectedAssetId] || [];
      const padRight = sig && sig.price < 0.01 ? 82 : 70;
      const rect = canvas.getBoundingClientRect();
      const visibleCount = Math.min(allCandles.length, Math.max(28, zoomBars));
      const plotW = rect.width - padRight - 4;
      const rel = clientX - rect.left - 4;
      if (rel < 0 || rel > plotW) { hoverIdx = null; renderCandleChart(); return; }
      hoverIdx = Math.max(0, Math.min(visibleCount - 1, Math.floor((rel / plotW) * visibleCount)));
      renderCandleChart();
    };
    canvas.addEventListener('mousemove', (e) => handlePointer(e.clientX));
    canvas.addEventListener('mouseleave', () => { hoverIdx = null; renderCandleChart(); });
    canvas.addEventListener('touchmove', (e) => {
      if (e.touches[0]) handlePointer(e.touches[0].clientX);
    }, { passive: true });
    canvas.addEventListener('touchend', () => { hoverIdx = null; renderCandleChart(); });

    $('btn-paper-trade').addEventListener('click', () => {
      syncTicketFromSignal(selectedAssetId);
      $('tab-trade').click();
    });

    $('btn-copy-signal').addEventListener('click', async () => {
      const asset = getAsset(selectedAssetId);
      const sig = signals[selectedAssetId];
      if (!sig) return;
      const d = asset.decimals;
      const tfLabel = window.MarketFeed.getTimeframeMeta(activeTimeframe).label;
      const text =
        `${asset.display} (${tfLabel}) — ${sig.action} (${sig.confidence}%)\n` +
        `Structure: ${sig.structure?.trend || '—'} · ADX: ${sig.adx.toFixed(0)} · Edge: ${sig.backtest?.winRate ?? '—'}%\n` +
        `HTF: 1H ${sig.mtf.h1.trend} · 4H ${sig.mtf.h4.trend} · 1D ${sig.mtf.d1?.trend || '—'}\n` +
        `Entry: ${fmtPrice(sig.entry, d)}\nTP1: ${fmtPrice(sig.tp1, d)} (1:${sig.rr1.toFixed(2)})\n` +
        `TP2: ${fmtPrice(sig.tp2, d)} (1:${sig.rr2.toFixed(2)})\nTP3: ${fmtPrice(sig.tp3, d)} (1:${sig.rr3.toFixed(2)})\nSL: ${fmtPrice(sig.sl, d)}`;
      try {
        await navigator.clipboard.writeText(text);
        showToast('Signal levels copied');
      } catch (_) {
        showToast('Copy unavailable on this browser');
      }
    });

    document.querySelectorAll('#ticket-side-seg button').forEach((b) => {
      b.addEventListener('click', () => syncTicketFromSignal(ticketAssetId, b.dataset.side));
    });
    ['inp-entry', 'inp-sl', 'inp-tp', 'inp-lev', 'inp-risk'].forEach((id) => {
      $(id).addEventListener('input', updateTicketCalculations);
    });
    $('btn-sync-signal').addEventListener('click', () => {
      syncTicketFromSignal(ticketAssetId);
      showToast('Ticket filled from live 15m signal');
    });

    $('btn-open-position').addEventListener('click', () => {
      const asset = getAsset(ticketAssetId);
      const entry = Number($('inp-entry').value);
      const sl = Number($('inp-sl').value);
      const tp = Number($('inp-tp').value);
      const lev = Number($('inp-lev').value) || 5;
      const riskPct = Number($('inp-risk').value) || 1;
      if (!entry || !sl || !tp || entry === sl) {
        showToast('Enter valid Entry, SL, and TP prices');
        return;
      }
      if (ticketSide === 'LONG' && (sl >= entry || tp <= entry)) {
        showToast('LONG needs SL below Entry and TP above Entry');
        return;
      }
      if (ticketSide === 'SHORT' && (sl <= entry || tp >= entry)) {
        showToast('SHORT needs SL above Entry and TP below Entry');
        return;
      }
      const riskAmt = Math.max(10, getTotalEquity() * (riskPct / 100));
      const qty = riskAmt / Math.abs(entry - sl);
      const margin = (qty * entry) / lev;
      if (margin > state.cash * 1.01) {
        showToast('Insufficient margin — lower risk % or raise leverage');
        return;
      }
      state.positions.unshift({
        id: `pos-${Date.now()}`,
        assetId: asset.id,
        shortName: asset.shortName,
        side: ticketSide,
        entry,
        sl,
        tp,
        qty,
        leverage: lev,
        margin,
        riskAmt,
        openedAt: Date.now()
      });
      state.settings.riskPct = riskPct;
      saveState();
      playChime(ticketSide === 'LONG');
      showToast(`Opened ${ticketSide} ${asset.shortName} @ ${fmtPrice(entry, asset.decimals)}`);
      renderPortfolio();
    });

    $('btn-export-csv').addEventListener('click', () => {
      if (!state.history.length) { showToast('No closed trades to export'); return; }
      const header = 'Asset,Side,Entry,Exit,Qty,Reason,PnL,ClosedAt\n';
      const rows = state.history.map((t) =>
        `${t.shortName},${t.side},${t.entry},${t.exitPrice},${t.qty},${t.reason},${t.pnl.toFixed(2)},${new Date(t.closedAt).toISOString()}`
      ).join('\n');
      const blob = new Blob([header + rows], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'aurum-paper-trades.csv';
      a.click();
      URL.revokeObjectURL(url);
    });

    const bindRange = (id, valId, key, suffix) => {
      const el = $(id);
      el.value = state.settings[key];
      $(valId).textContent = `${state.settings[key]}${suffix}`;
      el.addEventListener('input', () => {
        state.settings[key] = Number(el.value);
        $(valId).textContent = `${el.value}${suffix}`;
        saveState();
        computeSignals(null);
        renderAll();
      });
    };
    bindRange('set-sl-mult', 'val-sl-mult', 'slMult', '×');
    bindRange('set-tp1-mult', 'val-tp1-mult', 'tp1Mult', '×');
    bindRange('set-tp2-mult', 'val-tp2-mult', 'tp2Mult', '×');
    bindRange('set-min-conf', 'val-min-conf', 'minConfidence', '%');

    $('set-mtf-filter').value = state.settings.mtfFilter;
    $('set-mtf-filter').addEventListener('change', (e) => {
      state.settings.mtfFilter = e.target.value;
      saveState();
      computeSignals(null);
      renderAll();
      showToast(`MTF filter set to ${e.target.options[e.target.selectedIndex].text}`);
    });

    $('set-tg-enabled').checked = state.settings.tgEnabled;
    $('set-tg-token').value = state.settings.tgToken;
    $('set-tg-chat').value = state.settings.tgChat;
    $('set-tg-webhook').value = state.settings.tgWebhook;
    $('set-tg-strong').checked = state.settings.tgStrong;
    $('set-tg-tpsl').checked = state.settings.tgTpSl;
    $('set-tg-htf').checked = state.settings.tgHtf;
    updateTgStatus();

    const saveTg = () => {
      state.settings.tgEnabled = $('set-tg-enabled').checked;
      state.settings.tgToken = $('set-tg-token').value.trim();
      state.settings.tgChat = $('set-tg-chat').value.trim();
      state.settings.tgWebhook = $('set-tg-webhook').value.trim();
      state.settings.tgStrong = $('set-tg-strong').checked;
      state.settings.tgTpSl = $('set-tg-tpsl').checked;
      state.settings.tgHtf = $('set-tg-htf').checked;
      saveState();
      updateTgStatus();
    };
    ['set-tg-enabled', 'set-tg-strong', 'set-tg-tpsl', 'set-tg-htf'].forEach((id) =>
      $(id).addEventListener('change', saveTg)
    );
    $('btn-tg-save').addEventListener('click', () => {
      saveTg();
      showToast('Telegram settings saved locally');
    });
    $('btn-tg-test').addEventListener('click', async () => {
      saveTg();
      $('tg-status').textContent = 'Sending test alert…';
      const asset = getAsset(selectedAssetId);
      const sig = signals[selectedAssetId];
      const res = await sendTelegramAlert(
        `<b>Aurum Signals — Test Alert</b>\nWatchlist (${ASSETS.length}): ${ASSETS.map((a) => a.shortName).join(', ')}\nSample (${asset.shortName}): ${sig ? `${sig.action} @ ${fmtPrice(sig.entry, asset.decimals)}` : 'Ready'}`,
        { force: true }
      );
      if (res.ok) {
        $('tg-status').textContent = 'Test alert delivered!';
        $('tg-status').className = 'muted pos';
        showToast('Telegram test alert sent');
      } else {
        $('tg-status').textContent = `Failed: ${res.error || res.status || 'Unknown error'}`;
        $('tg-status').className = 'muted neg';
        showToast('Telegram alert failed — check credentials');
      }
    });

    $('set-eco').checked = state.settings.eco;
    $('set-eco').addEventListener('change', (e) => {
      state.settings.eco = e.target.checked;
      applyThemeAndPower();
      feed.setEco(state.settings.eco);
      showToast(state.settings.eco ? 'Low-Power Mode ON (OLED + 30s eco poll)' : 'Standard Mode (live WebSocket)');
    });

    $('btn-reset-params').addEventListener('click', () => {
      state.settings.slMult = DEFAULT_SETTINGS.slMult;
      state.settings.tp1Mult = DEFAULT_SETTINGS.tp1Mult;
      state.settings.tp2Mult = DEFAULT_SETTINGS.tp2Mult;
      state.settings.minConfidence = DEFAULT_SETTINGS.minConfidence;
      state.settings.mtfFilter = DEFAULT_SETTINGS.mtfFilter;
      saveState();
      $('set-sl-mult').value = state.settings.slMult;
      $('val-sl-mult').textContent = `${state.settings.slMult}×`;
      $('set-tp1-mult').value = state.settings.tp1Mult;
      $('val-tp1-mult').textContent = `${state.settings.tp1Mult}×`;
      $('set-tp2-mult').value = state.settings.tp2Mult;
      $('val-tp2-mult').textContent = `${state.settings.tp2Mult}×`;
      $('set-min-conf').value = state.settings.minConfidence;
      $('val-min-conf').textContent = `${state.settings.minConfidence}%`;
      $('set-mtf-filter').value = state.settings.mtfFilter;
      computeSignals(null);
      renderAll();
      showToast('Strategy parameters reset');
    });

    $('set-feed-mode').value = state.settings.feedMode;
    $('set-feed-mode').addEventListener('change', (e) => {
      state.settings.feedMode = e.target.value;
      saveState();
      feed.start(state.settings.feedMode, state.settings.eco);
    });

    $('set-sound').checked = state.settings.sound;
    $('btn-sound').classList.toggle('muted-state', !state.settings.sound);
    $('set-sound').addEventListener('change', (e) => {
      state.settings.sound = e.target.checked;
      $('btn-sound').classList.toggle('muted-state', !state.settings.sound);
      saveState();
    });

    $('btn-enable-notif').addEventListener('click', async () => {
      if (typeof Notification === 'undefined') {
        showToast('Notifications not supported in this browser');
        return;
      }
      const perm = await Notification.requestPermission();
      $('btn-enable-notif').textContent = perm === 'granted' ? 'Active' : 'Blocked';
      showToast(perm === 'granted' ? 'Push alerts enabled' : 'Notification permission declined');
    });

    $('btn-reset-account').addEventListener('click', () => {
      if (!confirm('Reset paper balance to $10,000 and clear positions & trade history?')) return;
      state.cash = STARTING_CASH;
      state.positions = [];
      state.history = [];
      state.alerts = [];
      saveState();
      renderAll();
      showToast('Paper account reset to $10,000');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) feed.pause();
      else feed.resume();
    });
    window.addEventListener('pagehide', () => feed.pause());
    window.addEventListener('pageshow', () => {
      if (!document.hidden) feed.resume();
    });

    window.addEventListener('resize', () => {
      if (activeTab === 'signals') renderCandleChart();
      else if (activeTab === 'history') renderHistory();
    });
  }

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  function updateCountdown() {
    const el = $('tf-countdown');
    if (!el || document.hidden || activeTab !== 'signals') return;
    const ms = window.MarketFeed.getCandleCloseRemainingMs(activeTimeframe);
    const totalSec = Math.floor(ms / 1000);
    const d = Math.floor(totalSec / 86400);
    const h = Math.floor((totalSec % 86400) / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    el.textContent = d > 0 ? `${d}d ${pad(h)}h` : h > 0 ? `${h}h ${pad(m)}m` : `${pad(m)}:${pad(s)}`;
  }

  const feed = window.MarketFeed.createFeedManager({
    initialCustomAssets: state.customAssets,
    initialTimeframe: activeTimeframe,
    onUpdate: (data, changedIds, h1, h4, d1, tf) => {
      feedData = data;
      if (h1) htf1hData = h1;
      if (h4) htf4hData = h4;
      if (d1) htf1dData = d1;
      if (tf) activeTimeframe = tf;
      computeSignals(changedIds);
      checkAutoTriggers();
      renderAll();
      if (!$('inp-entry').value) syncTicketFromSignal(selectedAssetId);
    },
    onStatus: ({ live, label }) => {
      $('feed-label').textContent = label;
      $('feed-dot').classList.toggle('live', live);
    }
  });

  // --- Native Install Banner & Visual iOS Guide ---
  let deferredPrompt = null;
  const INSTALL_DISMISS_KEY = 'aurum_install_dismissed_at';

  function isStandalone() {
    return window.navigator.standalone === true ||
      window.matchMedia('(display-mode: standalone)').matches;
  }

  function isIOSDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isInAppBrowser() {
    return /FBAN|FBAV|Instagram|WhatsApp|Telegram|Line|Twitter|MicroMessenger/i.test(navigator.userAgent);
  }

  function openInstallModal() {
    const warn = $('inapp-warning');
    if (warn) warn.classList.toggle('show', isInAppBrowser());
    $('install-modal')?.classList.add('open');
  }

  function closeInstallModal() {
    $('install-modal')?.classList.remove('open');
  }

  function maybeShowInstallBanner() {
    const banner = $('install-banner');
    if (!banner || isStandalone()) return;
    try {
      const ts = Number(localStorage.getItem(INSTALL_DISMISS_KEY) || 0);
      if (ts && Date.now() - ts < 7 * 24 * 60 * 60 * 1000) return;
    } catch (_) {}

    const sub = $('ib-sub');
    if (isInAppBrowser()) {
      if (sub) sub.textContent = 'Open in Safari to add to Home Screen';
      banner.classList.add('show');
    } else if (isIOSDevice()) {
      if (sub) sub.textContent = 'Add to iPhone Home Screen · Full-screen';
      banner.classList.add('show');
    } else if (deferredPrompt) {
      if (sub) sub.textContent = 'Install app · Full-screen · Fast';
      banner.classList.add('show');
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    maybeShowInstallBanner();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    $('install-banner')?.classList.remove('show');
    showToast('Aurum installed successfully!');
  });

  $('btn-banner-install')?.addEventListener('click', async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch (_) {}
      deferredPrompt = null;
      $('install-banner')?.classList.remove('show');
    } else {
      openInstallModal();
    }
  });

  $('btn-banner-dismiss')?.addEventListener('click', () => {
    $('install-banner')?.classList.remove('show');
    try { localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now())); } catch (_) {}
  });

  $('btn-settings-install')?.addEventListener('click', () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
    } else {
      openInstallModal();
    }
  });

  $('btn-close-install')?.addEventListener('click', closeInstallModal);
  $('btn-install-done')?.addEventListener('click', closeInstallModal);
  $('install-modal')?.addEventListener('click', (e) => {
    if (e.target === $('install-modal')) closeInstallModal();
  });

  // Subtle haptic feedback on tab switches where supported
  document.querySelectorAll('.tab-btn, .add-asset-btn, .ib-cta').forEach((el) => {
    el.addEventListener('click', () => {
      try { if (navigator.vibrate) navigator.vibrate(8); } catch (_) {}
    }, { passive: true });
  });

  // Apply URL shortcut params (e.g., ?asset=BTCUSD or ?tab=trade)
  function applyLaunchShortcuts() {
    try {
      const params = new URLSearchParams(location.search);
      const qAsset = params.get('asset');
      const qTab = params.get('tab');
      if (qAsset && ASSETS.some((a) => a.id === qAsset)) {
        selectedAssetId = qAsset;
        ticketAssetId = qAsset;
      }
      if (qTab && ['signals', 'trade', 'history', 'settings'].includes(qTab)) {
        const btn = $(`tab-${qTab}`);
        if (btn) btn.click();
      }
    } catch (_) {}
  }

  // Boot
  applyThemeAndPower();
  $('inp-risk').value = state.settings.riskPct;
  bindEvents();
  feedData = feed.getData();
  htf1hData = feed.getHTF1h();
  htf4hData = feed.getHTF4h();
  htf1dData = feed.getHTF1d();
  computeSignals(null);
  applyLaunchShortcuts();
  syncTicketFromSignal(selectedAssetId);
  renderAll();
  updateCountdown();
  setInterval(updateCountdown, state.settings.eco ? 5000 : 1000);
  feed.start(state.settings.feedMode, state.settings.eco, activeTimeframe);

  // Fade out OLED boot splash cleanly once first frame renders
  requestAnimationFrame(() => {
    setTimeout(() => {
      $('boot-splash')?.classList.add('hide');
      maybeShowInstallBanner();
    }, 180);
  });
})();
