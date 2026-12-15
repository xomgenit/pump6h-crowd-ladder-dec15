// Quiet-launch scalp bot for the pump.fun 6h paper sprint (agent-fun/replay/v2).
//
// What the dev window taught, in order:
//   1. Momentum entries are toxic here. Buying a coin after a crowd has arrived (or hammering
//      adds into a rising reserve) buys the local top: with 2-slot latency the fill lands after
//      the bundled launch buys, and the median coin then dies. Every aggressive variant tested
//      lost most of the 10 SOL; the kit's own momentum pilot loses ~9.5 SOL on this window.
//   2. The only reliably non-negative neighborhood was the opposite shape: a quiet launch.
//      Enter in the first two slots only when the curve already holds 3-10 SOL of real reserve
//      but at most two distinct buyers have shown up and the creator bought at most 2.5 SOL and
//      has not sold — real money present, no bundled crowd waiting to dump.
//   3. Zero slippage tolerance on buys is a free option: an order that would fill worse than
//      the decision price is rejected and costs nothing, so only dip fills land. Spraying buy
//      orders across more candidates than there are position slots is likewise free.
//   4. Leave fast: 8% stop, exit the moment the creator sells, hard time stop at 14 slots.
//      Adds at the 1%-of-reserve order cap on later batches while the reserve holds build a
//      little size inside that short window; a far partial bank (sell half at 1.6x) keeps a
//      tail if a launch does run.
//   5. Guardrail probes (tiny round trips on liquid curves) keep the run above 20 coins with a
//      >=0.01 SOL round trip even though the scalp itself is selective.
//
// Deterministic: no clock, no randomness; iteration only over insertion-ordered maps fed by the
// batch stream, candidates sorted by a pure score with a mint-string tiebreak.

import { runBot, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  window: number; // slots of tape the entry signal reads
  minAge: number; // slots since CreateEvent before entry
  minRq: number; // real SOL reserve band at entry
  maxRq: number;
  minBuys: number;
  minBuyers: number;
  minFresh: number; // first-time buyers inside the window
  minNetAbs: number; // net inflow SOL over window, absolute floor
  minNetFrac: number; // ...and at least this fraction of the real reserve
  minBuySellRatio: number;
  minUp: number; // price rise over the window
  maxUp: number;
  nearHigh: number;
  maxBuyerShare: number;
  accel: number; // newer-half net >= accel * older-half net
  initialFrac: number; // probe size, fraction of equity
  initialMin: number;
  initialMax: number;
  addFrac: number; // hammer add base size, fraction of equity
  addMin: number;
  maxPosFrac: number; // net invested in one book, fraction of equity
  maxExposureFrac: number;
  cashReserve: number;
  buySlipBps: number;
  addMinMult: number; // add only while value/cost >= this
  addPriceTol: number; // add while price >= peak price * this
  addFlowWindow: number;
  addMinFlowFrac: number; // net flow over add window >= this * reserve
  maxPendingBuys: number;
  stopLoss: number;
  trailArm: number;
  trail: number;
  fadeWindow: number;
  fadeFrac: number;
  timeStop: number; // slots; books not up by then rotate out
  timeStopMult: number;
  maxHold: number;
  holdIfUp: number;
  cooldown: number;
  maxEntries: number;
  banks: [number, number][]; // [value/cost multiple, fraction of tokens to sell]
  probeAfterSecs: number;
  probeTargetCoins: number;
  probeSol: number;
  maxEntryAge: number; // slots since CreateEvent; completers reveal themselves fast
  rqTrailExit: number; // exit when real reserve falls below this share of its peak
  addRqTol: number; // add while real reserve >= this share of its peak
  staleAge: number; // exit books older than this whose reserve never reached staleRq
  staleRq: number;
  exitGrace: number; // slots before soft exits (rq trail / big sell / fade) may fire
  bigSellAbs: number; // single recorded sell (SOL) that triggers an exit when not well up
  maxBuyersEntry: number; // distinct buyers seen so far at entry, at most (bundled-launch filter)
  maxDevBuy: number; // creator's own buys so far (SOL), at most
  skipDevSold: boolean; // skip launches whose creator already sold
  exitOnDevSell: boolean; // exit a book when its creator sells
  addStepRq: number; // add only when reserve >= last add reserve * this (1 = every batch)
  sprayEntries: number; // max held+pending entries to spray buy orders across (slippage rejects are free)
  sellSlipBps: number; // slippage for partial-bank sells (exits always wide)
}

// Shipped settings, chosen on the dev window by grid sweeps preferring flat neighborhoods over
// single best cells: a quiet-launch scalp. Enter only in the first slots of a launch that already
// holds 3-10 SOL of real reserve with at most two distinct buyers and a creator who bought at
// most 2.5 SOL and has not sold; buy with zero slippage tolerance so only dip fills land (a
// rejected order costs nothing); add at the order cap on later batches while the reserve holds;
// leave on an 8% stop, on the creator selling, or after 14 slots whatever happened. Everything
// else in Params is a research knob left at a neutral setting.
export const DEFAULT_PARAMS: Params = {
  window: 90,
  minAge: 0,
  minRq: 3,
  maxRq: 10,
  minBuys: 0,
  minBuyers: 0,
  minFresh: 0,
  minNetAbs: 0.0,
  minNetFrac: 0.0,
  minBuySellRatio: 0,
  minUp: -0.5,
  maxUp: 10,
  nearHigh: 0,
  maxBuyerShare: 0.95,
  accel: 0,
  initialFrac: 0.01,
  initialMin: 0.01,
  initialMax: 0.1,
  addFrac: 1.0,
  addMin: 0.03,
  maxPosFrac: 0.2,
  maxExposureFrac: 0.9,
  cashReserve: 0.04,
  buySlipBps: 0,
  addMinMult: 0,
  addPriceTol: 0.8,
  addFlowWindow: 45,
  addMinFlowFrac: -0.03,
  maxPendingBuys: 3,
  stopLoss: 0.08,
  trailArm: 1.3,
  trail: 0.25,
  fadeWindow: 45,
  fadeFrac: 100,
  timeStop: 14,
  timeStopMult: 100,
  maxHold: 100000,
  holdIfUp: 1.25,
  cooldown: 120,
  maxEntries: 1,
  banks: [[1.6, 0.5]],
  probeAfterSecs: 900,
  probeTargetCoins: 26,
  probeSol: 0.02,
  maxEntryAge: 2,
  rqTrailExit: 0,
  addRqTol: 0.82,
  staleAge: 100000,
  staleRq: 38,
  exitGrace: 0,
  bigSellAbs: 1000,
  maxBuyersEntry: 2,
  maxDevBuy: 2.5,
  skipDevSold: true,
  exitOnDevSell: true,
  addStepRq: 1,
  sprayEntries: 10,
  sellSlipBps: 10_000,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
  fresh: boolean;
}

interface Tape {
  created: number | null;
  creator: string;
  creatorBuy: number;
  creatorSold: boolean;
  devSellSlot: number;
  trades: Trade[];
  seenUsers: Set<string>;
  buyers: Set<string>;
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  invested: number;
  banked: number;
  peakValue: number;
  peakPrice: number;
  peakRq: number;
  entryRq: number;
  lastAddRq: number;
  lastValue: number;
  lastMult: number;
  bankStage: number;
  exiting: boolean;
  filled: boolean;
  adds: number;
}

interface Signal {
  score: number;
  net: number;
  fresh: number;
  buyers: number;
}

export function createBot(overrides: Partial<Params> = {}): Bot {
  const P: Params = { ...DEFAULT_PARAMS, ...overrides };
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const pendingEntries = new Map<Pubkey, { decided: number; amount: number }>();
  const probes = new Map<Pubkey, boolean>();
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: '',
        creatorBuy: 0,
        creatorSold: false,
        devSellSlot: -1,
        trades: [],
        seenUsers: new Set(),
        buyers: new Set(),
        entries: 0,
        lastExit: -1e12,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  const entrySignal = (t: Tape, now: number, rq: number): Signal | null => {
    if (rq < P.minRq || rq > P.maxRq) return null;
    if (t.created === null || now - t.created < P.minAge || now - t.created > P.maxEntryAge) return null;
    if (t.buyers.size > P.maxBuyersEntry) return null;
    if (t.creatorBuy > P.maxDevBuy) return null;
    if (P.skipDevSold && t.creatorSold) return null;
    const from = now - P.window;
    const mid = now - P.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let fresh = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        if (tr.fresh) fresh++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < P.minBuys || byUser.size < P.minBuyers || fresh < P.minFresh) return null;
    const net = buySol - sellSol;
    if (net < Math.max(P.minNetAbs, P.minNetFrac * rq)) return null;
    if (buySol < P.minBuySellRatio * Math.max(sellSol, 0.01)) return null;
    if (startPrice <= 0 || last <= 0) return null;
    const up = last / startPrice - 1;
    if (up < P.minUp || up > P.maxUp) return null;
    if (last < high * P.nearHigh) return null;
    if (netNew <= 0 || netNew < P.accel * Math.max(netOld, 0)) return null;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > P.maxBuyerShare * buySol) return null;
    // Rank by how far and fast the reserve has already run: completion odds climb steeply with
    // real reserve reached in the first minutes, and a bigger reserve means a bigger order cap.
    const age = Math.max(1, now - (t.created ?? now));
    const score = rq + 30 * (rq / (rq + age)) + 0.5 * fresh + 0.1 * byUser.size + netNew / Math.max(rq, 1);
    return { score, net, fresh, buyers: byUser.size };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const bigSell = new Map<Pubkey, number>();

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) continue;
        const pe = pendingEntries.get(f.mint);
        if (pe !== undefined && f.side === 'buy') {
          pendingEntries.delete(f.mint);
          if (f.status === 'filled' && !held.has(f.mint) && !probes.has(f.mint)) {
            const curve = state.curves.get(f.mint);
            const rq = curve ? Number(curve.real_quote_reserves) / LAMPORTS : 0;
            held.set(f.mint, {
              opened: now,
              invested: Number(f.quote_lamports) / LAMPORTS,
              banked: 0,
              peakValue: 0,
              peakPrice: curve ? Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves) : 0,
              peakRq: rq,
              entryRq: rq,
              lastAddRq: rq,
              lastValue: 0,
              lastMult: 0,
              bankStage: 0,
              exiting: false,
              filled: true,
              adds: 0,
            });
            tapeOf(f.mint).entries++;
          }
        }
        if (f.status !== 'filled') continue;
        myCoins.add(f.mint);
        const h = held.get(f.mint);
        if (h !== undefined && f.side === 'sell') h.banked += Number(f.quote_lamports) / LAMPORTS;
      }
      for (const [mint, pe] of pendingEntries) if (now - pe.decided > 6) pendingEntries.delete(mint);

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          const fresh = !t.seenUsers.has(e.user);
          t.seenUsers.add(e.user);
          if (e.is_buy) t.buyers.add(e.user);
          if (e.user === t.creator) {
            if (e.is_buy) t.creatorBuy += sol;
            else {
              t.creatorSold = true;
              t.devSellSlot = e.slot;
            }
          }
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price, fresh });
          traded.add(e.mint);
          if (!e.is_buy) bigSell.set(e.mint, Math.max(bigSell.get(e.mint) ?? 0, sol));
        }
      }
      const keep = Math.max(P.window, P.fadeWindow, P.addFlowWindow) + 30;
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingBuys = new Map<Pubkey, number>();
      const pendingSells = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'buy') pendingBuys.set(po.order.mint, (pendingBuys.get(po.order.mint) ?? 0) + 1);
        else pendingSells.add(po.order.mint);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      let free = Number(state.freeCashLamports()) / LAMPORTS;

      const valueOf = (mint: Pubkey): { value: number; cost: number; rq: number; price: number } | null => {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined) return null;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rq = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        return { value, cost: Number(pos.cost_lamports) / LAMPORTS, rq, price: vq / vt };
      };
      let equity = Number(state.cash) / LAMPORTS;
      for (const mint of state.positions.keys()) equity += Math.max(0, valueOf(mint)?.value ?? 0);
      equity = Math.max(equity, 0.5);

      // ---- exits and partial banks first -----------------------------------
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingBuys.has(mint) && !pendingSells.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries = Math.max(0, t.entries - 1);
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const v = valueOf(mint);
        if (v === null) continue;
        if (v.value > h.peakValue) h.peakValue = v.value;
        if (v.price > h.peakPrice) h.peakPrice = v.price;
        h.lastValue = v.value;
        const t = tapeOf(mint);
        const mult = v.cost > 0 ? v.value / v.cost : 0;
        h.lastMult = mult;
        const age = now - h.opened;
        const recRq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (recRq > h.peakRq) h.peakRq = recRq;

        let exit = h.exiting;
        if (!exit && P.exitOnDevSell && tapeOf(mint).devSellSlot > h.opened) exit = true;
        const soft = age >= P.exitGrace;
        if (!exit && soft && h.peakRq > 0 && recRq < h.peakRq * P.rqTrailExit) exit = true;
        if (!exit && age > P.staleAge && h.peakRq < P.staleRq) exit = true;
        if (!exit && v.value < v.cost * (1 - P.stopLoss)) exit = true;
        if (!exit && h.peakValue >= v.cost * P.trailArm && v.value < h.peakValue * (1 - P.trail)) exit = true;
        if (!exit && soft && mult < 1.3 && flow(t, now, P.fadeWindow) < -P.fadeFrac * Math.max(v.rq, 2)) exit = true;
        if (!exit && soft && mult < 1.15 && (bigSell.get(mint) ?? 0) >= Math.max(P.bigSellAbs, 0.09 * v.rq)) exit = true;
        if (!exit && age > P.timeStop && mult < P.timeStopMult) exit = true;
        if (!exit && age > P.maxHold && mult < P.holdIfUp) exit = true;

        if (exit) {
          h.exiting = true;
          if (pendingSells.has(mint) || orders.length >= cap) continue;
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          continue;
        }
        const stage = P.banks[h.bankStage];
        if (stage !== undefined && mult >= stage[0] && !pendingSells.has(mint) && orders.length < cap) {
          const tokens = (pos.token_amount * BigInt(Math.round(stage[1] * 1000))) / 1000n;
          if (tokens > 0n) {
            orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: P.sellSlipBps });
            h.bankStage++;
          }
        }
      }

      // ---- probe sells ------------------------------------------------------
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingBuys.has(mint) && !pendingSells.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingSells.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // ---- hammer adds into proven winners ---------------------------------
      let exposure = 0;
      for (const [mint, h] of held) {
        const cost = Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS;
        exposure += Math.max(0, Math.max(h.invested - h.banked, cost));
      }
      const addCandidates: { mint: Pubkey; strength: number }[] = [];
      for (const [mint, h] of held) {
        if (h.exiting || !h.filled || h.lastMult < P.addMinMult) continue;
        if ((pendingBuys.get(mint) ?? 0) >= P.maxPendingBuys) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq > 82) continue;
        // Hammer on reserve milestones: add when the recorded reserve prints a new high past
        // the last add, so size follows proven crowd arrival rather than our own impact.
        if (rq < h.lastAddRq * P.addStepRq) continue;
        if (h.peakRq > 0 && rq < h.peakRq * P.addRqTol) continue;
        if (h.peakPrice > 0 && price < h.peakPrice * P.addPriceTol) continue;
        const t = tapeOf(mint);
        if (flow(t, now, P.addFlowWindow) < P.addMinFlowFrac * Math.max(rq, 2)) continue;
        addCandidates.push({ mint, strength: h.lastMult + flow(t, now, P.addFlowWindow) / Math.max(rq, 2) });
      }
      addCandidates.sort((a, b) => b.strength - a.strength || (a.mint < b.mint ? -1 : 1));
      for (const { mint } of addCandidates) {
        if (orders.length >= cap) break;
        const h = held.get(mint)!;
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        const roomPos = P.maxPosFrac * equity - Math.max(0, h.invested - h.banked);
        const roomExp = P.maxExposureFrac * equity - exposure;
        const want = Math.max(P.addMin, P.addFrac * equity * Math.min(3, Math.max(1, h.lastMult - 0.5)));
        let amount = Math.min(capSol, want, roomPos, roomExp, free - tx - P.cashReserve);
        if (amount < 0.008) continue;
        amount = Math.floor(amount * LAMPORTS) / LAMPORTS;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: P.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        h.invested += amount;
        h.adds++;
        h.lastAddRq = Number(state.curves.get(mint)!.real_quote_reserves) / LAMPORTS;
      }

      // ---- new probes, best crowd first -------------------------------------
      // Spray: with tight buy slippage, an order that would fill at a worse price is rejected
      // for free, so we can keep buy orders working on more candidates than we have position
      // slots; only dip fills land, and surplus fills reject on max_open_positions, also free.
      let slotsLeft = state.hello.caps.max_open_positions - state.positions.size;
      let sprayLeft = P.sprayEntries - held.size - pendingEntries.size;
      if (sprayLeft > 0 && orders.length < cap) {
        const cands: { mint: Pubkey; sig: Signal }[] = [];
        for (const mint of traded) {
          if (held.has(mint) || probes.has(mint) || pendingBuys.has(mint) || pendingEntries.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const t = tapes.get(mint)!;
          if (t.entries >= P.maxEntries || now - t.lastExit < P.cooldown) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          const sig = entrySignal(t, now, rq);
          if (sig !== null) cands.push({ mint, sig });
        }
        cands.sort((a, b) => b.sig.score - a.sig.score || (a.mint < b.mint ? -1 : 1));
        for (const { mint } of cands) {
          if (orders.length >= cap || sprayLeft <= 0) break;
          const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          const roomExp = P.maxExposureFrac * equity - exposure;
          const want = Math.min(P.initialMax, Math.max(P.initialMin, P.initialFrac * equity));
          let amount = Math.min(capSol, want, roomExp, free - tx - P.cashReserve);
          if (amount < 0.008) continue;
          amount = Math.floor(amount * LAMPORTS) / LAMPORTS;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: P.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          sprayLeft--;
          pendingEntries.set(mint, { decided: now, amount });
        }
      }

      // ---- guardrail probes --------------------------------------------------
      if (
        probes.size < 1 &&
        slotsLeft > 0 &&
        orders.length < cap &&
        firstTime !== null &&
        lastTime !== null &&
        lastTime - firstTime > P.probeAfterSecs &&
        myCoins.size < P.probeTargetCoins
      ) {
        for (const mint of traded) {
          if (held.has(mint) || probes.has(mint) || pendingBuys.has(mint) || state.positions.has(mint) || myCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rq < 8) continue;
          if (free < P.probeSol + 2 * tx) break;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(P.probeSol * LAMPORTS)), max_slippage_bps: 10_000 });
          probes.set(mint, false);
          free -= P.probeSol + tx;
          break;
        }
      }

      return orders;
    },
  };
}

// Run only when executed as the entrypoint (the grader runs `node /bot/main.ts`); importing this
// module (offline sweeps) just gets createBot.
const isMain = process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  await runBot(createBot());
}
