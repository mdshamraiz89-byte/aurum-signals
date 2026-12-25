# Aurum Signals — Lightweight Installable iOS PWA

A tiny (~150 KB total), battery-conscious iOS/Android PWA that delivers **15m intraday trading signals filtered by 1H & 4H trend alignment** (Entry, TP1, TP2, Stop-Loss, Risk:Reward) with **Telegram Webhook / Bot alerts** and a **paper trading simulator** for:

- **Gold (XAU / USD)** — live via Binance `PAXGUSDT` (spot gold proxy)
- **Bitcoin (BTC / USD)** — live via Binance `BTCUSDT`
- **Ethereum (ETH / USD)** — live via Binance `ETHUSDT`
- **Any Custom Crypto (up to 12 total)** — tap **`+ Add`** to add any Binance Spot ticker (e.g., `SOL`, `XRP`, `DOGE`, `PEPE`, `SUI`, `BNB`, `AVAX`, `LINK`) with automatic validation, micro-cap decimal formatting, live signals, and paper trading.

## What's Inside
1. **15m + 1H + 4H Trend Filter (`engine.js`)**
   - Entry gating modes: **1H + 4H (Strict)**, **1H Only**, or **Off (15m only)**.
   - Conflicting counter-trend 15m entries are blocked as `WAIT (MTF)`.
   - Open paper positions automatically display an **`HTF EXIT WARN`** badge when 1H & 4H trends flip against the trade.
2. **Low Storage & Low Battery Optimizations**
   - **Icons shrunk 98%**: 257 KB → **~5 KB total** crisp flat PNGs.
   - **OLED Low-Power Mode (ON by default)**: pure black background on dark theme, no GPU-heavy `backdrop-filter: blur`, lower canvas DPR (`1.25×` max), and **30s lightweight REST polling** instead of a persistent WebSocket drain.
   - **Background Auto-Sleep**: pauses radio requests and redraws immediately on `visibilitychange` / `pagehide`.
   - **Strict Local Caps**: 96-bar 15m rolling window, max 10 alerts, max 100 closed trades, plus live `Storage: X.X KB` readout in Settings.
3. **Telegram Webhook / Bot Alerts**
   - Open **Settings → Telegram Webhook Alerts**.
   - Paste your **Bot Token** (from `@BotFather`) and **Chat ID** (from `@userinfobot`), **or** an optional custom **Webhook URL** relay.
   - Toggle triggers for **Strong Signals**, **TP/SL Hits**, and **1H/4H Trend Flips**, then tap **Send Test Alert**.
   - Sends only tiny event-driven POST requests (zero polling, zero battery drain). Credentials remain strictly in your device's `localStorage`.

## Install on iPhone (Safari)
1. Host `aurum-signals-pwa/` on any free HTTPS static host (**Netlify Drop**, **Vercel**, or **GitHub Pages**).
2. Open the URL in **Safari** on your iPhone.
3. Tap **Share → Add to Home Screen → Add**.

## Disclaimer
Signals are generated from rule-based technical indicators (EMA, RSI, MACD, ATR) for analysis and simulated paper trading only. No real orders are executed, and this is not financial advice.
