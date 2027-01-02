# Sentry

Sentry is a lean, autonomous risk monitor for a **Kamino** lending **vault** on **Solana**. You
give it **one vault address**; it derives the whole monitorable universe on-chain (the reserves
the vault is allocated to, their markets, and the collateral tokens with real exposure). Every 6
seconds it reads everything in one RPC call, runs three categories of checks and raises a single
**Exit** signal when a threat appears. All prices come from **Kamino Scope** (no external APIs).

## The three categories
1. **Market updates** — per market, watch every reserve: reserve paused, reserve obsolete,
   borrow paused, liquidations disabled, withdrawal cap tightening. Any of these → exit our USDC
   from that market (while withdrawals are still open). Full market emergency = exit-impossible alert.
2. **Oracle / pricing** — Scope only. Kamino circuit breaker tripped (Scope price = 0), and
   real RR vs an APY-projected expected RR (exit on a ≥3% shortfall).
3. **Counterparty risks** — collateral-token freeze/lock state (vault frozen, Token-2022
   pausable), and suspected minting (supply +20% vs a 6h average).

**Limits set to 0** (deposits or borrowing closed by the curator) are announced on Telegram, also for the
loop markets the vault isn't in (`loop_markets` in `config/sentry.yaml`), and never exit.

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
The bot doesn't need to be an admin. If the group later becomes a supergroup its id changes, and the
log says `Telegram refused the message`.

`/checks` in the group lists what Sentry is watching at that moment. It is the only command, it
changes nothing, and it is ignored in any other chat.

In a group with **topics**, set `TELEGRAM_TOPIC_ID` too: Sentry then writes and answers only in that
topic, so several bots can share the group. If the topic is deleted or closed, alerts go to the General topic.

To move to another group or topic, add the bot there, send `/checks` in it, and read both ids in the log
(`docker compose logs sentry`). Put them in `.env` and run `docker compose up -d`, which restarts both
services with the new settings. Turning topics on changes the id of a small group, so do that first. The
command in step 3 doesn't work while Sentry runs, since Sentry reads those messages first.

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
On the server, with Docker (observe mode needs no key; history and status live in two volumes):
```bash
docker compose up -d --build
```
It starts Sentry and a **watchdog**, which writes to Telegram when Sentry stops checking for 5 minutes
(crashed, stuck, or no RPC answers). It can't tell when the whole server is down. The RPC key should
be Sentry's own: sharing it takes capacity from whatever else uses it.

See `docs/EVENTS.md` (source of truth), `docs/tokens/<token>.md` (per-token capability maps),
and `CLAUDE.md` for full project context.
