// Paced Confirmed-Flow Scalp — pump.fun replay, deterministic, causal only.
//
// Paradigm (fresh vs v1 birth-probe pyramid): never probe at birth and never
// pyramid. Enter once per coin, only after demand is already confirmed
// (real SOL reserve built, price a multiple of creation, broad unique-buyer
// flow in the last two minutes, no dominant seller), with a tight buy
// slippage cap so a price that ran away during the 2-slot latency rejects
// instead of chasing. Exit fast: modest take-profit, hard stop, trailing
// stop once in profit, time stop, and flow-death stop.
//
// Guardrail pacing: the final window needs >=20 distinct round-trip mints
// (buy >= 0.01 SOL) in 6 hours, so selectivity is paced. While ahead of a
// ~5.2 coins/hour pace only the strict tier trades; behind pace, wider
// tiers unlock at smaller size. Size is always capped below the harness
// 1%-of-real-reserve order cap, so orders are not size-rejected.
import { runBot } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;

interface Tier {
  ageLo: number; ageHi: number; realMin: number;
  multLo: number; multHi: number; uniq: number;
  flowMin: number; flowShare: number; sizeSol: number; peakFrac: number;
}
const TIERS: Tier[] = [
  { ageLo: 180, ageHi: 7200, realMin: 8, multLo: 2, multHi: 12, uniq: 10, flowMin: 4, flowShare: 0.65, sizeSol: 0.05, peakFrac: 0.7 },
  { ageLo: 120, ageHi: 10800, realMin: 5, multLo: 1.5, multHi: 15, uniq: 6, flowMin: 2.5, flowShare: 0.6, sizeSol: 0.035, peakFrac: 0.6 },
  { ageLo: 60, ageHi: 14400, realMin: 3, multLo: 1.2, multHi: 20, uniq: 4, flowMin: 1.5, flowShare: 0.55, sizeSol: 0.018, peakFrac: 0.5 },
];

const TAKE_PROFIT = 1.25;      // exit at +25% vs entry price
const STOP_LOSS = 0.82;        // exit at -18% vs entry price
const TRAIL_ARM = 1.18;        // trailing stop arms at +18%
const TRAIL_DROP = 0.85;       // ...and exits 15% below the peak
const TIME_STOP_SEC = 1200;    // 20 minutes maximum hold
const FLOW_DEATH_SEC = 240;    // no buy for 4 minutes after 5 held = exit
const BUY_SLIPPAGE_BPS = 400;  // reject if price ran >4% during latency
const SELL_SLIPPAGE_BPS = 2000;
const MAX_POSITIONS = 4;
const PACE_PER_HOUR = 5.2;

interface Coin {
  birthT: number; birthPrice: number; peak: number; lastPrice: number;
  realSol: number; trades: { t: number; buy: boolean; sol: number; user: string }[];
  attempted: boolean; lastBuyT: number;
}
interface Held { entryPrice: number; peak: number; entryT: number; lastBuyT: number; }

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const filledMints = new Set<string>();
let firstT: number | null = null;
let nowT = 0;

function priceOf(vQuote: bigint, vToken: bigint): number {
  return vToken > 0n ? Number(vQuote) / Number(vToken) : 0;
}

await runBot({
  onBatch(state, batch) {
    const orders: any[] = [];

    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') {
        filledMints.add(f.mint);
        const tok = Number(BigInt(f.token_amount));
        const cost = Number(BigInt(f.quote_lamports));
        const ep = tok > 0 ? cost / tok : 0;
        held.set(f.mint, { entryPrice: ep, peak: ep, entryT: nowT, lastBuyT: nowT });
      } else if (f.side === 'buy' && f.status !== 'filled') {
        const c = coins.get(f.mint);
        if (c) c.attempted = false; // rejected/failed: may retry later
      } else if (f.side === 'sell' && f.status === 'filled') {
        held.delete(f.mint);
      }
    }

    const touched = new Set<string>();
    for (const e of batch.events) {
      const t = Number(BigInt(e.timestamp));
      if (firstT === null) firstT = t;
      nowT = Math.max(nowT, t);
      if (e.event === 'CreateEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        coins.set(e.mint, {
          birthT: t, birthPrice: p, peak: p, lastPrice: p, realSol: 0,
          trades: [], attempted: false, lastBuyT: t,
        });
      } else if (e.event === 'TradeEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        let c = coins.get(e.mint);
        if (!c) {
          // First seen mid-life (window opened after creation): treat the
          // first observed price as the reference and age from observation.
          c = { birthT: t, birthPrice: p, peak: p, lastPrice: p, realSol: 0, trades: [], attempted: false, lastBuyT: t };
          coins.set(e.mint, c);
        }
        c.lastPrice = p;
        c.peak = Math.max(c.peak, p);
        c.realSol = Number(BigInt(e.real_quote_reserves)) / 1e9;
        c.trades.push({ t, buy: e.is_buy, sol: Number(BigInt(e.sol_amount)) / 1e9, user: e.user });
        while (c.trades.length && c.trades[0].t < t - 600) c.trades.shift();
        if (e.is_buy) {
          c.lastBuyT = t;
          const h = held.get(e.mint);
          if (h) h.lastBuyT = t;
        }
        touched.add(e.mint);
      }
    }
    if (firstT === null) return orders;

    // --- exits first: free slots before considering entries ---
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      const c = coins.get(mint);
      if (!pos || !c || h.entryPrice <= 0) continue;
      h.peak = Math.max(h.peak, c.lastPrice);
      const mult = c.lastPrice / h.entryPrice;
      const heldSec = nowT - h.entryT;
      const exit =
        mult >= TAKE_PROFIT ||
        mult <= STOP_LOSS ||
        (h.peak / h.entryPrice >= TRAIL_ARM && c.lastPrice <= h.peak * TRAIL_DROP) ||
        heldSec >= TIME_STOP_SEC ||
        (heldSec >= 300 && nowT - h.lastBuyT >= FLOW_DEATH_SEC);
      const pendingSell = [...state.pending.values()].some(
        (p) => p.order.side === 'sell' && p.order.mint === mint,
      );
      if (exit && !pendingSell) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }

    // --- paced entries ---
    const elapsedH = Math.max(0, (nowT - firstT) / 3600);
    const pendingBuys = [...state.pending.values()].filter((p) => p.order.side === 'buy').length;
    const distinct = filledMints.size + pendingBuys;
    const deficit = (elapsedH + 0.4) * PACE_PER_HOUR - distinct;
    const tier = deficit >= 4 ? TIERS[2] : deficit >= 2 ? TIERS[1] : TIERS[0];
    const distinctCap = 8 + elapsedH * 6;

    if (distinct < distinctCap && state.committedPositionCount() + orders.length < MAX_POSITIONS) {
      // Deterministic candidate order: strongest recent buy flow first.
      const cands: { mint: string; flow: number }[] = [];
      for (const mint of touched) {
        const c = coins.get(mint);
        if (!c || c.attempted || held.has(mint) || filledMints.has(mint)) continue;
        const age = nowT - c.birthT;
        const mult = c.birthPrice > 0 ? c.lastPrice / c.birthPrice : 0;
        if (age < tier.ageLo || age > tier.ageHi) continue;
        if (c.realSol < tier.realMin) continue;
        if (mult < tier.multLo || mult > tier.multHi) continue;
        if (c.lastPrice < tier.peakFrac * c.peak) continue;
        let buySol = 0, sellSol = 0, maxSell = 0;
        const buyers = new Set<string>();
        for (const tr of c.trades) {
          if (tr.t >= nowT - 300 && tr.buy) buyers.add(tr.user);
          if (tr.t >= nowT - 120) {
            if (tr.buy) buySol += tr.sol;
            else { sellSol += tr.sol; maxSell = Math.max(maxSell, tr.sol); }
          }
        }
        if (buyers.size < tier.uniq) continue;
        if (buySol < tier.flowMin) continue;
        if (buySol / (buySol + sellSol + 1e-9) < tier.flowShare) continue;
        if (maxSell > 0.12 * Math.max(c.realSol, 1)) continue;
        cands.push({ mint, flow: buySol });
      }
      cands.sort((a, b) => b.flow - a.flow || (a.mint < b.mint ? -1 : 1));
      for (const cand of cands) {
        if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= MAX_POSITIONS) break;
        const c = coins.get(cand.mint)!;
        const sizeSol = Math.min(tier.sizeSol, 0.008 * c.realSol);
        if (sizeSol < 0.0105) continue;
        const size = BigInt(Math.floor(sizeSol * 1e9));
        if (size > state.freeCashLamports()) continue;
        c.attempted = true;
        orders.push({ side: 'buy', mint: cand.mint, quote_lamports: size, max_slippage_bps: BUY_SLIPPAGE_BPS });
      }
    }
    return orders;
  },
});
