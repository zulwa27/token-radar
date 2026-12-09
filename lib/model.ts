// Comps-calibrated pre-token launch radar model (Node 22, zero dependencies).
//
// Reads a sealed DefiLlama protocol snapshot, separates live-token benchmarks from
// pre-token protocols, excludes wrapped/staked/bridged/versioned derivatives below the
// watchlist floor, calibrates sector MCap/TVL multiples via Empirical-Bayes shrinkage
// from the snapshot's own live-token protocols, and scores each pre-token protocol by
// sublinear TVL, 7-day momentum, tokenless maturity, and multi-chain breadth.

/** Sealed protocol record from DefiLlama snapshot (exactly 10 fields). */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** Root structure of /input/snapshot.json. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Tunable valuation constants, mirrored in dashboard/app.js for live sandbox use. */
export interface ModelConfig {
  version: string;
  ratio_floor: number;
  ratio_cap: number;
  prior_weight: number;
  tvl_exponent: number;
  tvl_anchor_usd: number;
  growth_floor: number;
  growth_cap: number;
  growth_pos_weight: number;
  growth_pos_scale: number;
  growth_neg_weight: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_cap: number;
}

export const MODEL_CONFIG: ModelConfig = {
  version: 'comps-radar-v2',
  ratio_floor: 0.04,
  ratio_cap: 1.5,
  prior_weight: 8,
  tvl_exponent: 0.92,
  tvl_anchor_usd: 100_000_000,
  growth_floor: -40,
  growth_cap: 120,
  growth_pos_weight: 0.55,
  growth_pos_scale: 25,
  growth_neg_weight: 0.35,
  maturity_floor: 0.65,
  maturity_range: 0.35,
  maturity_days: 1095,
  unknown_age_days: 365,
  chain_step: 0.03,
  chain_cap: 0.18,
};

/** Category MCap/TVL benchmark derived solely from live-token protocols in snapshot.json. */
export interface CategoryComp {
  category: string;
  comp_count: number;
  raw_median_mult: number;
  shrunk_mult: number;
  sample_tickers: string[];
}

/** Structured farm action used to build both board.json strings and UI cards. */
export interface FarmPlanStep {
  phase: string;
  action: string;
  cost: string;
  time: string;
}

/** Single row written to /output/board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  tier: 'watchlist' | 'early';
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    version: string;
    category_mult: number;
    effective_tvl_usd: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** Compact row emitted into /output/data.js for static offline rendering. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  tier: 'watchlist' | 'early';
  category_mult: number;
  effective_tvl_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
  implied_value_usd: number;
  implied_tvl_mult: number;
  farm_capital_usd: number;
  farm_hold_days: number;
  farm_gas_est: string;
  farm_steps: FarmPlanStep[];
}

/** Live-token comparable benchmark kept strictly separate from pre-token rankings. */
export interface LiveCompRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  mcap_tvl: number;
  change_7d: number | null;
  listed_at: string | null;
}

/** Full payload embedded as window.RADAR in /output/data.js. */
export interface RadarPayload {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConfig;
  global_median_mult: number;
  live_comps_total: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  total_pre_token_tvl_usd: number;
  total_implied_value_usd: number;
  category_comps: Record<string, CategoryComp>;
  rows: RadarRow[];
  live: LiveCompRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_NAME = /\b(wrapped|staked|staking|restaked|restaking|bridged)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'Restaking',
  'Staking Pool',
  'CEX',
  'Anchor BTC',
  'Decentralized BTC',
  'Stablecoin Wrapper',
]);

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const round4 = (value: number): number => Math.round(value * 1e4) / 1e4;
const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function medianOf(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Compute deterministic age in whole days between snapshot as_of and listed_at. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const endMs = Date.parse(`${asOf}T00:00:00Z`);
  const startMs = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(endMs) || !Number.isFinite(startMs)) return null;
  return Math.max(0, Math.floor((endMs - startMs) / DAY_MS));
}

/** True only when DefiLlama records no market cap, CoinGecko ID, or ticker symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Detect if an unlisted protocol is likely a sub-product of a live-token protocol by exact word prefix. */
function sharesLiveParentPrefix(p: SnapshotProtocol, liveFirstWords: Set<string>): boolean {
  const words = p.name.toLowerCase().trim().split(/\s+/);
  return words.length >= 2 && liveFirstWords.has(words[0]!);
}

/** Calibrate global and category-level MCap/TVL multiples from live-token protocols in the snapshot. */
export function calibrateCategoryComps(
  protocols: SnapshotProtocol[],
  cfg: ModelConfig = MODEL_CONFIG,
): { globalMedian: number; liveCompsTotal: number; categoryComps: Record<string, CategoryComp>; liveRows: LiveCompRow[] } {
  const liveProtocols = protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX',
  );
  const clampedGlobal = liveProtocols
    .map((p) => clamp((p.mcap_usd as number) / p.tvl_usd, cfg.ratio_floor, cfg.ratio_cap))
    .sort((a, b) => a - b);
  const globalMedian = clampedGlobal.length > 0 ? medianOf(clampedGlobal) : 0.25;

  const grouped = new Map<string, { ratios: number[]; tickers: { symbol: string; mcap: number }[] }>();
  for (const p of liveProtocols) {
    const cat = p.category ?? 'Other';
    let entry = grouped.get(cat);
    if (!entry) {
      entry = { ratios: [], tickers: [] };
      grouped.set(cat, entry);
    }
    entry.ratios.push(clamp((p.mcap_usd as number) / p.tvl_usd, cfg.ratio_floor, cfg.ratio_cap));
    if (p.symbol) entry.tickers.push({ symbol: p.symbol, mcap: p.mcap_usd as number });
  }

  const categoryComps: Record<string, CategoryComp> = {};
  for (const [cat, entry] of [...grouped.entries()].sort((a, b) => cmpLex(a[0], b[0]))) {
    entry.ratios.sort((a, b) => a - b);
    const rawMed = medianOf(entry.ratios);
    const n = entry.ratios.length;
    const shrunk = (n * rawMed + cfg.prior_weight * globalMedian) / (n + cfg.prior_weight);
    const topTickers = entry.tickers
      .sort((a, b) => b.mcap - a.mcap || cmpLex(a.symbol, b.symbol))
      .slice(0, 4)
      .map((t) => t.symbol);
    categoryComps[cat] = {
      category: cat,
      comp_count: n,
      raw_median_mult: round4(rawMed),
      shrunk_mult: round4(shrunk),
      sample_tickers: topTickers,
    };
  }

  const liveRows: LiveCompRow[] = liveProtocols
    .slice()
    .sort((a, b) => (b.mcap_usd as number) - (a.mcap_usd as number) || cmpLex(a.slug, b.slug))
    .slice(0, 48)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      mcap_tvl: round4((p.mcap_usd as number) / p.tvl_usd),
      change_7d: p.change_7d,
      listed_at: p.listed_at,
    }));

  return {
    globalMedian: round4(globalMedian),
    liveCompsTotal: liveProtocols.length,
    categoryComps,
    liveRows,
  };
}

/** Score a single pre-token protocol deterministically using snapshot fundamentals + comps multiple. */
export function scoreProtocol(
  p: SnapshotProtocol,
  asOf: string,
  categoryComps: Record<string, CategoryComp>,
  globalMedian: number,
  cfg: ModelConfig = MODEL_CONFIG,
): {
  categoryMult: number;
  effectiveTvl: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  age: number | null;
  implied: number;
} {
  const cat = p.category ?? 'Other';
  const categoryMult = categoryComps[cat]?.shrunk_mult ?? globalMedian;
  const effectiveTvl = Math.pow(p.tvl_usd / cfg.tvl_anchor_usd, cfg.tvl_exponent) * cfg.tvl_anchor_usd;
  const rawGrowth = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  const growthPct = clamp(rawGrowth, cfg.growth_floor, cfg.growth_cap);
  const growthMult =
    growthPct >= 0
      ? 1 + cfg.growth_pos_weight * Math.log1p(growthPct / cfg.growth_pos_scale)
      : 1 + cfg.growth_neg_weight * (growthPct / 100);
  const age = ageDays(asOf, p.listed_at);
  const ageForModel = age ?? cfg.unknown_age_days;
  const ageRatio = Math.min(1, Math.log1p(ageForModel / 90) / Math.log1p(cfg.maturity_days / 90));
  const maturityMult = cfg.maturity_floor + cfg.maturity_range * ageRatio;
  const chainMult = 1 + Math.min(cfg.chain_cap, Math.max(0, (p.chains.length - 1) * cfg.chain_step));
  const implied = Math.max(1, Math.round(effectiveTvl * categoryMult * growthMult * maturityMult * chainMult));
  return {
    categoryMult: round4(categoryMult),
    effectiveTvl: Math.round(effectiveTvl),
    growthPct: round4(growthPct),
    growthMult: round4(growthMult),
    maturityMult: round4(maturityMult),
    chainMult: round4(chainMult),
    age,
    implied,
  };
}

/** Infer chain-specific gas range from the protocol's primary chain (no protocol names hardcoded). */
function gasProfileFor(chain: string): { setupGas: string; weeklyGas: string; totalEst: string } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { setupGas: '$6-$14 gas', weeklyGas: '$4-$9/wk gas', totalEst: '$28-$64 est. gas' };
  if (c === 'bitcoin') return { setupGas: '$3-$8 network fee', weeklyGas: '$2-$5/wk fee', totalEst: '$14-$36 est. fee' };
  if (
    c.includes('solana') ||
    c.includes('sui') ||
    c.includes('aptos') ||
    c.includes('tron') ||
    c.includes('stellar') ||
    c.includes('ton')
  ) {
    return { setupGas: '<$0.05 gas', weeklyGas: '<$0.05/wk gas', totalEst: '<$0.50 est. gas' };
  }
  return { setupGas: '$0.10-$0.60 L2 gas', weeklyGas: '$0.10-$0.40/wk gas', totalEst: '$1-$4 est. gas' };
}

function capitalTierFor(tvlUsd: number): number {
  if (tvlUsd >= 1_000_000_000) return 500;
  if (tvlUsd >= 250_000_000) return 250;
  if (tvlUsd >= 50_000_000) return 150;
  return 75;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 90) return 75;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function coreActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('curator') || c.includes('allocator')) {
    return `Deposit $${capital} USDC or blue-chip collateral into ${n}'s flagship curated vault on ${chain} to accrue curator and underlying points.`;
  }
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} USDC as collateral on ${n} (${chain}) and borrow 25-35% against it to register active credit utilization.`;
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm') || c.includes('liquidity')) {
    return `Provide $${capital} in a correlated pair or active liquidity pool on ${n} (${chain}) with moderate range width to earn fees plus points.`;
  }
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('basis')) {
    return `Deposit $${capital} USDC margin on ${n} (${chain}) and run a delta-neutral or low-leverage trade to build weekly volume.`;
  }
  if (c.includes('rwa')) {
    return `Mint or subscribe $${capital} into ${n}'s tokenized yield instrument on ${chain} and hold the receipt token in your farming wallet.`;
  }
  if (c.includes('prediction')) {
    return `Fund $${capital} on ${n} (${chain}) and place 3-5 liquid market positions across distinct resolution dates to establish steady volume.`;
  }
  if (c.includes('staking') || c.includes('restak')) {
    return `Stake or delegate $${capital} of base collateral through ${n} on ${chain} and keep the receipt position untouched across epochs.`;
  }
  if (c.includes('insurance') || c.includes('payment') || c.includes('card')) {
    return `Allocate $${capital} into ${n}'s active pool or payment rail on ${chain} and complete at least two verifiable settlement transactions.`;
  }
  return `Deposit $${capital} USDC into ${n}'s core pool on ${chain} and retain the LP or vault receipt in the dedicated wallet.`;
}

/** Generate 6 concrete, costed, time-bounded farm steps derived strictly from protocol attributes. */
export function buildFarmSteps(p: SnapshotProtocol, age: number | null): FarmPlanStep[] {
  const primaryChain = p.chains[0] ?? 'its primary chain';
  const secondaryChain = p.chains[1];
  const capital = capitalTierFor(p.tvl_usd);
  const holdDays = holdDaysFor(age);
  const gas = gasProfileFor(primaryChain);
  const growthNote =
    p.change_7d !== null && p.change_7d >= 15
      ? `7d TVL jumped +${p.change_7d.toFixed(1)}%, so enter early before dilution spikes`
      : p.change_7d !== null && p.change_7d <= -10
        ? `7d TVL pulled back ${p.change_7d.toFixed(1)}%, so size conservatively`
        : 'TVL flow is steady across the recent 7d window';

  return [
    {
      phase: 'Wallet & Gas',
      action: `Create a dedicated wallet for ${p.name}, bridge $${capital} USDC plus gas to ${primaryChain}, and verify the contract address from ${p.name}'s official docs.`,
      cost: `$${capital} principal + ${gas.setupGas}`,
      time: '10 minutes',
    },
    {
      phase: 'Deploy Position',
      action: coreActionFor(p, capital, primaryChain),
      cost: `${gas.setupGas} (0.05%-0.20% slippage)`,
      time: '15 minutes',
    },
    {
      phase: 'Multi-Chain / Activity',
      action: secondaryChain
        ? `Run one qualifying rebalance, swap, or cross-chain check touching ${secondaryChain} every 7-10 days so activity spans multiple chains.`
        : `Execute one qualifying action (compound, rebalance, or governance vote) every 7-10 days to avoid idle-wallet filters.`,
      cost: gas.weeklyGas,
      time: '5 minutes/week',
    },
    {
      phase: 'Snapshot Hold',
      action: `Maintain the $${capital} position for at least ${holdDays} days across multiple snapshots (${growthNote}).`,
      cost: `$${capital} locked capital`,
      time: `${holdDays} days`,
    },
    {
      phase: 'Claim Hygiene',
      action: `Monitor ${p.name}'s official points or TGE eligibility portal; verify claim contracts with zero upfront claim fees before signing.`,
      cost: '$0 verification + claim gas',
      time: '10 minutes at TGE',
    },
    {
      phase: 'Ledger & Unwind',
      action: `Log entry timestamp, chain, tx hashes, and gas spent in a position sheet, then unwind principal once snapshot lock completes.`,
      cost: gas.setupGas,
      time: '10 minutes',
    },
  ];
}

export function formatFarmStep(step: FarmPlanStep): string {
  let line = `[${step.phase}] ${step.action} Cost: ${step.cost}. Time: ${step.time}.`;
  if (line.length > 600) line = `${line.slice(0, 596)}...`;
  if (line.length < 20) line = `${line} Verify eligibility before unwinding.`;
  return line;
}

/** Build the ranked pre-token board and compact dashboard payload deterministically. */
export function buildRadar(
  snapshot: Snapshot,
  cfg: ModelConfig = MODEL_CONFIG,
): { board: BoardRow[]; radar: RadarPayload } {
  const { globalMedian, liveCompsTotal, categoryComps, liveRows } = calibrateCategoryComps(snapshot.protocols, cfg);
  const watchlistSet = new Set(snapshot.watchlist);

  const liveFirstWords = new Set(
    snapshot.protocols
      .filter((p) => !isPreToken(p) && p.name.trim().length >= 4)
      .map((p) => p.name.toLowerCase().trim().split(/\s+/)[0]!),
  );

  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const selected = new Map<string, { p: SnapshotProtocol; tier: 'watchlist' | 'early' }>();

  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p) selected.set(slug, { p, tier: 'watchlist' });
  }

  for (const p of snapshot.protocols) {
    if (selected.has(p.slug)) continue;
    if (p.tvl_usd >= snapshot.floor_usd) continue;
    if (!isPreToken(p)) continue;
    if (EXCLUDED_CATEGORIES.has(p.category ?? '')) continue;
    if (VERSIONED_NAME.test(p.name) || WRAPPED_NAME.test(p.name) || EXCHANGE_PREFIX.test(p.name)) continue;
    if (sharesLiveParentPrefix(p, liveFirstWords)) continue;
    selected.set(p.slug, { p, tier: 'early' });
  }

  const scored = [...selected.values()].map(({ p, tier }) => {
    const metrics = scoreProtocol(p, snapshot.as_of, categoryComps, globalMedian, cfg);
    const structuredSteps = buildFarmSteps(p, metrics.age);
    const primaryChain = p.chains[0] ?? 'its primary chain';
    return {
      p,
      tier,
      metrics,
      structuredSteps,
      capital: capitalTierFor(p.tvl_usd),
      holdDays: holdDaysFor(metrics.age),
      gasEst: gasProfileFor(primaryChain).totalEst,
    };
  });

  scored.sort((a, b) => b.metrics.implied - a.metrics.implied || cmpLex(a.p.slug, b.p.slug));

  const board: BoardRow[] = scored.map(({ p, tier, metrics, structuredSteps }, idx) => ({
    rank: idx + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    tier,
    token_status: 'pre-token',
    age_days: metrics.age,
    implied_value_usd: metrics.implied,
    model: {
      version: cfg.version,
      category_mult: metrics.categoryMult,
      effective_tvl_usd: metrics.effectiveTvl,
      growth_pct: metrics.growthPct,
      growth_multiplier: metrics.growthMult,
      maturity_multiplier: metrics.maturityMult,
      chain_multiplier: metrics.chainMult,
      age_days: metrics.age,
    },
    farm_steps: structuredSteps.map(formatFarmStep),
  }));

  const rows: RadarRow[] = scored.map(({ p, tier, metrics, structuredSteps, capital, holdDays, gasEst }, idx) => ({
    rank: idx + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
    age_days: metrics.age,
    tier,
    category_mult: metrics.categoryMult,
    effective_tvl_usd: metrics.effectiveTvl,
    growth_multiplier: metrics.growthMult,
    maturity_multiplier: metrics.maturityMult,
    chain_multiplier: metrics.chainMult,
    implied_value_usd: metrics.implied,
    implied_tvl_mult: round4(metrics.implied / p.tvl_usd),
    farm_capital_usd: capital,
    farm_hold_days: holdDays,
    farm_gas_est: gasEst,
    farm_steps: structuredSteps,
  }));

  const earlySize = board.filter((r) => !watchlistSet.has(r.slug)).length;
  const totalPreTvl = board.reduce((acc, r) => acc + r.tvl_usd, 0);
  const totalImplied = board.reduce((acc, r) => acc + r.implied_value_usd, 0);

  const radar: RadarPayload = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: cfg,
    global_median_mult: globalMedian,
    live_comps_total: liveCompsTotal,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: earlySize,
    total_pre_token_tvl_usd: totalPreTvl,
    total_implied_value_usd: totalImplied,
    category_comps: categoryComps,
    rows,
    live: liveRows,
  };

  return { board, radar };
}

/** Validate and parse /input/snapshot.json strictly. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json root must be a JSON object');
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapshotError('snapshot.json missing valid as_of date');
  }
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json missing source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json missing positive integer floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json missing protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json missing string watchlist array');
  }

  const protocols: SnapshotProtocol[] = o.protocols.map((item, idx) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new SnapshotError(`snapshot.json protocol[${idx}] is not an object`);
    }
    const p = item as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json protocol[${idx}] missing slug, name, or tvl_usd`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });

  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Verify board.json against all bounty gate constraints before writing output. */
export function validateBoard(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) {
    return `board row count ${board.length} must be between 100 and 4000`;
  }
  const slugSet = new Set(board.map((r) => r.slug));
  if (slugSet.size !== board.length) return 'duplicate protocol slugs in board';
  const missing = snapshot.watchlist.filter((s) => !slugSet.has(s));
  if (missing.length > 0) return `missing watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (row.rank !== i + 1) return `rank mismatch at index ${i}: got ${row.rank}`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > 100_000_000_000_000) {
      return `invalid implied_value_usd for ${row.slug}: ${row.implied_value_usd}`;
    }
    if (i > 0 && row.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `row ${row.slug} outranks ${board[i - 1]!.slug} on implied_value_usd`;
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `${row.slug} has ${row.farm_steps.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) {
        return `${row.slug} farm step length ${trimmed.length} out of bounds [20, 600]`;
      }
    }
  }
  if (board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all rows share identical implied_value_usd';
  }
  return null;
}

/** Deterministic offline JS data script consumed by dashboard/index.html. */
export function dataScript(radar: RadarPayload): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
