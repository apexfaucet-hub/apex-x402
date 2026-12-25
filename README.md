# apex-x402

**Official site:** [APEX Faucet](https://apexfaucet.xyz/) — free APEX and USDC every 8 hours on X1, Arc and Solana (no signup), plus sub-cent x402 APIs for AI agents.

[![Listed on PayAPI Market](https://payapi.market/badge/omega-universal-cross-chain-card-to-x402-gateway.svg)](https://payapi.market/api/omega-universal-cross-chain-card-to-x402-gateway)
[![APEX on x402-list](https://x402-list.com/badge/apex-on-x1.svg)](https://x402-list.com/services/apex-on-x1?utm_source=badge&utm_medium=readme)

**Open-source x402 SDK, Browser EIP-3009 Wallet Engine, CLI & `$0.001` OpenAI-Compatible Drop-In Proxy.**

Use 495+ sub-cent APEX APIs (`gpt-oss-120b` LLM chat at `$0.001`, live web search at `$0.001`, FLUX images at `$0.005`, pre-trade token rug gates, Solana arb radar, Polymarket odds) **and 50,707 external Coinbase Bazaar x402 APIs via APEX Omega Gateway** — paid either gaslessly with Base USDC (`EIP-3009` `PAYMENT-SIGNATURE`) or with a prepaid `apx_...` API Pass (from `$0.10` USDC or `$1` Card Pass).

- **Live Owned App & Game built with this SDK:** [https://apexfaucet.xyz/arcade/](https://apexfaucet.xyz/arcade/)
- **Open-Source Frontend App Template:** [apexfaucet-hub/apex-arcade-x402](https://github.com/apexfaucet-hub/apex-arcade-x402)
- **Hosted MCP Server (484 tools):** `https://apexfaucet.xyz/api/mcp`

---


> **New:** Zero-dependency stranded-wallet CLI & Agent Skill — **[apex-gas-rescue](https://github.com/apexfaucet-hub/apex-gas-rescue)** (`curl -sO https://apexfaucet.xyz/x402-kits/gas-rescue.mjs && node gas-rescue.mjs 0xYOUR_WALLET`) · 54+-chain Teleport **`2.5% + $0.02`** (`1.5% + $0.012` w/ rebate or credit!) · `$0.15` 8-chain Gas Drop · `$0.05` `send-gas` · **`$0.25` APEX Burn-Pass (-20%)** at [apexfaucet.xyz/pass/#apexBox](https://apexfaucet.xyz/pass/#apexBox).

> **2026-12-25 Upgrade — 9-Rail Universal Settlement & Live Bazaar Leaderboard:**
> - **Polygon (`eip155:137`) & Arbitrum One (`eip155:42161`) USDC** now settle natively at 0% fee via PayAI alongside Base, Solana, Arc, BNB (`USD1`/`U`), Robinhood (`USDG`), X1 (`XNT`), and zero-crypto **Stripe Card API Passes** ([apexfaucet.xyz/pass/](https://apexfaucet.xyz/pass/)).
> - **Market-Leader Pricing:** `/api/x402/token-verdict`, `/api/x402/base-token-verdict`, `/api/x402/base-verdict`, and `/api/x402/token-rug-gate` are now **`$0.005`** (failed calls never charged).
> - **67/67 MCP Flagships + EU Compliance MCP:** Connect to `https://apexfaucet.xyz/api/mcp/compliance` (`xyz.apexfaucet/compliance`) for DSGVO Abmahnung-Shield (`$0.05`), GDPR Cookie Witness (`$0.12`), § 11 PAngV 30-Day Price Witness (`$0.15`), and Inbox Deliverability X-Ray (`$0.15`).
> - **Live 25-Category x402 Ecosystem Leaderboard:** [apexfaucet.xyz/x402-leaderboard/](https://apexfaucet.xyz/x402-leaderboard/) (`/api/x402/leaderboard`).

## 30-Second Quickstart

### 1. Start the `$0.001` OpenAI-Compatible Drop-In Proxy
Works with **Cursor, Cline, Aider, LangChain, OpenClaw, Python `openai`, Node `openai`**, and streaming (`stream: true`) clients — **50% cheaper than BlockRun, zero OpenAI subscription**:

```bash
# Option A: Grab an instant $0.05 (50-call) free trial key (no wallet/card needed)
npx apex-x402 trial
export APEX_API_KEY=apx_...

# Option B: Or auto-pay gaslessly per call with Base USDC (EIP-3009)
# export APEX_EVM_PRIVATE_KEY=0x...

# Launch local OpenAI-compatible proxy on http://127.0.0.1:4020/v1
npx apex-x402 proxy --port 4020
```

Now point any OpenAI SDK or IDE at `http://127.0.0.1:4020/v1`:

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:4020/v1", api_key="apex")
resp = client.chat.completions.create(
    model="gpt-oss-120b",
    messages=[{"role": "user", "content": "Explain HTTP 402 micropayments in one sentence."}],
)
print(resp.choices[0].message.content)
```

### 2. Node.js / Agent SDK

```bash
npm install apex-x402
```

```js
import { ApexX402 } from 'apex-x402';

const apex = new ApexX402({
  apiKey: process.env.APEX_API_KEY,          // Prepaid pass (apx_...)
  privateKey: process.env.APEX_EVM_PRIVATE_KEY, // Optional gasless Base USDC fallback
  maxSpendUsd: 0.10,                         // Hard per-call safety cap
});

// $0.001 LLM chat
const reply = await apex.chat('Give me 3 alpha catalysts for Base DeFi today.');
console.log(reply.data.choices[0].message.content);

// $0.001 live web search
const search = await apex.search('x402 protocol base usdc');

// $0.01 pre-trade honeypot & rug gate (Base or Solana)
const rug = await apex.rugGate('0x940181a94A35A4569E4529A3CDfB74e38FD98631', 'base');

// Clear ANY of 50,707 external Bazaar x402 APIs via APEX Omega Gateway
const quote = await apex.omegaQuote('https://x402.ottoai.services/crypto-news');
```

### 3. Zero-Dependency Browser SDK (For Games & Consumer Web Apps)

Drop `apex-x402/browser` into any React, Next.js, Vite, or plain HTML app so your end-users trigger real x402 payments directly from **MetaMask / Coinbase Wallet / Rabby** (zero-gas Base EIP-3009), a **1-signature `$0.10` Arcade Pass (120 popup-free calls)**, a **`$0.05` free trial**, or a **`$1` Stripe Card Pass**:

```js
import { ApexBrowserX402 } from 'apex-x402/browser';

const apex = new ApexBrowserX402({
  onPayment: (ev) => console.log('Paid x402 call:', ev.path, ev.costUsd, ev.txHash),
});

await apex.connectWallet();             // Switches to Base & checks USDC balance
await apex.buyArcadePassWithWallet();   // 1 gasless $0.10 signature -> 120 instant turns!
const res = await apex.chat([{ role: 'user', content: 'Roll a cyberpunk boss encounter!' }]);
```

### 4. Launch an Open-Source Telegram x402 Bot

Run your own Telegram AI + Rug Check + Arcade Mini App bot powered by `apex-x402`:

```bash
TELEGRAM_BOT_TOKEN=your_bot_token \
APEX_API_KEY=apx_your_key \
node node_modules/apex-x402/examples/telegram-bot.js
```

Supports `/ai`, `/img`, `/search`, `/rug`, `/tape`, `/radar`, and `/arcade` (Telegram Mini App launcher). Or message our hosted live bot anytime: **[t.me/ArcTrapBot](https://t.me/ArcTrapBot)**.

### 5. CLI Cheat Sheet

```bash
npx apex-x402 chat "Summarize Base L2 fees in 2 bullets"
npx apex-x402 search "solana mev arbitrage"
npx apex-x402 image "neon samurai trading desk" --style cyberpunk --out art.jpg
npx apex-x402 rug 0x940181a94A35A4569E4529A3CDfB74e38FD98631 --chain base
npx apex-x402 tape --chain solana
npx apex-x402 radar
npx apex-x402 price BTC,ETH,SOL
npx apex-x402 omega https://x402.ottoai.services/crypto-news --quote
npx apex-x402 mcp-config
```

---

## Security & Safety
- Private keys **never** leave your machine; EIP-3009 authorizations are signed locally and only transfer the exact per-call amount to the verified payee.
- Hard `maxSpendUsd` client cap (default `$0.15`) refuses any unexpected high-priced endpoint before signing.
- MIT Licensed — audit, fork, and ship freely.
