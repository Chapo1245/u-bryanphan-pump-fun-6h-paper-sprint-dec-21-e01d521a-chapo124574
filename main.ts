// Probe-and-Ladder: a deterministic pump.fun paper-trading bot.
//
// Idea: most launches die in their first minute, and the few that run
// run far. So the first tranche is a cheap probe, bought young when a
// coin's real SOL reserve first crosses a few SOL with sellers absent;
// size only ever grows into proven strength (ladder adds at +30% and
// +90% on blended cost). Losers are cut at -13% having only ever risked
// the probe; winners are allowed +120% with a wide trailing give-back.
// One round trip per coin, at most five coins at once, so fees and a
// single rug can never compound.
//
// Guardrails it is built around: >=20 round trips of >=0.01 SOL (entry
// bar relaxes as the window ages if round trips are behind pace),
// max drawdown far under 50% (small stakes vs 10 SOL capital, capped
// loss per trade), byte-identical reruns (no clock, no randomness,
// iteration only over insertion-ordered maps and the batch's events).

import { runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

// ---- tunables -------------------------------------------------------------
// Entry is deliberately early and plain (first real-reserve crossing with a
// small crowd present); the edge, if any, is in the exit shape: cut losers
// at -13%, let winners run to +120% with a wide trailing give-back. Three
// shapes were graded on the dev window (late momentum, early sniper, dip
// reversion); all bled fees, and path analysis showed the winners were
// being capped while losers were given room -- hence this asymmetry.
const WINDOW_SLOTS = 300; // ~2 minutes of flow (slot ~0.4s)
const MIN_REAL_SOL = 2.2;
const MAX_REAL_SOL = 7;
const MIN_PRICE_MOVE = 0.0;
const MAX_PRICE_MOVE = 0.85; // chasing a vertical candle is how you become exit liquidity
const MIN_BUYERS = 2;
const MIN_NET_BUY_SOL = 0.0;
const MAX_STAKE_SOL = 0.05; // probe tranche; size comes from ladder adds
const TAKE_PROFIT = 1.2;
const STOP_LOSS = -0.13;
const TRAIL_ARM = 0.5; // once up this much, protect the gain
const TRAIL_GIVEBACK = 0.25; // exit if it falls this far from the peak ratio
const MAX_HOLD_SLOTS = 6000; // ~40 minutes
const MAX_ENTRIES = 70; // hard cap: overtrading is pure fee bleed
const SLIPPAGE_BPS = 2500;

interface Flow {
  slot: number;
  buySol: number;
  sellSol: number;
  buyer: string | null;
  price: number;
}
interface Coin {
  creator: string | null;
  creatorSold: boolean;
  flow: Flow[];
  firstSlot: number;
  trades: number;
}
interface Held {
  entrySlot: number;
  peakRatio: number;
  selling: boolean;
  adds: number;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const traded = new Set<string>();
let entries = 0;
let roundTrips = 0;
let firstSlotSeen = -1;

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken <= 0n) return 0;
  return Number(vQuote) / Number(vToken);
}

function ingest(batch: Batch): void {
  for (const e of batch.events) {
    let coin = coins.get(e.mint);
    if (!coin) {
      coin = { creator: null, creatorSold: false, flow: [], firstSlot: e.slot, trades: 0 };
      coins.set(e.mint, coin);
    }
    if (e.event === 'CreateEvent') {
      coin.creator = e.creator;
    } else if (e.event === 'TradeEvent') {
      coin.trades += 1;
      if (coin.creator === null) coin.creator = e.creator;
      if (!e.is_buy && e.user === coin.creator) coin.creatorSold = true;
      const sol = Number(BigInt(e.quote_amount)) / 1e9;
      coin.flow.push({
        slot: e.slot,
        buySol: e.is_buy ? sol : 0,
        sellSol: e.is_buy ? 0 : sol,
        buyer: e.is_buy ? e.user : null,
        price: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
      });
      // Keep only a little more than the scoring window.
      const cutoff = e.slot - WINDOW_SLOTS * 2;
      while (coin.flow.length > 0 && coin.flow[0].slot < cutoff) coin.flow.shift();
    }
  }
  for (const f of batch.fills) {
    if (f.side === 'sell' && f.status === 'filled') {
      roundTrips += 1;
      held.delete(f.mint);
    }
    if (f.side === 'buy' && f.status !== 'filled') traded.delete(f.mint);
  }
}

function windowStats(coin: Coin, nowSlot: number) {
  let buySol = 0;
  let sellSol = 0;
  let biggestBuy = 0;
  let firstPrice = 0;
  let lastPrice = 0;
  const buyers = new Set<string>();
  for (const f of coin.flow) {
    if (f.slot < nowSlot - WINDOW_SLOTS) continue;
    if (firstPrice === 0) firstPrice = f.price;
    lastPrice = f.price;
    buySol += f.buySol;
    sellSol += f.sellSol;
    if (f.buySol > biggestBuy) biggestBuy = f.buySol;
    if (f.buyer) buyers.add(f.buyer);
  }
  const move = firstPrice > 0 && lastPrice > 0 ? lastPrice / firstPrice - 1 : 0;
  return { buySol, sellSol, biggestBuy, buyers: buyers.size, move };
}

function exits(state: BotState, batch: Batch, orders: OrderInput[]): void {
  for (const [mint, pos] of state.positions) {
    const h = held.get(mint) ?? { entrySlot: batch.slot, peakRatio: 1, selling: false, adds: 0 };
    held.set(mint, h);
    if (h.selling) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete || pos.cost_lamports <= 0n) continue;
    const markSol = (Number(pos.token_amount) * priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves)) / 1;
    const ratio = markSol / Number(pos.cost_lamports);
    if (ratio > h.peakRatio) h.peakRatio = ratio;
    const coin = coins.get(mint);
    const stats = coin ? windowStats(coin, batch.slot) : null;
    const flowDied = stats !== null && stats.sellSol > stats.buySol * 1.6 && stats.sellSol > 0.5;
    const creatorDumped = coin?.creatorSold === true;
    const reason =
      ratio - 1 >= TAKE_PROFIT ||
      ratio - 1 <= STOP_LOSS ||
      (h.peakRatio - 1 >= TRAIL_ARM && ratio <= h.peakRatio - TRAIL_GIVEBACK) ||
      batch.slot - h.entrySlot >= MAX_HOLD_SLOTS ||
      creatorDumped || (flowDied && ratio < 0.92);
    if (reason && orders.length < state.hello.caps.max_orders_per_batch) {
      h.selling = true;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SLIPPAGE_BPS });
    }
  }
  // Forget holds the account no longer reports (completed / flattened).
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint)) held.delete(mint);
  }
}

// Ladder adds: size only ever grows into proven strength. The probe is
// small because most launches die; a coin up +30% on its blended cost has
// earned a second tranche, up +90% a third. Losers never get averaged.
const ADD_AT_RATIO = [1.3, 1.9];
const ADD_STAKE_SOL = [0.12, 0.25];

function ladderAdds(state: BotState, batch: Batch, orders: OrderInput[]): void {
  let free = state.freeCashLamports();
  const tx = state.txFeeLamports();
  for (const [mint, pos] of state.positions) {
    if (orders.length >= state.hello.caps.max_orders_per_batch) break;
    const h = held.get(mint);
    const curve = state.curves.get(mint);
    if (!h || h.selling || h.adds >= ADD_AT_RATIO.length) continue;
    if (!curve || curve.complete || pos.cost_lamports <= 0n) continue;
    const mark = Number(pos.token_amount) * priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    const ratio = mark / Number(pos.cost_lamports);
    if (ratio < ADD_AT_RATIO[h.adds]) continue;
    const cap = state.maxBuyLamports(mint);
    const want = BigInt(Math.floor(ADD_STAKE_SOL[h.adds] * 1e9));
    const amount = want < cap ? want : (cap * 98n) / 100n;
    if (amount < 15_000_000n || free < amount + tx) continue;
    orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: SLIPPAGE_BPS });
    h.adds += 1;
    free -= amount + tx;
  }
}

function entriesFor(state: BotState, batch: Batch, orders: OrderInput[]): void {
  if (entries >= MAX_ENTRIES) return;
  const elapsed = firstSlotSeen < 0 ? 0 : batch.slot - firstSlotSeen;
  // Pace guardrail: aim for 20 round trips inside ~40k slots (~4.5h);
  // if behind, shave the entry bar instead of panic-buying at the end.
  const behindPace = roundTrips + held.size < Math.min(20, 4 + elapsed / 2200);
  const moveBar = behindPace ? MIN_PRICE_MOVE * 0.5 : MIN_PRICE_MOVE;
  const buyerBar = behindPace ? Math.max(3, MIN_BUYERS - 2) : MIN_BUYERS;
  let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
  let free = state.freeCashLamports();
  const tx = state.txFeeLamports();

  // Candidates: coins touched by this batch, in batch order (deterministic).
  const seenNow = new Set<string>();
  for (const e of batch.events) {
    if (slotsFree <= 0 || orders.length >= state.hello.caps.max_orders_per_batch) break;
    if (e.event !== 'TradeEvent' || seenNow.has(e.mint)) continue;
    seenNow.add(e.mint);
    const mint = e.mint;
    if (traded.has(mint) || state.positions.has(mint)) continue;
    const coin = coins.get(mint);
    const curve = state.curves.get(mint);
    if (!coin || !curve || curve.complete || coin.creatorSold) continue;
    const realSol = Number(curve.real_quote_reserves) / 1e9;
    const minReal = behindPace ? MIN_REAL_SOL * 0.7 : MIN_REAL_SOL;
    if (realSol < minReal || realSol > MAX_REAL_SOL) continue;
    const s = windowStats(coin, batch.slot);
    if (s.buyers < buyerBar) continue;
    if (s.buySol - s.sellSol < MIN_NET_BUY_SOL) continue;
    if (s.sellSol > s.buySol * 0.35) continue;
    const maxAge = behindPace ? 6000 : 1500;
    const maxTrades = behindPace ? 80 : 25;
    if (batch.slot - coin.firstSlot > maxAge || coin.trades > maxTrades) continue; // probe only a young coin
    if (s.move < moveBar || s.move > MAX_PRICE_MOVE) continue;

    const cap = state.maxBuyLamports(mint);
    const conviction = Math.min(1, (s.buySol - s.sellSol) / 6) * 0.5 + Math.min(1, s.buyers / 14) * 0.5;
    const want = BigInt(Math.floor((0.05 + (MAX_STAKE_SOL - 0.05) * conviction) * 1e9));
    const amount = want < cap ? want : (cap * 98n) / 100n;
    if (amount < 15_000_000n) continue; // >=0.015 SOL: round-trip bar with margin
    if (free < amount + tx) continue;
    orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: SLIPPAGE_BPS });
    traded.add(mint);
    held.set(mint, { entrySlot: batch.slot, peakRatio: 1, selling: false, adds: 0 });
    entries += 1;
    slotsFree -= 1;
    free -= amount + tx;
  }
}

await runBot({
  onBatch(state, batch) {
    if (firstSlotSeen < 0) firstSlotSeen = batch.slot;
    ingest(batch);
    const orders: OrderInput[] = [];
    exits(state, batch, orders);
    ladderAdds(state, batch, orders);
    entriesFor(state, batch, orders);
    return orders;
  },
});
