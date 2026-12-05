# PredTax & RuleGuard (Polymarket + Kalshi 2026)

100% browser-local **Polymarket + Kalshi 2026 Tax Cleaner (IRS Form 8949)** & **Cross-Venue Settlement Rule Trap Auditor**.

- Live Web Cleaner (100% client-side, zero CSV uploads): https://a3152557994-ship-it.github.io/predguard-radar/
- Apify Cloud API & Data API v2 Whale Radar Actor: https://apify.com/radarlabs_dev/polymarket-kalshi-risk-whale-radar

## Features
- Direct Polymarket **Data API v2** live wallet reconciliation (`entry_cost_usdc`, `entry_fees_usdc`, `realized_pnl`)
- Local CSV merge for Polymarket & Kalshi fills (no server uploads)
- Side-by-side comparison of **Form 8949 Short-Term Property** vs **Section 1256 (60/40)** vs **Gambling Income trap**
- Polymarket vs Kalshi settlement rule risk scoring (`0–100`) catching UMA 50-50 split fallbacks, subjective reporting clauses, early-close traps, and ET/UTC timezone mismatches
