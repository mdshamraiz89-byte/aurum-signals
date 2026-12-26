# Aurum Signals v5 — Lightweight Pro Trading Signals PWA

An installable, native-feeling iOS/Android PWA for **Gold (XAU/USD)**, **Bitcoin (BTC/USD)**, **Ethereum (ETH/USD)**, **Forex (`EUR/USD`, `GBP/USD`, `AUD/USD`)**, and **any Binance Spot crypto** with **300-bar historical trend analysis**, **6 selectable timeframes (`5m`, `15m`, `1H`, `4H`, `1D`, `1W`)**, **Entry / TP1 / TP2 / TP3 / Stop-Loss**, **Telegram alerts**, and a **paper trading simulator**.

## Live App
- **Install on iPhone (Safari):** https://mdshamraiz89-byte.github.io/aurum-signals/

## Key Features (v5)
1. **Dedicated Timeframe Selector (`5m` · `15m` · `1H` · `4H` · `1D` · `1W`)**
   - Fetches **300 real historical bars** per active timeframe via global `data-api.binance.vision` (`CORS=*`, no regional 451 geo-blocks) with automatic fallback to `api.binance.com` and simulated demo mode when offline.
   - Displays a live **candle close countdown timer** beside the timeframe strip.
2. **Pro Charting (TradingView / Binance Style)**
   - **EMA Ribbon**: `9`, `21`, `50`, and institutional **`EMA 200`**.
   - **Bollinger Bands (20, 2)**, **Historical Support/Resistance Zones**, **TP/SL level overlays**, **RSI (14) sub-panel**, touch crosshair scrub, and **`+`/`−` zoom buttons**.
3. **Historical Trend Review & Backtest Engine (`engine.js`)**
   - **Market Structure (SMC/Dow)**: Detects swing highs/lows, **`HH/HL Uptrend`**, **`LH/LL Downtrend`**, **`BOS`**, and **`CHoCH`**.
   - **ADX (14) Trend Strength + `+DI/−DI`**: Filters out weak sideways chop.
   - **StochRSI + MACD + Volume + Bollinger Squeeze** confluence scoring.
   - **On-Device Similar-Setup Backtest**: Scans strictly past bars (no look-ahead bias) to calculate empirical **Win Rate % (`STRONG EDGE` / `FAVORABLE` / `MIXED` / `LOW EDGE`)** before scoring the live signal.
   - **1H + 4H + 1D Multi-Timeframe Trend Filter** for entry confirmation and `HTF EXIT WARN` badges on open positions.
4. **Custom Crypto & Forex Pairs**
   - Tap **`+ Add`** to add any Binance Spot crypto (`SOL`, `XRP`, `DOGE`, `PEPE`, `SUI`, `BNB`, `AVAX`, `LINK`) or major Forex pair (`EUR/USD`, `GBP/USD`, `AUD/USD`) with automatic 2–8 decimal precision.
5. **Low Battery & Low Storage**
   - Tiny OLED icons & 4 iPhone launch splash screens (`apple-touch-startup-image`).
   - Low-Power Mode (ON by default): pure black OLED dark theme, no GPU blur, capped canvas DPR, 30s eco REST polling, per-TF RAM cache (not stored in `localStorage`), and auto-sleep on background.
6. **Telegram Webhook / Bot Alerts**
   - Configure `@BotFather` Token + Chat ID or custom webhook URL under **Settings**. Zero polling; sends event-driven alerts on Strong Signals, TP/SL Hits, and HTF Trend Flips.

## Disclaimer
Signals are generated from rule-based technical indicators and historical candle analysis for educational and paper trading purposes only—no real orders are executed, and this is not financial advice.
