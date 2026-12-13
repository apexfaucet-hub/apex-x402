import {
  decodePaymentRequiredHeader,
  encodePaymentSignature,
  pickBaseAccept,
  privateKeyToAddress,
  signEip3009Authorization,
} from './eip3009.js';

export const DEFAULT_BASE_URL = 'https://apexfaucet.xyz';

const WALLET_ONLY_PATHS = new Set([
  '/api/x402/api-pass-starter',
  '/api/x402/api-pass',
  '/api/x402/api-pass-pro',
  '/api/x402/api-pass-builder',
  '/api/x402/api-pass-bulk',
  '/api/x402/api-pass-mega',
  '/api/x402/send-gas',
  '/api/x402/gas-drop',
  '/api/x402/micro-bridge',
  '/api/x402/arc-passport',
  '/api/x402/x1-passport',
]);

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function decodePaymentResponse(headerVal) {
  if (!headerVal) return null;
  try {
    return JSON.parse(Buffer.from(String(headerVal).trim(), 'base64').toString('utf8'));
  } catch {
    return parseJsonSafe(headerVal);
  }
}

export class ApexX402 {
  constructor(opts = {}) {
    this.baseUrl = String(opts.baseUrl || process.env.APEX_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.apiKey = opts.apiKey ?? process.env.APEX_API_KEY ?? process.env.APEX_PASS ?? null;
    this.privateKey = opts.privateKey ?? process.env.APEX_EVM_PRIVATE_KEY ?? null;
    this.maxSpendUsd = Number(opts.maxSpendUsd ?? process.env.APEX_MAX_SPEND_USD ?? 0.15);
    this.autoPay = opts.autoPay !== false;
    this.dryRun = Boolean(opts.dryRun);
    this.fetchImpl = opts.fetch || globalThis.fetch;
    this.onPayment = typeof opts.onPayment === 'function' ? opts.onPayment : null;
    this.stats = { calls: 0, spentUsd: 0, lastBalanceUsd: null, lastTxHash: null };
  }

  get walletAddress() {
    return this.privateKey ? privateKeyToAddress(this.privateKey) : null;
  }

  setApiKey(key) {
    this.apiKey = key ? String(key).trim() : null;
    return this;
  }

  resolveUrl(pathOrUrl, query) {
    const base = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${this.baseUrl}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
    if (!query || typeof query !== 'object') return base;
    const u = new URL(base);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  async call(pathOrUrl, opts = {}) {
    const startedAt = Date.now();
    const url = this.resolveUrl(pathOrUrl, opts.query);
    const pathname = new URL(url).pathname;
    const method = String(opts.method || (opts.body ? 'POST' : 'GET')).toUpperCase();
    const headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    let body = opts.body;
    if (body && typeof body === 'object' && !(body instanceof Uint8Array)) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      body = JSON.stringify(body);
    }
    if (this.dryRun || opts.dryRun) {
      headers['X-X402-Dry-Run'] = 'true';
    }

    const usePass = Boolean(this.apiKey) && !opts.forceWallet && !WALLET_ONLY_PATHS.has(pathname);
    if (usePass) {
      headers['X-APEX-PASS'] = this.apiKey;
    }

    let res = await this.fetchImpl(url, { method, headers, body });
    let text = await res.text();
    let data = parseJsonSafe(text) ?? text;
    let paymentMode = usePass ? 'pass' : 'free';
    let txHash = null;
    let costUsd = Number(res.headers.get('x-apex-pass-cost-usd') || 0) || null;
    let balanceUsd = res.headers.get('x-apex-pass-balance') != null ? Number(res.headers.get('x-apex-pass-balance')) : null;
    let paymentRequired = null;

    if (res.status === 402) {
      paymentRequired = decodePaymentRequiredHeader(res.headers.get('payment-required')) || (typeof data === 'object' ? data : null);
      const canWalletPay = this.autoPay && Boolean(this.privateKey) && !opts.noWalletFallback && !(this.dryRun || opts.dryRun);
      if (canWalletPay && paymentRequired) {
        const accept = pickBaseAccept(paymentRequired);
        if (!accept) {
          throw new Error(`No Base USDC EIP-3009 payment option offered by ${pathname}`);
        }
        const amountMinor = Number(accept.amount ?? accept.maxAmountRequired ?? accept.priceMinor ?? 0);
        const priceUsd = amountMinor / 1e6;
        const limit = Number(opts.maxSpendUsd ?? this.maxSpendUsd);
        if (priceUsd > limit) {
          throw new Error(`Refused to auto-pay $${priceUsd.toFixed(6)} for ${pathname}: exceeds maxSpendUsd ($${limit.toFixed(4)})`);
        }
        const signed = signEip3009Authorization({ privateKey: this.privateKey, accept });
        const sigHeader = encodePaymentSignature({
          paymentRequired,
          accept,
          signature: signed.signature,
          authorization: signed.authorization,
        });
        const retryHeaders = Object.assign({}, headers, { 'PAYMENT-SIGNATURE': sigHeader });
        delete retryHeaders['X-APEX-PASS'];
        res = await this.fetchImpl(url, { method, headers: retryHeaders, body });
        text = await res.text();
        data = parseJsonSafe(text) ?? text;
        paymentMode = 'x402-base-eip3009';
        costUsd = priceUsd;
        const pResp = decodePaymentResponse(res.headers.get('payment-response') || res.headers.get('x-payment-response'));
        txHash = pResp?.transaction || pResp?.txHash || data?.settlement?.transaction || null;
      }
    }

    const receipt = res.headers.get('x-apex-receipt') || data?.receipt?.id || data?.omegaReceipt?.id || null;
    const ms = Date.now() - startedAt;

    if (res.ok) {
      this.stats.calls += 1;
      if (Number.isFinite(costUsd) && costUsd > 0) this.stats.spentUsd = +(this.stats.spentUsd + costUsd).toFixed(6);
      if (Number.isFinite(balanceUsd)) this.stats.lastBalanceUsd = balanceUsd;
      if (txHash) this.stats.lastTxHash = txHash;
      if (this.onPayment && (costUsd || txHash)) {
        try {
          this.onPayment({ path: pathname, method, status: res.status, paymentMode, costUsd, balanceUsd, txHash, receipt, ms });
        } catch {}
      }
    }

    return {
      ok: res.ok,
      status: res.status,
      url,
      path: pathname,
      paymentMode,
      costUsd,
      balanceUsd,
      txHash,
      receipt,
      ms,
      data,
      paymentRequired,
      headers: Object.fromEntries(res.headers.entries()),
    };
  }

  // --- First-class helpers for high-demand sub-cent APEX x402 endpoints ---

  async chat(messagesOrPrompt, opts = {}) {
    const messages = Array.isArray(messagesOrPrompt)
      ? messagesOrPrompt
      : [
          ...(opts.system ? [{ role: 'system', content: String(opts.system) }] : []),
          { role: 'user', content: String(messagesOrPrompt) },
        ];
    const payload = {
      model: opts.model || 'gpt-oss-120b',
      messages,
      max_tokens: Number(opts.max_tokens || opts.maxTokens || 512),
    };
    if (opts.temperature != null) payload.temperature = Number(opts.temperature);
    if (opts.reasoning_effort) payload.reasoning_effort = opts.reasoning_effort;
    return this.call('/api/x402/chat-completions', { method: 'POST', body: payload, ...opts.callOpts });
  }

  async search(query, opts = {}) {
    return this.call('/api/x402/web-search', {
      query: { q: query, limit: opts.limit || 8, source: opts.source },
    });
  }

  async image(prompt, opts = {}) {
    const out = await this.call('/api/x402/image-generate', {
      query: {
        prompt,
        style: opts.style || 'cyberpunk',
        size: opts.size || 'square',
        format: opts.format || 'jpeg',
        seed: opts.seed,
        engine: opts.engine,
      },
    });
    const b64 = out.data?.image_base64 || out.data?.data?.image_base64;
    const mime = out.data?.mime || out.data?.data?.mime || 'image/jpeg';
    if (b64) out.dataUrl = `data:${mime};base64,${b64}`;
    return out;
  }

  async weather(city) {
    return this.call('/api/x402/weather', { query: { city } });
  }

  async cryptoPrice(symbols = 'BTC,ETH,SOL') {
    const list = Array.isArray(symbols) ? symbols.join(',') : String(symbols);
    return this.call('/api/x402/crypto-price', { query: { symbols: list } });
  }

  async cryptoNews(opts = {}) {
    return this.call('/api/x402/crypto-news', {
      query: { coin: opts.coin, q: opts.q, limit: opts.limit || 10 },
    });
  }

  async predictionOdds(opts = {}) {
    return this.call('/api/x402/prediction-odds', {
      query: { q: opts.q, limit: opts.limit || 10 },
    });
  }

  async rugGate(tokenOrList, chain) {
    const query = Array.isArray(tokenOrList)
      ? { tokens: tokenOrList.join(','), chain }
      : { token: String(tokenOrList), chain };
    return this.call('/api/x402/token-rug-gate', { query });
  }

  async momentumTape(opts = {}) {
    return this.call('/api/x402/hot-momentum-tape', {
      query: { chain: opts.chain || 'all', minLiqUsd: opts.minLiqUsd },
    });
  }

  async solArbRadar() {
    return this.call('/api/x402/sol-arb-radar');
  }

  async pageSnap(url) {
    return this.call('/api/x402/page-snap', { query: { url } });
  }

  async domainCheck(domain) {
    return this.call('/api/x402/domain-check', { query: { domain } });
  }

  async sendGas(chain, to) {
    return this.call('/api/x402/send-gas', { query: { chain, to }, forceWallet: true });
  }

  async omegaQuote(targetUrl, opts = {}) {
    return this.call('/api/free/omega-quote', {
      method: 'POST',
      body: { url: targetUrl, method: opts.method || 'GET', body: opts.body },
    });
  }

  async omegaPay(targetUrl, opts = {}) {
    return this.call('/api/x402/omega-pay', {
      method: 'POST',
      body: { url: targetUrl, method: opts.method || 'GET', body: opts.body, headers: opts.headers },
    });
  }

  async startTrial(label = 'apex-x402-sdk') {
    const res = await this.call('/api/pass/trial', { method: 'POST', body: { label }, noWalletFallback: true });
    const key = res.data?.key || res.data?.creditKey;
    if (res.ok && key) this.setApiKey(key);
    return res;
  }

  async buyStarterPass() {
    const res = await this.call('/api/x402/api-pass-starter', { method: 'GET', forceWallet: true, maxSpendUsd: 0.15 });
    const key = res.data?.creditKey || res.data?.key;
    if (res.ok && key) this.setApiKey(key);
    return res;
  }

  async passBalance() {
    if (!this.apiKey) return { ok: false, status: 400, data: { error: 'No API key loaded' } };
    return this.call('/api/pass/balance', { method: 'GET', noWalletFallback: true });
  }
}

export function createApexClient(opts) {
  return new ApexX402(opts);
}
