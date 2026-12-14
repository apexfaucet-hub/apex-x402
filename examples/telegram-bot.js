#!/usr/bin/env node
/**
 * Open-Source Telegram x402 Bot Starter (MIT)
 *
 * Zero extra dependencies beyond apex-x402 (uses native Node >= 18 fetch, FormData, Blob).
 *
 * Usage:
 *   export TELEGRAM_BOT_TOKEN=123456:ABC...
 *   export APEX_API_KEY=apx_...             # From `npx apex-x402 trial` or https://apexfaucet.xyz/pass/
 *   # OR export APEX_EVM_PRIVATE_KEY=0x...  # Auto-pay gaslessly per call in Base USDC (EIP-3009)
 *   node examples/telegram-bot.js
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApexX402 } from '../src/index.js';

const DEFAULT_ARCADE_URL = 'https://apexfaucet.xyz/arcade/';

function escHtml(s) {
  return String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

export function createTelegramTransport(token) {
  const base = `https://api.telegram.org/bot${token}`;

  async function tg(method, body = {}) {
    const res = await fetch(`${base}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(65_000),
    });
    return res.json();
  }

  async function sendPhoto(chatId, buffer, caption, replyToMessageId) {
    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('photo', new Blob([buffer], { type: 'image/jpeg' }), 'apex-x402.jpg');
    if (caption) form.set('caption', String(caption).slice(0, 1024));
    form.set('parse_mode', 'HTML');
    if (replyToMessageId) form.set('reply_to_message_id', String(replyToMessageId));
    const res = await fetch(`${base}/sendPhoto`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(45_000),
    });
    return res.json();
  }

  return { tg, sendPhoto };
}

export function createTelegramBotHandler(client, opts = {}) {
  const arcadeUrl = opts.arcadeUrl || DEFAULT_ARCADE_URL;
  const tg = opts.tg || (async () => ({ ok: true }));
  const sendPhoto = opts.sendPhoto || null;

  const HELP_TEXT = [
    '<b>APEX x402 Telegram Bot</b>',
    '',
    '• <code>/ai &lt;prompt&gt;</code> — 120B LLM answer ($0.001)',
    '• <code>/img &lt;prompt&gt;</code> — FLUX.2 image generation ($0.005)',
    '• <code>/search &lt;query&gt;</code> — Live web search ($0.001)',
    '• <code>/rug &lt;token&gt; [base|solana]</code> — Pre-trade GO/WARN/BLOCK gate ($0.01)',
    '• <code>/tape [all|solana|base]</code> — Liquid momentum &amp; dip tape ($0.003)',
    '• <code>/radar</code> — Solana cross-DEX arb spreads ($0.003)',
    '• <code>/arcade</code> — Launch APEX Arcade (Boss Duel, Rug Sniper &amp; AI Studio)',
  ].join('\n');

  async function reply(chatId, replyTo, text, extra = {}) {
    await tg('sendMessage', {
      chat_id: chatId,
      reply_to_message_id: replyTo,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    });
    return text;
  }

  function formatErr(out) {
    const msg = out?.data?.error || out?.data?.errorMessage || out?.data?.message || `HTTP ${out?.status || 500}`;
    return `❌ Request failed: ${escHtml(String(msg).slice(0, 240))}`;
  }

  async function handleUpdate(update) {
    const msg = update?.message;
    if (!msg || typeof msg.text !== 'string') return { ok: false, ignored: true };

    const chatId = msg.chat.id;
    const replyTo = msg.message_id;
    const isPrivate = msg.chat.type === 'private';
    const match = msg.text.trim().match(/^\/(start|help|ai|img|search|rug|tape|radar|arcade)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
    if (!match) return { ok: false, ignored: true };

    const cmd = match[1].toLowerCase();
    const arg = (match[2] || '').trim();

    if (cmd === 'start' || cmd === 'help') {
      const text = await reply(chatId, replyTo, HELP_TEXT);
      return { ok: true, cmd, text };
    }

    if (cmd === 'arcade') {
      const btn = isPrivate
        ? { text: '🕹️ Launch APEX Arcade (Mini App)', web_app: { url: arcadeUrl } }
        : { text: '🕹️ Open APEX Arcade', url: arcadeUrl };
      const text = await reply(chatId, replyTo, '🕹️ <b>APEX Arcade</b> — AI Boss Duel ($0.001), Rug Sniper &amp; FLUX Studio:', {
        reply_markup: { inline_keyboard: [[btn]] },
      });
      return { ok: true, cmd, text };
    }

    if (cmd === 'ai') {
      if (!arg) {
        const text = await reply(chatId, replyTo, 'Usage: <code>/ai Explain x402 micropayments in one sentence</code>');
        return { ok: true, cmd, text };
      }
      const out = await client.chat(arg.slice(0, 1500), { max_tokens: 450 });
      if (!out.ok) return { ok: false, cmd, text: await reply(chatId, replyTo, formatErr(out)) };
      const answer = out.data?.choices?.[0]?.message?.content || '(empty reply)';
      const text = await reply(chatId, replyTo, `${escHtml(answer.slice(0, 3600))}\n\n<i>Cost: $${(out.costUsd ?? 0.001).toFixed(4)}</i>`);
      return { ok: true, cmd, text };
    }

    if (cmd === 'search') {
      if (arg.length < 2) {
        const text = await reply(chatId, replyTo, 'Usage: <code>/search x402 base usdc</code>');
        return { ok: true, cmd, text };
      }
      const out = await client.search(arg.slice(0, 200), { limit: 5 });
      if (!out.ok) return { ok: false, cmd, text: await reply(chatId, replyTo, formatErr(out)) };
      const rows = out.data?.results || out.data?.data?.results || [];
      const lines = rows.length
        ? rows.slice(0, 5).map((r, i) => `${i + 1}. <b>${escHtml(r.title)}</b>\n${escHtml(r.url || '')}`)
        : ['No results found.'];
      const text = await reply(chatId, replyTo, `🔍 <b>Results for "${escHtml(arg)}"</b>\n\n${lines.join('\n\n')}`);
      return { ok: true, cmd, text };
    }

    if (cmd === 'img') {
      if (arg.length < 3) {
        const text = await reply(chatId, replyTo, 'Usage: <code>/img cyberpunk samurai trading desk</code>');
        return { ok: true, cmd, text };
      }
      const out = await client.image(arg.slice(0, 500), { style: 'cyberpunk', size: 'square' });
      if (!out.ok) return { ok: false, cmd, text: await reply(chatId, replyTo, formatErr(out)) };
      const b64 = out.data?.image_base64 || out.data?.data?.image_base64;
      if (b64 && sendPhoto) {
        await sendPhoto(chatId, Buffer.from(b64, 'base64'), `🎨 ${escHtml(arg.slice(0, 120))} ($0.005)`, replyTo);
        return { ok: true, cmd, photo: true };
      }
      const text = await reply(chatId, replyTo, '🎨 Image rendered (no photo transport configured).');
      return { ok: true, cmd, text };
    }

    if (cmd === 'rug') {
      const parts = arg.split(/\s+/).filter(Boolean);
      const token = parts[0];
      const chain = parts[1];
      if (!token) {
        const text = await reply(chatId, replyTo, 'Usage: <code>/rug 0x940181a94A35A4569E4529A3CDfB74e38FD98631 base</code>');
        return { ok: true, cmd, text };
      }
      const out = await client.rugGate(token, chain);
      if (!out.ok) return { ok: false, cmd, text: await reply(chatId, replyTo, formatErr(out)) };
      const r = out.data?.result || out.data?.data?.result || out.data || {};
      const verdict = String(r.verdict || r.action || 'WARN').toUpperCase();
      const score = r.riskScore ?? r.score ?? '?';
      const liq = r.liquidityUsd ?? r.metrics?.liquidityUsd;
      const text = await reply(
        chatId,
        replyTo,
        `🛡️ <b>Rug Gate: ${escHtml(verdict)}</b>\nToken: <code>${escHtml(token)}</code> (${escHtml(r.chain || chain || 'auto')})\nRisk score: <b>${escHtml(score)}</b>${liq != null ? ` · Liq: <b>$${Math.round(Number(liq)).toLocaleString()}</b>` : ''}`
      );
      return { ok: true, cmd, text };
    }

    if (cmd === 'tape') {
      const chain = ['all', 'solana', 'base'].includes(arg.toLowerCase()) ? arg.toLowerCase() : 'all';
      const out = await client.momentumTape({ chain });
      if (!out.ok) return { ok: false, cmd, text: await reply(chatId, replyTo, formatErr(out)) };
      const rows = (out.data?.tokens || out.data?.signals || out.data?.items || out.data?.data?.tokens || []).slice(0, 6);
      const lines = rows.length
        ? rows.map((r) => `• <b>${escHtml(r.symbol || '?')}</b> (${escHtml(r.chain)}) 5m ${Number(r.change5m || 0).toFixed(2)}% · Liq $${Math.round(Number(r.liqUsd || 0)).toLocaleString()} · Score ${escHtml(r.score ?? 0)}`)
        : ['No active signals right now.'];
      const text = await reply(chatId, replyTo, `🔥 <b>Momentum Tape (${escHtml(chain)})</b>\n\n${lines.join('\n')}`);
      return { ok: true, cmd, text };
    }

    if (cmd === 'radar') {
      const out = await client.solArbRadar();
      if (!out.ok) return { ok: false, cmd, text: await reply(chatId, replyTo, formatErr(out)) };
      const spreads = (out.data?.jupiterSpreads || out.data?.spreads || out.data?.data?.jupiterSpreads || []).slice(0, 6);
      const lines = spreads.length
        ? spreads.map((s) => `• <b>${escHtml(s.symbol || s.pair || '?')}</b> ${escHtml(s.dex1 || '')}↔${escHtml(s.dex2 || '')} (${escHtml(s.netBps ?? '?')} bps)`)
        : ['Radar snapshot retrieved.'];
      const text = await reply(chatId, replyTo, `⚡ <b>Solana DEX Arb Radar</b>\n\n${lines.join('\n')}`);
      return { ok: true, cmd, text };
    }

    return { ok: false, ignored: true };
  }

  return { handleUpdate };
}

async function startPolling() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.error('Missing TELEGRAM_BOT_TOKEN env var.');
    process.exit(1);
  }
  const client = new ApexX402({
    baseUrl: process.env.APEX_BASE_URL,
    apiKey: process.env.APEX_API_KEY || process.env.APEX_PASS,
    privateKey: process.env.APEX_EVM_PRIVATE_KEY,
  });
  const { tg, sendPhoto } = createTelegramTransport(token);
  const { handleUpdate } = createTelegramBotHandler(client, { tg, sendPhoto });

  const me = await tg('getMe');
  if (!me.ok) {
    console.error('Telegram getMe failed:', me.description || me);
    process.exit(1);
  }
  console.log(`apex-x402 Telegram bot polling as @${me.result.username}`);

  let offset = 0;
  for (;;) {
    try {
      const updates = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] });
      if (updates.ok && Array.isArray(updates.result)) {
        for (const u of updates.result) {
          offset = u.update_id + 1;
          handleUpdate(u).catch((err) => console.error('[bot]', err?.message || err));
        }
      }
    } catch (err) {
      console.error('[poll]', err?.message || err);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startPolling().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
