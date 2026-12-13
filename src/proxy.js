import http from 'node:http';
import { ApexX402 } from './client.js';

const MODELS = [
  { id: 'gpt-oss-120b', object: 'model', created: 1735689600, owned_by: 'apex-x402' },
  { id: 'gpt-oss-20b', object: 'model', created: 1735689600, owned_by: 'apex-x402' },
  { id: 'llama-3.3-70b', object: 'model', created: 1735689600, owned_by: 'apex-x402' },
  { id: 'llama-3.1-8b', object: 'model', created: 1735689600, owned_by: 'apex-x402' },
  { id: 'qwen3-30b', object: 'model', created: 1735689600, owned_by: 'apex-x402' },
  { id: 'gpt-4o', object: 'model', created: 1735689600, owned_by: 'apex-x402-alias' },
  { id: 'gpt-4o-mini', object: 'model', created: 1735689600, owned_by: 'apex-x402-alias' },
  { id: 'claude-3-5-sonnet', object: 'model', created: 1735689600, owned_by: 'apex-x402-alias' },
  { id: 'auto', object: 'model', created: 1735689600, owned_by: 'apex-x402-alias' },
];

function readBody(req, limitBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function writeJson(res, status, obj, extraHeaders = {}) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key, X-APEX-PASS',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendSseCompletion(res, completion) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });
  const id = completion.id || `chatcmpl-apex-${Date.now()}`;
  const created = completion.created || Math.floor(Date.now() / 1000);
  const model = completion.model || 'gpt-oss-120b';
  const msg = completion.choices?.[0]?.message || { role: 'assistant', content: '' };
  const text = String(msg.content || '');

  const firstChunk = {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
  };
  res.write(`data: ${JSON.stringify(firstChunk)}\n\n`);

  const chunkSize = 48;
  for (let i = 0; i < text.length; i += chunkSize) {
    const piece = text.slice(i, i + chunkSize);
    const chunk = {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
    };
    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }

  const endChunk = {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: completion.choices?.[0]?.finish_reason || 'stop' }],
    usage: completion.usage,
  };
  res.write(`data: ${JSON.stringify(endChunk)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

export function createOpenAIProxyServer(opts = {}) {
  const baseClient = opts.client instanceof ApexX402 ? opts.client : new ApexX402(opts);
  const log = typeof opts.log === 'function' ? opts.log : () => {};

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key, X-APEX-PASS',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        });
        return res.end();
      }

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
        return writeJson(res, 200, {
          ok: true,
          service: 'apex-x402-openai-proxy',
          upstream: `${baseClient.baseUrl}/api/x402/chat-completions`,
          pricePerCallUsd: 0.001,
          authMode: baseClient.apiKey ? 'pass' : baseClient.privateKey ? 'base-eip3009' : 'header-bearer',
          wallet: baseClient.walletAddress,
          stats: baseClient.stats,
        });
      }

      if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
        return writeJson(res, 200, { object: 'list', data: MODELS });
      }

      if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) {
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          return writeJson(res, 400, { error: { message: 'Invalid JSON body', type: 'invalid_request_error' } });
        }

        const wantStream = Boolean(body.stream);
        const forwardBody = Object.assign({}, body);
        delete forwardBody.stream;
        delete forwardBody.stream_options;
        if (!forwardBody.model) forwardBody.model = 'gpt-oss-120b';
        if (forwardBody.max_completion_tokens && !forwardBody.max_tokens) {
          forwardBody.max_tokens = Math.min(1024, Number(forwardBody.max_completion_tokens));
          delete forwardBody.max_completion_tokens;
        }
        if (forwardBody.max_tokens) {
          forwardBody.max_tokens = Math.min(1024, Math.max(1, Number(forwardBody.max_tokens)));
        }

        // Allow callers to pass an apx_... key directly via Authorization: Bearer apx_...
        let client = baseClient;
        const authHdr = String(req.headers.authorization || '').trim();
        const bearerMatch = /^Bearer\s+(apx_[A-Za-z0-9_-]+)$/i.exec(authHdr);
        if (bearerMatch && !baseClient.apiKey) {
          client = new ApexX402({
            baseUrl: baseClient.baseUrl,
            apiKey: bearerMatch[1],
            privateKey: baseClient.privateKey,
            maxSpendUsd: baseClient.maxSpendUsd,
            fetch: baseClient.fetchImpl,
          });
        }

        const out = await client.call('/api/x402/chat-completions', {
          method: 'POST',
          body: forwardBody,
        });

        log(
          `[apex-x402 proxy] ${out.status} model=${forwardBody.model} mode=${out.paymentMode} cost=${out.costUsd ?? '?'} ms=${out.ms}`
        );

        if (!out.ok) {
          return writeJson(res, out.status || 502, {
            error: {
              message:
                (typeof out.data === 'object' && (out.data?.error || out.data?.message || out.data?.errorMessage)) ||
                `Upstream returned HTTP ${out.status}. Set APEX_API_KEY (from 'npx apex-x402 trial' or https://apexfaucet.xyz/pass/) or APEX_EVM_PRIVATE_KEY (Base USDC).`,
              type: out.status === 402 ? 'payment_required' : 'upstream_error',
              status: out.status,
              details: out.data,
            },
          });
        }

        if (wantStream) {
          return sendSseCompletion(res, out.data);
        }
        const extraHeaders = {};
        if (out.costUsd != null) extraHeaders['X-APEX-Cost-Usd'] = String(out.costUsd);
        if (out.balanceUsd != null) extraHeaders['X-APEX-Pass-Balance'] = String(out.balanceUsd);
        if (out.txHash) extraHeaders['X-APEX-Tx-Hash'] = String(out.txHash);
        return writeJson(res, 200, out.data, extraHeaders);
      }

      return writeJson(res, 404, { error: { message: `Route not found: ${url.pathname}`, type: 'not_found' } });
    } catch (e) {
      return writeJson(res, 500, { error: { message: String(e?.message || e), type: 'internal_error' } });
    }
  });
}

export function startOpenAIProxy(opts = {}) {
  const port = Number(opts.port ?? 4020);
  const host = opts.host || '127.0.0.1';
  const server = createOpenAIProxyServer(opts);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      resolve({ server, port: addr.port, host, url: `http://${host}:${addr.port}/v1` });
    });
  });
}
