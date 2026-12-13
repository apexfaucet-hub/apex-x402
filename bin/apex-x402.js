#!/usr/bin/env node
import fs from 'node:fs';
import { ApexX402 } from '../src/client.js';
import { startOpenAIProxy } from '../src/proxy.js';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq !== -1) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(tok);
    }
  }
  return { cmd: positional[0] || 'help', args: positional.slice(1), flags };
}

function printHelp() {
  console.log(`apex-x402 — Open-source x402 CLI, SDK & $0.001 OpenAI Drop-In Proxy
Play & build live: https://apexfaucet.xyz/arcade/

AUTH (pick one):
  APEX_API_KEY=apx_...           Prepaid Pass (free trial, $1 card pass, or $0.10 x402 pass)
  APEX_EVM_PRIVATE_KEY=0x...     Auto-signs gasless Base USDC EIP-3009 x402 per call

COMMANDS:
  apex-x402 trial                       Claim instant $0.05 (50-call) free trial API key
  apex-x402 proxy [--port 4020]         Start local OpenAI-compatible proxy at http://127.0.0.1:4020/v1
  apex-x402 chat "<prompt>"             Call 120B LLM ($0.001) [--model gpt-oss-120b]
  apex-x402 search "<query>"            Live web search ($0.001) [--limit 8]
  apex-x402 image "<prompt>"            FLUX image gen ($0.005) [--style cyberpunk] [--out img.jpg]
  apex-x402 rug <tokenAddress>          Pre-trade GO/WARN/BLOCK rug gate ($0.01) [--chain base|solana]
  apex-x402 tape [--chain all]          Hot momentum & dip tape ($0.003)
  apex-x402 radar                       Solana DEX arb radar ($0.003)
  apex-x402 price [BTC,ETH,SOL]         On-chain Chainlink prices ($0.001)
  apex-x402 news [BTC]                  Live crypto news ($0.001)
  apex-x402 odds [query]                Prediction market odds ($0.003)
  apex-x402 weather "<city>"            Live weather ($0.001)
  apex-x402 omega <url> [--quote]       Quote free or clear any external x402 API via Omega Gateway
  apex-x402 pass [--buy-starter]        Check pass balance or buy $0.10 -> $0.12 x402 starter pass
  apex-x402 mcp-config                  Print ready-to-paste Claude Desktop / Cursor MCP JSON
`);
}

async function main() {
  const { cmd, args, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
    printHelp();
    return;
  }

  if (cmd === 'mcp-config') {
    const cfg = {
      mcpServers: {
        'apex-x402': {
          url: 'https://apexfaucet.xyz/api/mcp',
          headers: process.env.APEX_API_KEY ? { 'X-APEX-PASS': process.env.APEX_API_KEY } : { 'X-APEX-PASS': 'YOUR_APX_KEY_OPTIONAL' },
        },
      },
    };
    console.log(JSON.stringify(cfg, null, 2));
    return;
  }

  const client = new ApexX402({
    baseUrl: flags['base-url'] || process.env.APEX_BASE_URL,
    apiKey: flags.key || process.env.APEX_API_KEY || process.env.APEX_PASS,
    privateKey: process.env.APEX_EVM_PRIVATE_KEY,
    maxSpendUsd: flags['max-spend'] ? Number(flags['max-spend']) : undefined,
    dryRun: Boolean(flags['dry-run']),
  });

  if (cmd === 'proxy') {
    const port = Number(flags.port || process.env.PORT || 4020);
    const host = flags.host || '127.0.0.1';
    const info = await startOpenAIProxy({
      port,
      host,
      client,
      log: (line) => console.error(line),
    });
    console.log(`APEX x402 OpenAI Proxy listening at ${info.url}`);
    console.log(`Auth mode: ${client.apiKey ? 'X-APEX-PASS' : client.privateKey ? `Base EIP-3009 (${client.walletAddress})` : 'Pass via Authorization: Bearer apx_...'}`);
    console.log(`Example:\n  export OPENAI_BASE_URL=${info.url}\n  export OPENAI_API_KEY=${client.apiKey ? 'apex-pass-loaded' : 'apx_your_key'}`);
    return;
  }

  let out;
  if (cmd === 'trial') {
    out = await client.startTrial(flags.label || 'apex-x402-cli');
    if (out.ok && out.data?.key) {
      console.log(`Trial key issued ($${out.data.balanceUsd ?? 0.05} credit = ~50 calls):`);
      console.log(`export APEX_API_KEY=${out.data.key}`);
      return;
    }
  } else if (cmd === 'pass') {
    out = flags['buy-starter'] ? await client.buyStarterPass() : await client.passBalance();
  } else if (cmd === 'chat') {
    const prompt = args.join(' ').trim();
    if (!prompt) throw new Error('Usage: apex-x402 chat "<prompt>" [--model gpt-oss-120b]');
    out = await client.chat(prompt, { model: flags.model || 'gpt-oss-120b', max_tokens: flags['max-tokens'] || 512 });
    if (out.ok && !flags.json) {
      const content = out.data?.choices?.[0]?.message?.content;
      if (content) {
        console.log(content);
        if (out.costUsd || out.txHash) {
          console.error(`\n[apex-x402] cost=$${out.costUsd ?? 0.001} mode=${out.paymentMode}${out.txHash ? ` tx=${out.txHash}` : ''}${out.balanceUsd != null ? ` balance=$${out.balanceUsd}` : ''}`);
        }
        return;
      }
    }
  } else if (cmd === 'search') {
    const q = args.join(' ').trim();
    if (!q) throw new Error('Usage: apex-x402 search "<query>"');
    out = await client.search(q, { limit: Number(flags.limit || 8), source: flags.source });
  } else if (cmd === 'image') {
    const prompt = args.join(' ').trim();
    if (!prompt) throw new Error('Usage: apex-x402 image "<prompt>" [--style cyberpunk] [--out img.jpg]');
    out = await client.image(prompt, { style: flags.style || 'cyberpunk', size: flags.size || 'square' });
    const b64 = out.data?.image_base64 || out.data?.data?.image_base64;
    if (out.ok && b64 && flags.out) {
      fs.writeFileSync(flags.out, Buffer.from(b64, 'base64'));
      console.log(`Saved ${flags.out} (${out.data?.width || '?'}x${out.data?.height || '?'}, cost=$${out.costUsd ?? 0.005})`);
      return;
    }
  } else if (cmd === 'rug') {
    const token = args[0];
    if (!token) throw new Error('Usage: apex-x402 rug <tokenAddress> [--chain base|solana]');
    out = await client.rugGate(token, flags.chain);
  } else if (cmd === 'tape') {
    out = await client.momentumTape({ chain: flags.chain || 'all', minLiqUsd: flags['min-liq'] });
  } else if (cmd === 'radar') {
    out = await client.solArbRadar();
  } else if (cmd === 'price') {
    out = await client.cryptoPrice(args[0] || 'BTC,ETH,SOL');
  } else if (cmd === 'news') {
    out = await client.cryptoNews({ coin: args[0], q: flags.q, limit: Number(flags.limit || 8) });
  } else if (cmd === 'odds') {
    out = await client.predictionOdds({ q: args.join(' ') || undefined, limit: Number(flags.limit || 8) });
  } else if (cmd === 'weather') {
    const city = args.join(' ').trim() || 'Lisbon';
    out = await client.weather(city);
  } else if (cmd === 'omega') {
    const targetUrl = args[0];
    if (!targetUrl) throw new Error('Usage: apex-x402 omega <https://external-x402-url> [--quote] [--method POST] [--body \'{"k":"v"}\']');
    const body = flags.body ? JSON.parse(flags.body) : undefined;
    out = flags.quote
      ? await client.omegaQuote(targetUrl, { method: flags.method || 'GET', body })
      : await client.omegaPay(targetUrl, { method: flags.method || 'GET', body });
  } else {
    throw new Error(`Unknown command: ${cmd}. Run 'apex-x402 --help'.`);
  }

  console.log(JSON.stringify(out.ok ? out.data : { ok: false, status: out.status, error: out.data }, null, 2));
  if (!out.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`[apex-x402] ${e?.message || e}`);
  process.exit(1);
});
