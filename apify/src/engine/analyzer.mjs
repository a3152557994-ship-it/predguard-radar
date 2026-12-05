/**
 * Polymarket (Gamma + Data API v2) & Kalshi v2 Resolution Risk, Cross-Venue Rules Diff & Whale Tracker
 * Pure HTTP (zero browser overhead, 128MB RAM friendly).
 */

const GAMMA_BASE = "https://gamma-api.polymarket.com";
const DATA_V2_BASE = "https://data-api.polymarket.com/v2";
const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";

const UA = "PredGuard-Apify-Radar/1.0 (+https://apify.com/radarlabs_dev)";

const STOP_WORDS = new Set([
  "will", "the", "be", "in", "on", "of", "to", "a", "an", "by", "or", "and", "for",
  "at", "from", "with", "this", "that", "is", "are", "was", "were", "before", "after",
  "market", "resolve", "resolves", "yes", "no", "what", "who", "when", "how", "more",
  "than", "less", "over", "under", "between", "during", "next", "any", "into", "their",
  "has", "have", "had", "does", "do", "did", "not", "above", "below", "end", "new",
]);

function safeNum(val, fallback = 0) {
  if (val === null || val === undefined || val === "") return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function parseJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

async function fetchJson(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": UA,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function extractDomain(rawSource) {
  if (!rawSource) return "";
  const str = String(rawSource).trim();
  const match = str.match(/https?:\/\/([^/\s]+)/i);
  if (match) return match[1].toLowerCase().replace(/^www\./, "");
  return str.slice(0, 80).toLowerCase();
}

export function auditResolutionRisk(market) {
  const rulesText = `${market.title || ""}\n${market.rulesText || ""}`.toLowerCase();
  const flags = [];
  let score = 0;

  // 1. Subjective / consensus wording trap
  if (/\b(consensus of credible reporting|at the sole discretion|sole judgment|subjective|widely reported|credible reporting|generally accepted)\b/i.test(rulesText)) {
    score += 24;
    flags.push({
      code: "SUBJECTIVE_DISCRETION",
      severity: "HIGH",
      detail: "Settlement allows subjective judgment or 'consensus of credible reporting' instead of a single deterministic metric.",
    });
  }

  // 2. UMA 50-50 split / cancel / unknown fallback trap
  if (/\b(50-50|50\/50|resolve to 50%|split evenly|resolve as unknown|other\/unknown|fallback)\b/i.test(rulesText) || (market.fallbackResolutionType && String(market.fallbackResolutionType).toLowerCase() !== "none")) {
    score += 18;
    flags.push({
      code: "SPLIT_50_50_FALLBACK",
      severity: "HIGH",
      detail: `Contains 50-50 / cancel / fallback settlement language (${market.fallbackResolutionType || "in rules text"}), risking unexpected $0.50 resolution.`,
    });
  }

  // 3. Active or past UMA dispute signal
  const umaStatuses = Array.isArray(market.umaResolutionStatuses) ? market.umaResolutionStatuses : [];
  if (umaStatuses.some((s) => /disput|propos|challeng/i.test(String(s)))) {
    score += 28;
    flags.push({
      code: "UMA_ORACLE_DISPUTE_SIGNAL",
      severity: "CRITICAL",
      detail: `UMA oracle shows active/recent proposal or dispute status: ${umaStatuses.join(", ")}.`,
    });
  } else if (market.venue === "polymarket" && safeNum(market.umaBond) > 0 && safeNum(market.umaBond) <= 500) {
    score += 8;
    flags.push({
      code: "LOW_UMA_DISPUTE_BOND",
      severity: "LOW",
      detail: `Low UMA bond ($${safeNum(market.umaBond)}) makes optimistic oracle disputes cheaper to trigger.`,
    });
  }

  // 4. Early close / emergency admin close trap (common on Kalshi & select Polymarket markets)
  if (market.canCloseEarly || /\b(resolve early|close early|early resolution|prior to the expiration|before the expiration)\b/i.test(rulesText)) {
    score += 15;
    flags.push({
      code: "EARLY_CLOSE_TRAP",
      severity: "MEDIUM",
      detail: market.earlyCloseCondition
        ? `Can close early: ${String(market.earlyCloseCondition).slice(0, 140)}`
        : "Market may resolve or close early before nominal expiry, creating cross-venue hedge timing mismatch.",
    });
  }

  // 5. Timezone cutoff ambiguity (ET vs UTC midnight mismatch)
  if (/\b(11:59\s*pm|23:59|et\b|est\b|edt\b|utc\b|midnight)\b/i.test(rulesText)) {
    score += 10;
    flags.push({
      code: "TIMEZONE_CUTOFF_RISK",
      severity: "MEDIUM",
      detail: "Explicit midnight/ET/UTC cutoff detected — cross-venue hedges often fail by 4–5 hours between Kalshi (ET) and Polymarket (UTC/ET).",
    });
  }

  // 6. Missing official primary resolution source
  const sourceDomain = extractDomain(market.resolutionSource);
  if (!sourceDomain) {
    score += 14;
    flags.push({
      code: "NO_PRIMARY_SOURCE_URL",
      severity: "MEDIUM",
      detail: "No explicit official URL / primary settlement source field provided; inspect full rules manually before sizing up.",
    });
  }

  // 7. NegRisk multi-outcome structural complexity
  if (market.negRisk) {
    score += 8;
    flags.push({
      code: "NEG_RISK_MULTI_OUTCOME",
      severity: "LOW",
      detail: "Negative-risk multi-outcome market: 'Other' bucket or added candidates can dilute NO positions.",
    });
  }

  // 8. Liquidity / wide bid-ask spread slippage warning
  const spread = safeNum(market.spread);
  const vol24 = safeNum(market.volume24hUsd);
  if (spread >= 0.05 || (vol24 > 0 && vol24 < 2500)) {
    score += 12;
    flags.push({
      code: "THIN_LIQUIDITY_OR_WIDE_SPREAD",
      severity: "MEDIUM",
      detail: `Wide spread (${(spread * 100).toFixed(1)}¢) or thin 24h volume ($${Math.round(vol24).toLocaleString()}) increases exit slippage.`,
    });
  }

  const finalScore = Math.min(100, Math.max(0, Math.round(score)));
  const riskLevel =
    finalScore >= 55 ? "CRITICAL" :
    finalScore >= 35 ? "HIGH" :
    finalScore >= 18 ? "MEDIUM" : "LOW";

  let traderAction = "Rules look relatively deterministic. Verify expiry timestamp before hedging.";
  if (riskLevel === "CRITICAL") {
    traderAction = "DO NOT blindly size or cross-venue arb — high dispute/wording blowup risk detected.";
  } else if (riskLevel === "HIGH") {
    traderAction = "Read settlement fine print carefully; subjective wording or fallback/early-close traps present.";
  } else if (riskLevel === "MEDIUM") {
    traderAction = "Moderate structural caution (timezone cutoff, early-close, or source check needed).";
  }

  return {
    ...market,
    resolutionSourceDomain: sourceDomain || "unspecified",
    resolutionRiskScore: finalScore,
    riskLevel,
    riskFlagCodes: flags.map((f) => f.code),
    riskFlags: flags,
    traderAction,
  };
}

export async function fetchPolymarketMarkets({ limit = 25, query = "" } = {}) {
  const fetchCount = Math.min(100, Math.max(limit * 2, 40));
  const url = `${GAMMA_BASE}/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=${fetchCount}`;
  const rawList = await fetchJson(url);
  if (!Array.isArray(rawList)) return [];

  const q = String(query || "").trim().toLowerCase();
  const normalized = [];

  for (const m of rawList) {
    const title = String(m.question || m.title || "").trim();
    const rulesText = String(m.description || "").trim();
    if (q && !`${title} ${rulesText} ${m.slug || ""}`.toLowerCase().includes(q)) {
      continue;
    }

    const prices = parseJsonArray(m.outcomePrices).map((p) => safeNum(p, NaN));
    const yesPrice = Number.isFinite(prices[0]) ? Number(prices[0].toFixed(4)) : safeNum(m.lastTradePrice, 0);
    const noPrice = Number.isFinite(prices[1]) ? Number(prices[1].toFixed(4)) : Number((1 - yesPrice).toFixed(4));
    const umaStatuses = parseJsonArray(m.umaResolutionStatuses);

    normalized.push(auditResolutionRisk({
      recordType: "market_audit",
      venue: "polymarket",
      marketId: String(m.id || m.conditionId || ""),
      conditionId: String(m.conditionId || ""),
      title,
      yesPrice,
      noPrice,
      spread: safeNum(m.spread),
      volume24hUsd: Number(safeNum(m.volume24hr || m.volume24hrClob).toFixed(2)),
      totalVolumeUsd: Number(safeNum(m.volumeNum || m.volume).toFixed(2)),
      liquidityUsd: Number(safeNum(m.liquidityNum || m.liquidity).toFixed(2)),
      resolutionSource: String(m.resolutionSource || ""),
      resolutionMechanism: String(m.resolutionMechanism || "UMA Optimistic Oracle"),
      fallbackResolutionType: String(m.fallbackResolutionType || ""),
      umaBond: safeNum(m.umaBond),
      umaResolutionStatuses: umaStatuses,
      canCloseEarly: false,
      earlyCloseCondition: "",
      negRisk: Boolean(m.negRisk),
      endDate: String(m.endDate || m.endDateIso || ""),
      rulesText: rulesText.slice(0, 1200),
      url: m.slug ? `https://polymarket.com/market/${m.slug}` : "https://polymarket.com",
    }));

    if (normalized.length >= limit) break;
  }

  return normalized;
}

const KALSHI_HOT_SERIES = [
  "KXFEDDECISION",
  "KXFED",
  "KXCPI",
  "KXBTC",
  "KXETH",
  "KXGDP",
  "KXRECSSNBER",
];

function extractKalshiEventMarkets(ev, q, seenTickers, collected) {
  const sources = Array.isArray(ev.settlement_sources)
    ? ev.settlement_sources.map((s) => s?.url || s?.name || "").filter(Boolean).join(", ")
    : "";
  const markets = Array.isArray(ev.markets) ? ev.markets : [];
  for (const m of markets) {
    const ticker = String(m.ticker || "");
    if (!ticker || seenTickers.has(ticker)) continue;
    if (m.status && String(m.status).toLowerCase() !== "active" && String(m.status).toLowerCase() !== "open") {
      continue;
    }
    const sub = m.yes_sub_title && m.yes_sub_title !== m.title ? ` (${m.yes_sub_title})` : "";
    const title = `${ev.title || m.title || ""}${sub}`.trim();
    const rulesText = [m.rules_primary, m.rules_secondary].filter(Boolean).join("\n").trim();
    if (q && !`${title} ${rulesText} ${ticker} ${ev.category || ""}`.toLowerCase().includes(q)) {
      continue;
    }

    const yesAsk = safeNum(m.yes_ask_dollars, NaN);
    const yesBid = safeNum(m.yes_bid_dollars, NaN);
    const lastPrice = safeNum(m.last_price_dollars, NaN);
    const yesPrice = Number.isFinite(lastPrice) && lastPrice > 0
      ? lastPrice
      : Number.isFinite(yesAsk) && Number.isFinite(yesBid) && (yesAsk + yesBid) > 0
        ? Number(((yesAsk + yesBid) / 2).toFixed(4))
        : safeNum(yesAsk, 0);
    const spread = Number.isFinite(yesAsk) && Number.isFinite(yesBid) && yesAsk >= yesBid
      ? Number((yesAsk - yesBid).toFixed(4))
      : 0;

    seenTickers.add(ticker);
    collected.push(auditResolutionRisk({
      recordType: "market_audit",
      venue: "kalshi",
      marketId: ticker,
      eventTicker: String(ev.event_ticker || ""),
      category: String(ev.category || ""),
      title,
      yesPrice: Number(yesPrice.toFixed(4)),
      noPrice: Number((1 - yesPrice).toFixed(4)),
      spread,
      volume24hUsd: Number(safeNum(m.volume_24h_fp).toFixed(2)),
      totalVolumeUsd: Number(safeNum(m.volume_fp).toFixed(2)),
      liquidityUsd: Number(safeNum(m.open_interest_fp).toFixed(2)),
      resolutionSource: sources,
      resolutionMechanism: "CFTC-Regulated Kalshi Exchange Rules",
      fallbackResolutionType: "",
      umaBond: 0,
      umaResolutionStatuses: [],
      canCloseEarly: Boolean(m.can_close_early),
      earlyCloseCondition: String(m.early_close_condition || ""),
      negRisk: Boolean(ev.mutually_exclusive),
      endDate: String(m.close_time || m.expected_expiration_time || ""),
      rulesText: rulesText.slice(0, 1200),
      url: ev.event_ticker
        ? `https://kalshi.com/markets/${String(ev.series_ticker || ev.event_ticker).toLowerCase()}`
        : "https://kalshi.com/markets",
    }));
  }
}

export async function fetchKalshiMarkets({ limit = 25, query = "" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const collected = [];
  const seenTickers = new Set();

  // 1. Fetch high-liquidity flagship Kalshi series first (Fed, CPI, BTC, ETH, GDP, Recession)
  const seriesResults = await Promise.allSettled(
    KALSHI_HOT_SERIES.map((series) =>
      fetchJson(`${KALSHI_BASE}/events?series_ticker=${series}&status=open&with_nested_markets=true&limit=8`, 12000),
    ),
  );
  for (const res of seriesResults) {
    if (res.status === "fulfilled" && Array.isArray(res.value?.events)) {
      for (const ev of res.value.events) {
        extractKalshiEventMarkets(ev, q, seenTickers, collected);
      }
    }
  }

  // 2. Supplement with general active Kalshi events if query or more breadth needed
  let cursor = "";
  const maxPages = q ? 3 : 1;
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({
      status: "open",
      with_nested_markets: "true",
      limit: "50",
    });
    if (cursor) params.set("cursor", cursor);
    try {
      const payload = await fetchJson(`${KALSHI_BASE}/events?${params.toString()}`, 12000);
      const events = Array.isArray(payload?.events) ? payload.events : [];
      for (const ev of events) {
        extractKalshiEventMarkets(ev, q, seenTickers, collected);
      }
      cursor = payload?.cursor || "";
      if (!cursor) break;
    } catch {
      break;
    }
  }

  // Sort by 24h volume then total volume descending to prioritize active tradable markets
  collected.sort((a, b) => (b.volume24hUsd - a.volume24hUsd) || (b.totalVolumeUsd - a.totalVolumeUsd));
  return collected.slice(0, limit);
}

function tokenizeTitle(text) {
  const words = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9$\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return new Set(words);
}

export function detectCrossVenueDivergence(polyMarkets, kalshiMarkets, minSimilarity = 0.28) {
  const matches = [];

  for (const pm of polyMarkets) {
    const pTokens = tokenizeTitle(pm.title);
    if (pTokens.size < 2) continue;

    let bestMatch = null;
    let bestSim = 0;

    for (const km of kalshiMarkets) {
      const kTokens = tokenizeTitle(km.title);
      if (kTokens.size < 2) continue;
      let overlap = 0;
      for (const t of pTokens) {
        if (kTokens.has(t)) overlap++;
      }
      if (overlap < 2) continue;
      const union = pTokens.size + kTokens.size - overlap;
      const sim = overlap / union;
      if (sim > bestSim) {
        bestSim = sim;
        bestMatch = km;
      }
    }

    if (bestMatch && bestSim >= minSimilarity) {
      const spreadCents = Number((Math.abs(pm.yesPrice - bestMatch.yesPrice) * 100).toFixed(2));
      const pTime = Date.parse(pm.endDate);
      const kTime = Date.parse(bestMatch.endDate);
      const expiryDiffHours =
        Number.isFinite(pTime) && Number.isFinite(kTime)
          ? Number((Math.abs(pTime - kTime) / 3600000).toFixed(1))
          : null;

      const divergenceReasons = [];
      let divergenceRisk = 20;

      if (bestMatch.canCloseEarly && !pm.canCloseEarly) {
        divergenceRisk += 25;
        divergenceReasons.push("Kalshi allows early close while Polymarket resolves on UMA schedule.");
      }
      if (expiryDiffHours !== null && expiryDiffHours >= 4) {
        divergenceRisk += expiryDiffHours >= 24 ? 25 : 15;
        divergenceReasons.push(`Expiry/close timestamps differ by ${expiryDiffHours} hours.`);
      }
      if (pm.resolutionSourceDomain !== bestMatch.resolutionSourceDomain) {
        divergenceRisk += 15;
        divergenceReasons.push(`Different settlement sources: Polymarket (${pm.resolutionSourceDomain}) vs Kalshi (${bestMatch.resolutionSourceDomain}).`);
      }
      if (pm.resolutionRiskScore >= 35 || bestMatch.resolutionRiskScore >= 35) {
        divergenceRisk += 20;
        divergenceReasons.push(`One side carries elevated rule risk (PM ${pm.resolutionRiskScore}/100 vs Kalshi ${bestMatch.resolutionRiskScore}/100).`);
      }

      const finalRisk = Math.min(100, divergenceRisk);
      const verdict =
        finalRisk >= 60 ? "RULE_TRAP_WARNING" :
        spreadCents >= 3 ? "POTENTIAL_SPREAD_CHECK_RULES" : "LOW_SPREAD_ALIGNED";

      matches.push({
        recordType: "cross_venue_diff",
        venue: "polymarket_vs_kalshi",
        marketId: `${pm.marketId}__${bestMatch.marketId}`,
        title: `DIFF: ${pm.title} <-> ${bestMatch.title}`,
        similarityScore: Number(bestSim.toFixed(3)),
        polymarketTitle: pm.title,
        polymarketYesPrice: pm.yesPrice,
        polymarketUrl: pm.url,
        kalshiTitle: bestMatch.title,
        kalshiYesPrice: bestMatch.yesPrice,
        kalshiUrl: bestMatch.url,
        yesPrice: pm.yesPrice,
        volume24hUsd: Number((pm.volume24hUsd + bestMatch.volume24hUsd).toFixed(2)),
        spreadCents,
        expiryDiffHours,
        resolutionRiskScore: finalRisk,
        riskLevel: finalRisk >= 60 ? "HIGH" : finalRisk >= 40 ? "MEDIUM" : "LOW",
        riskFlags: divergenceReasons.map((r) => ({ code: "CROSS_VENUE_DIVERGENCE", severity: "HIGH", detail: r })),
        traderAction: `${verdict}: ${spreadCents}¢ spread. ${divergenceReasons[0] || "Compare rules text before executing synthetic arb."}`,
        endDate: pm.endDate,
        url: pm.url,
      });
    }
  }

  matches.sort((a, b) => b.resolutionRiskScore - a.resolutionRiskScore || b.spreadCents - a.spreadCents);
  return matches;
}

export async function fetchWhaleRadar({
  timePeriod = "month",
  orderBy = "PNL",
  topWhales = 5,
  minPositionUsd = 500,
} = {}) {
  const safePeriod = ["day", "week", "month", "all"].includes(timePeriod) ? timePeriod : "month";
  const safeOrder = ["PNL", "VOLUME"].includes(String(orderBy).toUpperCase())
    ? String(orderBy).toUpperCase()
    : "PNL";
  const count = Math.min(20, Math.max(1, Number(topWhales) || 5));

  const lbUrl = `${DATA_V2_BASE}/leaderboard?timePeriod=${safePeriod}&orderBy=${safeOrder}&limit=${count}`;
  const lbPayload = await fetchJson(lbUrl);
  const leaders = Array.isArray(lbPayload?.data) ? lbPayload.data : [];

  const whales = [];
  const marketConsensusMap = new Map();

  for (const w of leaders) {
    const wallet = String(w.user_id || w.proxy_wallet || "").trim();
    if (!wallet) continue;

    let portfolioValue = 0;
    let openPositions = [];

    try {
      const [valPayload, posPayload] = await Promise.all([
        fetchJson(`${DATA_V2_BASE}/value?user=${encodeURIComponent(wallet)}`),
        fetchJson(`${DATA_V2_BASE}/positions?user=${encodeURIComponent(wallet)}&limit=15`),
      ]);
      portfolioValue = safeNum(valPayload?.data?.value);
      const rawPos = Array.isArray(posPayload?.data) ? posPayload.data : [];
      openPositions = rawPos
        .map((p) => ({
          title: String(p.title || ""),
          outcome: String(p.outcome || ""),
          currentSize: Number(safeNum(p.current_size).toFixed(2)),
          avgPrice: Number(safeNum(p.avg_price).toFixed(4)),
          currentPrice: Number(safeNum(p.current_price).toFixed(4)),
          entryCostUsd: Number(safeNum(p.entry_cost_usdc).toFixed(2)),
          currentValueUsd: Number(safeNum(p.current_value).toFixed(2)),
          realizedPnlUsd: Number(safeNum(p.realized_pnl).toFixed(2)),
          unrealizedPnlUsd: Number(safeNum(p.unrealized_pnl).toFixed(2)),
          negativeRisk: Boolean(p.negative_risk),
          endDate: String(p.end_date || ""),
          url: p.event_slug ? `https://polymarket.com/event/${p.event_slug}` : "https://polymarket.com",
        }))
        .filter((p) => p.currentValueUsd >= minPositionUsd)
        .sort((a, b) => b.currentValueUsd - a.currentValueUsd)
        .slice(0, 8);
    } catch {
      // Keep leaderboard metadata even if individual wallet call rate-limits
    }

    for (const pos of openPositions) {
      const key = `${pos.title} || ${pos.outcome}`;
      const curr = marketConsensusMap.get(key) || {
        title: pos.title,
        outcome: pos.outcome,
        whaleCount: 0,
        combinedValueUsd: 0,
        avgEntryWeightedSum: 0,
        url: pos.url,
      };
      curr.whaleCount += 1;
      curr.combinedValueUsd += pos.currentValueUsd;
      curr.avgEntryWeightedSum += pos.avgPrice * pos.currentValueUsd;
      marketConsensusMap.set(key, curr);
    }

    const topBet = openPositions[0];
    whales.push({
      recordType: "whale_profile",
      venue: "polymarket",
      marketId: wallet,
      rank: safeNum(w.rank),
      userName: String(w.user_name || wallet.slice(0, 10)),
      title: `Whale #${w.rank} ${w.user_name || wallet.slice(0, 10)} (PnL: $${Math.round(safeNum(w.pnl)).toLocaleString()})`,
      wallet,
      periodPnlUsd: Number(safeNum(w.pnl).toFixed(2)),
      periodVolumeUsd: Number(safeNum(w.volume).toFixed(2)),
      portfolioValueUsd: Number(portfolioValue.toFixed(2)),
      yesPrice: topBet ? topBet.avgPrice : 0,
      volume24hUsd: Number(safeNum(w.volume).toFixed(2)),
      resolutionRiskScore: 0,
      riskLevel: "INFO",
      riskFlags: [],
      topPositionsCount: openPositions.length,
      topPositions: openPositions,
      traderAction: topBet
        ? `Largest open bet: $${Math.round(topBet.currentValueUsd).toLocaleString()} on [${topBet.outcome}] "${topBet.title.slice(0, 70)}" @ $${topBet.avgPrice}`
        : `Active top-${count} ${safePeriod} wallet with $${Math.round(portfolioValue).toLocaleString()} portfolio value.`,
      endDate: topBet?.endDate || "",
      url: `https://polymarket.com/profile/${wallet}`,
    });
  }

  const consensus = Array.from(marketConsensusMap.values())
    .map((c) => ({
      title: c.title,
      outcome: c.outcome,
      whaleCount: c.whaleCount,
      combinedValueUsd: Number(c.combinedValueUsd.toFixed(2)),
      weightedAvgEntry: c.combinedValueUsd > 0 ? Number((c.avgEntryWeightedSum / c.combinedValueUsd).toFixed(4)) : 0,
      url: c.url,
    }))
    .sort((a, b) => b.whaleCount - a.whaleCount || b.combinedValueUsd - a.combinedValueUsd)
    .slice(0, 15);

  return { whales, consensus, timePeriod: safePeriod, orderBy: safeOrder };
}

export function buildRiskMarkdownReport({ markets = [], crossVenueDiffs = [], whaleData = null, generatedAt }) {
  const lines = [
    `# PredGuard Resolution Risk & Whale Intelligence Report`,
    `- **Generated**: ${generatedAt}`,
    `- **Audited Markets**: ${markets.length} | **Cross-Venue Rule Diffs**: ${crossVenueDiffs.length} | **Whales Profiled**: ${whaleData?.whales?.length || 0}`,
    "",
  ];

  const highRisk = markets.filter((m) => m.resolutionRiskScore >= 35).slice(0, 10);
  lines.push("## 1. Top High-Risk Resolution Traps (Read Before Sizing)");
  if (highRisk.length === 0) {
    lines.push("- No markets crossed the 35/100 elevated risk threshold in this scan.");
  } else {
    for (const m of highRisk) {
      lines.push(`- **[${m.riskLevel} ${m.resolutionRiskScore}/100] (${m.venue.toUpperCase()})** [${m.title}](${m.url}) — YES: $${m.yesPrice} | Flags: \`${m.riskFlagCodes.join(", ")}\``);
      lines.push(`  - Verdict: ${m.traderAction}`);
    }
  }

  lines.push("", "## 2. Cross-Venue Rule Divergence Alerts (Polymarket vs Kalshi)");
  if (crossVenueDiffs.length === 0) {
    lines.push("- No overlapping Polymarket/Kalshi pairs met similarity threshold in this batch.");
  } else {
    for (const d of crossVenueDiffs.slice(0, 8)) {
      lines.push(`- **[Risk ${d.resolutionRiskScore}/100 | Spread ${d.spreadCents}¢]** ${d.polymarketTitle} vs ${d.kalshiTitle}`);
      lines.push(`  - ${d.traderAction}`);
    }
  }

  if (whaleData?.whales?.length) {
    lines.push("", `## 3. Polymarket Data API v2 Top Whales (${whaleData.timePeriod} / ${whaleData.orderBy})`);
    for (const w of whaleData.whales) {
      lines.push(`- **#${w.rank} [${w.userName}](${w.url})** — PnL: $${Math.round(w.periodPnlUsd).toLocaleString()} | Portfolio: $${Math.round(w.portfolioValueUsd).toLocaleString()}`);
      lines.push(`  - ${w.traderAction}`);
    }
  }

  return lines.join("\n");
}
