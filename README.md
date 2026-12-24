# Clean Pump 6H — Paced Confirmed-Flow Scalp

[![make.fun](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
[![rank](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/hioraeriska/cleanpump0221-v2/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
[![reward](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/hioraeriska/cleanpump0221-v2/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)

Deterministic pump.fun replay bot. No birth probes and no pyramiding:
it enters once per coin only after demand is confirmed (real SOL reserve
built, price a multiple of creation, broad unique-buyer flow, no dominant
seller), with a tight buy-slippage cap so a price that ran away during
the order latency rejects instead of chasing. Exits are fast: modest
take-profit, hard stop, trailing stop, time stop, flow-death stop.
Selectivity is paced against the 20-distinct-mint round-trip guardrail:
strict tier while ahead of pace, wider tiers at smaller size when behind.
No live bot: the grader replays frozen chain data.
