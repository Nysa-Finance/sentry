# Sentry

Sentry is a lean, autonomous risk monitor for a **Kamino** lending **vault** on **Solana**. You
give it **one vault address**; it derives the whole monitorable universe on-chain (the reserves
the vault is allocated to, their markets, and the collateral tokens with real exposure) and runs
three independent tracking loops that each read only the data they need and raise a single
**Exit** signal when a threat appears. All prices come from **Kamino Scope** (no external APIs).

## The three categories
1. **Market updates** (4s) — per market, watch every reserve: reserve paused, reserve obsolete,
   borrow paused, liquidations disabled, withdrawal cap tightening. Any of these → exit our USDC
   from that market (while withdrawals are still open). Full market emergency = exit-impossible alert.
2. **Oracle / pricing** (8s) — Scope only. Kamino circuit breaker tripped (Scope price = 0), and
   real RR vs an APY-projected expected RR (exit on a ≥3% shortfall).
3. **Counterparty risks** (5s) — collateral-token freeze/lock state (vault frozen, Token-2022
   pausable), and suspected minting (supply +20% vs a 6h average).

Plus a **Squads pending-transaction scanner** that catches a hostile governance tx on a monitored
market *before* it executes.

## Modes & safety
- `observe` (default) → log only · `dry-run` → log intent + feasibility · `live` → real exit
  (requires a signer at `SENTRY_SIGNER_PATH`; never in the repo). A kill-switch file halts all
  executions.
- No Warn tier (Exit or nothing). Price/supply events need 2 consecutive readings; **every Exit is
  confirmed by an independent 2nd RPC**. A failing source never exits — it logs DEGRADED.

## Configure
`.env` (root input + ops):
```
SENTRY_VAULT=2Qxsj1hi95avkp7sANDmbVT5TwqRPGsutuvJasJK9xL7
ALCHEMY_RPC_URL=...            # primary RPC
SENTRY_RPC_URL_2=...           # independent 2nd RPC (confirm + failover)
SENTRY_MODE=observe            # observe | dry-run | live
# SENTRY_SIGNER_PATH=...       # live only
# SENTRY_STATUS_FILE=...       # default ./data/status.json
# TELEGRAM_BOT_TOKEN= / TELEGRAM_CHAT_ID=   # optional alerts
```
`config/sentry.yaml` — frequencies, thresholds, per-token `apy_ref`. `config/squads.yaml` — the
governing multisig(s) to scan.

## Telegram alerts
1. Create a bot with @BotFather and put its token in `.env` as `TELEGRAM_BOT_TOKEN` (never in the repo).
2. Add the bot to the group and send `/start@<bot name>` there.
3. Get the group's id (a negative number) and put it in `.env` as `TELEGRAM_CHAT_ID`:
```bash
node --env-file=.env -e 'fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getUpdates`).then(r=>r.json()).then(r=>console.log(r.result.map(u=>(u.message??u.my_chat_member)?.chat)))'
```
The bot only writes: it doesn't need to be an admin. If the group later becomes a supergroup its id
changes, and the log says `Telegram refused the message`.

## Status file
After every cycle Sentry writes the last reading of each check to `SENTRY_STATUS_FILE` (default
`./data/status.json`, format in `docs/EVENTS.md`). The public Sentry page reads it; nothing else in
Sentry depends on it.

## Run
```bash
npm install
npm start            # derive universe + run the loops
npm start -- --once  # one pass of each category, then exit
npm test             # unit tests
```
With Docker (observe mode needs no key; history and status live in the two volumes):
```bash
docker build -t sentry .
docker run -d --env-file .env -v sentry-data:/app/data -v sentry-status:/sentry sentry
```

See `docs/EVENTS.md` (source of truth), `docs/tokens/<token>.md` (per-token capability maps),
and `CLAUDE.md` for full project context.
