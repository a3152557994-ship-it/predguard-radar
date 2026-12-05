import test from "node:test";
import assert from "node:assert/strict";
import {
  auditResolutionRisk,
  detectCrossVenueDivergence,
  buildRiskMarkdownReport,
} from "../src/engine/analyzer.mjs";

test("auditResolutionRisk flags subjective wording, 50-50 fallback, and UMA disputes", () => {
  const audited = auditResolutionRisk({
    venue: "polymarket",
    marketId: "pm-1",
    title: "Will Company X announce AGI by Dec 31, 2026?",
    yesPrice: 0.42,
    spread: 0.06,
    volume24hUsd: 1200,
    resolutionSource: "",
    fallbackResolutionType: "50_50",
    umaResolutionStatuses: ["disputed"],
    canCloseEarly: false,
    negRisk: true,
    endDate: "2026-12-31T23:59:00Z",
    rulesText: "Resolved by consensus of credible reporting. If ambiguous before 11:59 PM ET, market may resolve 50-50.",
  });

  assert.ok(audited.resolutionRiskScore >= 55, `Expected critical score >=55, got ${audited.resolutionRiskScore}`);
  assert.equal(audited.riskLevel, "CRITICAL");
  assert.ok(audited.riskFlagCodes.includes("SUBJECTIVE_DISCRETION"));
  assert.ok(audited.riskFlagCodes.includes("SPLIT_50_50_FALLBACK"));
  assert.ok(audited.riskFlagCodes.includes("UMA_ORACLE_DISPUTE_SIGNAL"));
  assert.ok(audited.riskFlagCodes.includes("TIMEZONE_CUTOFF_RISK"));
});

test("detectCrossVenueDivergence flags early-close and timestamp mismatch across Polymarket & Kalshi", () => {
  const pm = auditResolutionRisk({
    venue: "polymarket",
    marketId: "pm-fed",
    title: "Fed interest rate cut in December 2026 meeting?",
    yesPrice: 0.64,
    volume24hUsd: 500000,
    resolutionSource: "https://www.federalreserve.gov/fomc",
    canCloseEarly: false,
    endDate: "2026-12-18T23:59:00Z",
    rulesText: "Official FOMC statement.",
    url: "https://polymarket.com/market/fed-dec",
  });

  const km = auditResolutionRisk({
    venue: "kalshi",
    marketId: "KXFED-26DEC",
    title: "Fed interest rate cut December 2026 FOMC meeting",
    yesPrice: 0.58,
    volume24hUsd: 120000,
    resolutionSource: "https://kalshi.com/rules/fed",
    canCloseEarly: true,
    earlyCloseCondition: "Closes immediately upon FOMC release",
    endDate: "2026-12-16T19:00:00Z",
    rulesText: "Resolves early upon release.",
    url: "https://kalshi.com/markets/kxfed",
  });

  const diffs = detectCrossVenueDivergence([pm], [km]);
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].spreadCents, 6);
  assert.ok(diffs[0].expiryDiffHours >= 48);
  assert.ok(diffs[0].resolutionRiskScore >= 60);
});

test("buildRiskMarkdownReport renders structured summary sections", () => {
  const md = buildRiskMarkdownReport({
    markets: [],
    crossVenueDiffs: [],
    whaleData: { whales: [], timePeriod: "month", orderBy: "PNL" },
    generatedAt: "2026-12-05T00:00:00Z",
  });
  assert.match(md, /PredGuard Resolution Risk & Whale Intelligence Report/);
  assert.match(md, /Cross-Venue Rule Divergence Alerts/);
});
