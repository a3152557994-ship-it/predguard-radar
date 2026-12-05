/**
 * Apify Actor entrypoint: Polymarket & Kalshi Resolution Risk, Rules Diff & Whale Tracker
 * Pay-Per-Event (PPE) billing:
 *   - `market-audited` ($0.005 / market audited for UMA / early-close / wording traps)
 *   - `cross-venue-diff` ($0.02 / Polymarket vs Kalshi overlapping rule-divergence alert)
 *   - `whale-profiled` ($0.015 / top PnL whale wallet enriched via Data API v2)
 */

import { Actor, log } from "apify";
import {
  fetchPolymarketMarkets,
  fetchKalshiMarkets,
  detectCrossVenueDivergence,
  fetchWhaleRadar,
  buildRiskMarkdownReport,
} from "./engine/analyzer.mjs";

async function safeCharge(eventName, count = 1) {
  if (!count || count <= 0) return { chargedCount: 0, eventChargeLimitReached: false };
  try {
    const res = await Actor.charge({ eventName, count });
    return res || { chargedCount: count, eventChargeLimitReached: false };
  } catch (err) {
    log.info(`PPE charge skipped (${eventName} x${count}): ${err?.message || err}`);
    return { chargedCount: 0, eventChargeLimitReached: false };
  }
}

await Actor.init();

try {
  const input = (await Actor.getInput()) || {};
  const mode = String(input.mode || "full_intel").toLowerCase();
  const venues = String(input.venues || "both").toLowerCase();
  const query = String(input.query || "").trim();
  const maxMarketsPerVenue = Math.min(100, Math.max(5, Number(input.maxMarketsPerVenue || 25)));
  const minRiskScore = Math.min(100, Math.max(0, Number(input.minRiskScore || 0)));
  const whaleTimePeriod = String(input.whaleTimePeriod || "month").toLowerCase();
  const whaleOrderBy = String(input.whaleOrderBy || "PNL").toUpperCase();
  const topWhales = Math.min(20, Math.max(1, Number(input.topWhales || 5)));
  const minWhalePositionUsd = Math.max(0, Number(input.minWhalePositionUsd ?? 500));

  const generatedAt = new Date().toISOString();
  const warnings = [];
  let polyMarkets = [];
  let kalshiMarkets = [];
  let crossVenueDiffs = [];
  let whaleData = null;

  log.info("Starting Polymarket & Kalshi Risk + Whale Radar", {
    mode,
    venues,
    query,
    maxMarketsPerVenue,
    topWhales,
  });

  if (mode === "full_intel" || mode === "resolution_audit") {
    const tasks = [];
    if (venues === "both" || venues === "polymarket") {
      tasks.push(
        fetchPolymarketMarkets({ limit: maxMarketsPerVenue, query })
          .then((res) => { polyMarkets = res; })
          .catch((err) => { warnings.push(`Polymarket fetch warning: ${err.message}`); }),
      );
    }
    if (venues === "both" || venues === "kalshi") {
      tasks.push(
        fetchKalshiMarkets({ limit: maxMarketsPerVenue, query })
          .then((res) => { kalshiMarkets = res; })
          .catch((err) => { warnings.push(`Kalshi fetch warning: ${err.message}`); }),
      );
    }
    await Promise.all(tasks);

    if (polyMarkets.length > 0 && kalshiMarkets.length > 0) {
      crossVenueDiffs = detectCrossVenueDivergence(polyMarkets, kalshiMarkets);
    }
  }

  if (mode === "full_intel" || mode === "whale_radar") {
    try {
      whaleData = await fetchWhaleRadar({
        timePeriod: whaleTimePeriod,
        orderBy: whaleOrderBy,
        topWhales,
        minPositionUsd: minWhalePositionUsd,
      });
    } catch (err) {
      warnings.push(`Whale v2 fetch warning: ${err.message}`);
    }
  }

  const allMarkets = [...polyMarkets, ...kalshiMarkets]
    .filter((m) => m.resolutionRiskScore >= minRiskScore)
    .sort((a, b) => b.resolutionRiskScore - a.resolutionRiskScore || b.volume24hUsd - a.volume24hUsd);

  const ppeCharges = {
    markets: await safeCharge("market-audited", allMarkets.length),
    crossVenueDiffs: await safeCharge("cross-venue-diff", crossVenueDiffs.length),
    whales: await safeCharge("whale-profiled", whaleData?.whales?.length || 0),
  };

  const datasetRows = [
    ...crossVenueDiffs,
    ...allMarkets,
    ...(whaleData?.whales || []),
  ];

  if (datasetRows.length > 0) {
    await Actor.pushData(datasetRows);
  }

  const markdown = buildRiskMarkdownReport({
    markets: allMarkets,
    crossVenueDiffs,
    whaleData,
    generatedAt,
  });

  await Actor.setValue("RISK_REPORT.md", markdown, { contentType: "text/markdown; charset=utf-8" });
  await Actor.setValue("OUTPUT", {
    mode,
    venues,
    query,
    generatedAt,
    summary: {
      polymarketAudited: polyMarkets.length,
      kalshiAudited: kalshiMarkets.length,
      highRiskCount: allMarkets.filter((m) => m.resolutionRiskScore >= 35).length,
      crossVenueDiffsFound: crossVenueDiffs.length,
      whalesProfiled: whaleData?.whales?.length || 0,
      topWhaleConsensus: whaleData?.consensus?.slice(0, 5) || [],
    },
    warnings,
    ppeCharges,
  });

  log.info("Completed Polymarket & Kalshi Risk + Whale Radar", {
    pushedRows: datasetRows.length,
    polymarketAudited: polyMarkets.length,
    kalshiAudited: kalshiMarkets.length,
    crossVenueDiffs: crossVenueDiffs.length,
    whalesProfiled: whaleData?.whales?.length || 0,
    warnings,
  });

  await Actor.exit();
} catch (err) {
  log.error("Actor failed", { message: err?.message, stack: err?.stack });
  await Actor.fail(err?.message || String(err));
}
