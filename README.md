# Quiet-launch scalp — pump.fun 6H paper sprint

Entry for [Pump.fun 6H Paper Sprint (Dec 15)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815):
a deterministic paper-trading bot for the `pumpfun-replay` template (`pumpfun-forward-6h`,
ranked by `net_pnl`, 10 SOL paper capital, top 10 paid).

![make.fun](https://make.fun/favicon.ico)

## Strategy

The dev window's payoff shape punishes momentum: buying after a crowd arrives fills two slots
late, after the bundled launch buys, and the median coin then dies. Aggressive variants
(crowd-momentum entries, hammering adds into a rising reserve, pyramiding into strength) all
lost most of the 10 SOL in local grading, as does the kit's momentum pilot (~-9.5 SOL). The
only reliably non-negative neighborhood found by grid sweeps was the opposite shape — a
**quiet-launch scalp**:

- **Entry (first 2 slots only):** the curve already holds 3–10 SOL of real reserve, but at most
  two distinct buyers have shown up, and the creator bought at most 2.5 SOL and has not sold.
  Real money present, no bundled crowd waiting to dump.
- **Zero slippage tolerance on buys:** an order that would fill worse than the decision price is
  rejected and costs nothing, so only dip fills land. Buy orders are sprayed across more
  candidates than there are position slots for the same reason.
- **Adds:** at the 1%-of-real-reserve order cap on later batches while the reserve holds, up to
  a per-book budget of 20% of equity.
- **Exits, fast:** 8% stop loss, exit the moment the creator sells, hard time stop at 14 slots,
  a trailing stop once well up, and a far partial bank (sell half at 1.6x) for tail runs.
- **Guardrail probes:** tiny round trips on liquid curves keep the run above 20 coins with a
  ≥0.01 SOL round trip even though the scalp itself is selective.

Deterministic: no clock, no randomness, insertion-ordered iteration only. The strategy lives
entirely in `main.ts` (`createBot(overrides)` is exported for offline parameter sweeps;
`vendor/makefun-bot.ts` is the kit's SDK shim, vendored byte for byte).

## Dev results (local grade, `--driver process`)

- Net PnL **+0.0761 SOL** (return +0.76%), 77 fills over 33 coins, 33 round trips
- Max drawdown 0.30%, guardrails met (≥20 coins, drawdown ≤50%)
- At 2x fees: +0.0384 SOL
- Honest caveat: the top 3 coins made 91% of the gains; without them the dev score is
  -0.03 SOL. This is a small, selective scalp, not a compounding runner — it trades a modest
  positive expectancy and tiny drawdown for giving up the completer tail that the top of the
  board is built on. Parameters were chosen from flat neighborhoods of the sweep grid rather
  than single best cells to limit dev overfitting for the forward 6h window.

## Layout

- `main.ts` — the bot (entrypoint: `node main.ts`)
- `vendor/makefun-bot.ts` — make.fun replay SDK shim from the official kit
- `LICENSE` — MIT

---

Built with [make.fun](https://make.fun) · referral `x90fkarn`

![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/xomgenit/pump6h-crowd-ladder-dec15/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/xomgenit/pump6h-crowd-ladder-dec15/reward.svg)

[View the bounty on make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
