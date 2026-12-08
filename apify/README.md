# Polymarket & Kalshi Scraper: Resolution Risk, Rules Diff & Whale Tracker

> **One missed settlement clause—a hidden UMA 50/50 split fallback, a Kalshi early-close trigger, or an ET-vs-UTC midnight mismatch—can turn a "guaranteed" 8¢ arbitrage or high-conviction bet into an instant 50%–100% wipeout.**

Standard price scrapers only dump YES/NO odds while leaving traders and quant bots blind to resolution traps and smart-money exits. **Polymarket & Kalshi Risk & Whale Radar** audits active markets for blowup settlement rules (`0–100` Risk Score), catches fake cross-venue arbitrage mismatches, and tracks live positions of top-PnL whales before you put capital at risk—starting at **$0.005 per market audited** with zero monthly subscription lock-in.

## How It Works Under the Hood (Technical Proof)

Built for **2026 Prediction Market APIs** — runs on **Polymarket Gamma API + Data API v2** (no deprecated `410 Gone` v1 routes) and **Kalshi Trade API v2 `_dollars`/`_fp` fields** using a lightweight pure-HTTP engine (`128–256 MB` RAM, zero slow headless browser):

1. **Resolution Rules Risk Auditor (`0–100` Risk Score)**
   - Scans active high-volume markets across **Polymarket** and **Kalshi** for hidden blowup clauses:
     - `UMA_ORACLE_DISPUTE_SIGNAL` & low UMA dispute bond flags
     - `SPLIT_50_50_FALLBACK` (markets that can resolve `$0.50` / Unknown)
     - `SUBJECTIVE_DISCRETION` ("consensus of credible reporting", "sole discretion")
     - `EARLY_CLOSE_TRAP` (Kalshi `can_close_early` & early-close conditions)
     - `TIMEZONE_CUTOFF_RISK` (ET vs UTC midnight cutoffs that break cross-venue hedges)
     - `NEG_RISK_MULTI_OUTCOME` & `THIN_LIQUIDITY_OR_WIDE_SPREAD`
2. **Cross-Venue Rule Divergence Detector (Polymarket vs Kalshi)**
   - Automatically matches overlapping topics across Polymarket and Kalshi and flags **fake arbitrage traps** where a 5¢–10¢ price gap is actually caused by different expiry timestamps, early-close rules, or conflicting settlement sources.
3. **Smart-Money Whale Tracker (Polymarket Data API v2)**
   - Pulls top PnL / Volume leaderboard wallets (`day`, `week`, `month`, `all`), fetches live portfolio value & open positions (`entry_cost_usdc`, `avg_price`, `current_value`, `unrealized_pnl`), and computes **multi-whale consensus positions**.

## Modes

- `full_intel` *(Default)*: Audits Polymarket + Kalshi rules, checks cross-venue rule divergence, and profiles top Polymarket v2 whales + generates `RISK_REPORT.md` in Key-Value Store.
- `resolution_audit`: Fast settlement risk scoring + cross-venue divergence only.
- `whale_radar`: Polymarket Data API v2 top PnL leaderboard + live open positions + consensus aggregation only.

## Example Input

```json
{
  "mode": "full_intel",
  "venues": "both",
  "query": "",
  "maxMarketsPerVenue": 25,
  "minRiskScore": 0,
  "whaleTimePeriod": "month",
  "whaleOrderBy": "PNL",
  "topWhales": 5,
  "minWhalePositionUsd": 1000
}
```

## Example Output Item (`market_audit`)

```json
{
  "recordType": "market_audit",
  "venue": "polymarket",
  "marketId": "3215007",
  "title": "Will there be no change in Fed interest rates after the December 2026 meeting?",
  "yesPrice": 0.72,
  "volume24hUsd": 1842300.5,
  "resolutionRiskScore": 25,
  "riskLevel": "MEDIUM",
  "riskFlagCodes": ["TIMEZONE_CUTOFF_RISK"],
  "traderAction": "Moderate structural caution (timezone cutoff, early-close, or source check needed).",
  "url": "https://polymarket.com/market/..."
}
```

## Pay-Per-Event (PPE) Pricing

Transparent usage-based pricing — pay only for enriched records:
- `market-audited`: **$0.005** per Polymarket/Kalshi market audited
- `cross-venue-diff`: **$0.02** per cross-venue rule divergence alert detected
- `whale-profiled`: **$0.015** per top PnL whale wallet enriched with live v2 positions

## Works Natively With n8n, Make, Zapier & MCP AI Agents

Connect directly via Apify MCP Server or Apify Webhook to stream `CRITICAL` resolution risk alerts and whale entry updates to Discord, Slack, or Telegram.

> Companion Free 2026 Tax Cleaner (Polymarket + Kalshi Form 8949 Preview): https://a3152557994-ship-it.github.io/predguard-radar/
