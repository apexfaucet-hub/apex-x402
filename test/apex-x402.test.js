import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ApexX402,
  BASE_USDC_ADDRESS,
  checksumAddress,
  decodePaymentRequiredHeader,
  encodePaymentSignature,
  privateKeyToAddress,
  signEip3009Authorization,
  startOpenAIProxy,
} from '../src/index.js';
import { ApexBrowserX402 } from '../src/browser.js';
import { createTelegramBotHandler } from '../examples/telegram-bot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Well-known public Foundry/Hardhat test account #0 (never holds real funds)
const TEST_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const TEST_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

test('privateKeyToAddress derives standard EIP-55 checksummed EVM address', () => {
  assert.equal(privateKeyToAddress(TEST_PK), TEST_ADDR);
  assert.equal(checksumAddress(TEST_ADDR.toLowerCase()), TEST_ADDR);
});

test('signEip3009Authorization + encodePaymentSignature builds spec-valid x402 v2 envelope', () => {
  const accept = {
    scheme: 'exact',
    network: 'base',
    networkCaip2: 'eip155:8453',
    chainId: 8453,
    amount: '1000',
    asset: BASE_USDC_ADDRESS,
    payTo: '0xd334ab5151c624cada654854e2879903dc4217ed',
    maxTimeoutSeconds: 300,
    extra: { name: 'USD Coin', version: '2' },
  };
  const signed = signEip3009Authorization({ privateKey: TEST_PK, accept });
  assert.match(signed.signature, /^0x[0-9a-f]{130}$/);
  assert.equal(signed.authorization.from, TEST_ADDR);
  assert.equal(signed.authorization.value, '1000');

  const hdr = encodePaymentSignature({
    paymentRequired: { resource: { url: 'https://apexfaucet.xyz/api/x402/chat-completions' } },
    accept,
    signature: signed.signature,
    authorization: signed.authorization,
  });
  const decoded = decodePaymentRequiredHeader(hdr);
  assert.equal(decoded.x402Version, 2);
  assert.equal(decoded.accepted.network, 'eip155:8453');
  assert.equal(decoded.accepted.amount, '1000');
  assert.equal(decoded.payload.signature, signed.signature);
  assert.equal(decoded.payload.authorization.from, TEST_ADDR);
});

test('ApexX402 auto-handles 402 -> EIP-3009 PAYMENT-SIGNATURE -> 200 and enforces maxSpendUsd', async () => {
  let lastSigHeader = null;
  const mockServer = http.createServer((req, res) => {
    const paySig = req.headers['payment-signature'];
    if (req.url === '/api/x402/expensive') {
      const pr = {
        x402Version: 2,
        accepts: [
          {
            scheme: 'exact',
            network: 'eip155:8453',
            amount: '500000', // $0.50
            asset: BASE_USDC_ADDRESS,
            payTo: '0xd334ab5151c624cada654854e2879903dc4217ed',
            extra: { name: 'USD Coin', version: '2' },
          },
        ],
      };
      res.writeHead(402, {
        'Content-Type': 'application/json',
        'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(pr)).toString('base64'),
      });
      return res.end(JSON.stringify(pr));
    }
    if (!paySig) {
      const pr = {
        x402Version: 2,
        resource: { url: 'http://mock/api/x402/weather' },
        accepts: [
          {
            scheme: 'exact',
            network: 'eip155:8453',
            amount: '1000', // $0.001
            asset: BASE_USDC_ADDRESS,
            payTo: '0xd334ab5151c624cada654854e2879903dc4217ed',
            extra: { name: 'USD Coin', version: '2' },
          },
        ],
      };
      res.writeHead(402, {
        'Content-Type': 'application/json',
        'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(pr)).toString('base64'),
      });
      return res.end(JSON.stringify(pr));
    }
    lastSigHeader = paySig;
    const pResp = Buffer.from(JSON.stringify({ transaction: '0xdeadbeef', network: 'eip155:8453' })).toString('base64');
    res.writeHead(200, { 'Content-Type': 'application/json', 'PAYMENT-RESPONSE': pResp });
    res.end(JSON.stringify({ ok: true, city: 'Lisbon', tempC: 21 }));
  });

  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const { port } = mockServer.address();
  try {
    const events = [];
    const client = new ApexX402({
      baseUrl: `http://127.0.0.1:${port}`,
      privateKey: TEST_PK,
      maxSpendUsd: 0.05,
      onPayment: (e) => events.push(e),
    });

    const out = await client.weather('Lisbon');
    assert.equal(out.ok, true);
    assert.equal(out.paymentMode, 'x402-base-eip3009');
    assert.equal(out.costUsd, 0.001);
    assert.equal(out.txHash, '0xdeadbeef');
    assert.equal(out.data.city, 'Lisbon');
    assert.equal(events.length, 1);
    assert.ok(lastSigHeader);

    await assert.rejects(() => client.call('/api/x402/expensive'), /exceeds maxSpendUsd/);
  } finally {
    mockServer.close();
  }
});

test('OpenAI drop-in proxy serves /v1/models, JSON chat completions, and SSE stream=true', async () => {
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      assert.equal(req.headers['x-apex-pass'], 'apx_test_demo');
      const parsed = JSON.parse(body);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'X-APEX-Pass-Cost-Usd': '0.001',
        'X-APEX-Pass-Balance': '0.119',
      });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-test-1',
          object: 'chat.completion',
          created: 1735689600,
          model: parsed.model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'APEX x402 proxy works!' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 8, completion_tokens: 6, total_tokens: 14 },
        })
      );
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;

  const client = new ApexX402({ baseUrl: `http://127.0.0.1:${upPort}`, apiKey: 'apx_test_demo' });
  const proxy = await startOpenAIProxy({ port: 0, host: '127.0.0.1', client });

  try {
    const modelsRes = await fetch(`${proxy.url}/models`);
    const models = await modelsRes.json();
    assert.equal(modelsRes.status, 200);
    assert.ok(models.data.some((m) => m.id === 'gpt-oss-120b'));

    const jsonRes = await fetch(`${proxy.url}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-oss-120b', messages: [{ role: 'user', content: 'hi' }] }),
    });
    const json = await jsonRes.json();
    assert.equal(jsonRes.status, 200);
    assert.equal(json.choices[0].message.content, 'APEX x402 proxy works!');

    const sseRes = await fetch(`${proxy.url}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-oss-120b', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    const sseText = await sseRes.text();
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    assert.ok(sseText.includes('APEX x402 proxy works!'));
    assert.ok(sseText.includes('data: [DONE]'));
  } finally {
    proxy.server.close();
    upstream.close();
  }
});

test('CLI --help and mcp-config run cleanly', () => {
  const binPath = path.join(__dirname, '..', 'bin', 'apex-x402.js');
  const help = execFileSync(process.execPath, [binPath, '--help'], { encoding: 'utf8' });
  assert.ok(help.includes('apex-x402 proxy'));
  const mcp = JSON.parse(execFileSync(process.execPath, [binPath, 'mcp-config'], { encoding: 'utf8' }));
  assert.equal(mcp.mcpServers['apex-x402'].url, 'https://apexfaucet.xyz/api/mcp');
});

test('ApexBrowserX402 syncs pass keys with canonical apex-pass-key storage', () => {
  const store = new Map([['apex-pass-key', 'apx_site_canonical_1234']]);
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    const browser = new ApexBrowserX402();
    assert.equal(browser.passKey, 'apx_site_canonical_1234');
    browser.setPassKey('apx_new_arcade_9999');
    assert.equal(store.get('apex-pass-key'), 'apx_new_arcade_9999');
    assert.equal(store.get('apex_x402_pass_key_v1'), 'apx_new_arcade_9999');
    browser.setPassKey(null);
    assert.equal(store.has('apex-pass-key'), false);
    assert.equal(store.has('apex_x402_pass_key_v1'), false);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('examples/telegram-bot handler routes /ai, /search, /rug, and /arcade', async () => {
  const sent = [];
  const stubClient = {
    chat: async (q) => ({ ok: true, costUsd: 0.001, data: { choices: [{ message: { content: `Answer: ${q}` } }] } }),
    search: async (q) => ({ ok: true, data: { results: [{ title: `Hit for ${q}`, url: 'https://apexfaucet.xyz' }] } }),
    rugGate: async () => ({ ok: true, data: { result: { verdict: 'GO', chain: 'base', riskScore: 8, liquidityUsd: 420000 } } }),
    image: async () => ({ ok: true, data: { image_base64: Buffer.from('fakeimg').toString('base64') } }),
  };
  const { handleUpdate } = createTelegramBotHandler(stubClient, {
    tg: async (method, body) => {
      sent.push({ method, body });
      return { ok: true };
    },
  });

  await handleUpdate({ message: { chat: { id: 1, type: 'private' }, message_id: 10, text: '/ai hi' } });
  await handleUpdate({ message: { chat: { id: 1, type: 'private' }, message_id: 11, text: '/search x402' } });
  await handleUpdate({ message: { chat: { id: 1, type: 'private' }, message_id: 12, text: '/rug 0x940181a94A35A4569E4529A3CDfB74e38FD98631 base' } });
  await handleUpdate({ message: { chat: { id: 1, type: 'private' }, message_id: 13, text: '/arcade' } });
  await handleUpdate({ message: { chat: { id: -1001, type: 'supergroup' }, message_id: 14, text: '/arcade' } });

  assert.equal(sent.length, 5);
  assert.ok(sent[0].body.text.includes('Answer: hi'));
  assert.ok(sent[1].body.text.includes('Hit for x402'));
  assert.ok(sent[2].body.text.includes('GO'));
  assert.equal(sent[3].body.reply_markup.inline_keyboard[0][0].web_app.url, 'https://apexfaucet.xyz/arcade/');
  assert.equal(sent[4].body.reply_markup.inline_keyboard[0][0].url, 'https://apexfaucet.xyz/arcade/');
});
