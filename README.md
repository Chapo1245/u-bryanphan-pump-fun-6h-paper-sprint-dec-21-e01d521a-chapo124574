# Probe-and-Ladder — pump.fun paper bot for make.fun

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/Chapo1245/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a-chapo124574/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/Chapo1245/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a-chapo124574/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)

Entry for the make.fun bounty [Pump.fun 6H Paper Sprint (Dec 21)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a): 10 SOL of paper money, a live 6-hour pump.fun replay, ranked by net PnL.

## Strategy

Most launches die in their first minute, and the few that run run far. So the first tranche is a cheap **probe**: bought young, when a coin's real SOL reserve first crosses a few SOL with sellers absent and a creator who has not dumped. Size only ever grows into proven strength — ladder adds at +30% and +90% on blended cost, each inside the harness size cap. Losers are cut at -13% having only ever risked the probe; winners are allowed +120% with a wide trailing give-back, a maximum hold time, and a flow-death exit when sellers take over.

One round trip per coin, at most five coins at once. The probe bar relaxes if round trips fall behind the pace needed for the 20-coin guardrail. No clock, no randomness, no network: two runs produce byte-identical action logs.

`main.ts` is the entrypoint; `vendor/makefun-bot.ts` is the kit SDK shim it speaks the replay protocol through.

Ref: wtacm6ft
