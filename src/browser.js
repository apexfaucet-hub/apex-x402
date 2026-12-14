/**
 * APEX x402 Browser Engine — Zero-Dependency MIT Client
 *
 * Drop into any web app, game, or dashboard to let end-users pay for real x402 API calls via:
 *   1. Zero-gas Base USDC EIP-3009 (`PAYMENT-SIGNATURE`) signed directly in MetaMask / Coinbase Wallet / Rabby / Phantom
 *   2. One-signature Arcade Session Pass (`$0.10` Base USDC -> `$0.12` prepaid `apx_...` key = 120 popup-free calls)
 *   3. Instant Free Trial (`$0.05` = 50 calls, no wallet needed) or Card Pass (`$1` = 1,000 calls via Stripe)
 *
 * Every fork or deployment sends x402 settlements cleanly over CORS directly to https://apexfaucet.xyz/api/x402/*
 */

const BASE_CHAIN_ID_DEC = 8453;
const BASE_CHAIN_ID_HEX = '0x2105';
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const STORAGE_KEY = 'apex_x402_pass_key_v1';
const CANONICAL_STORAGE_KEY = 'apex-pass-key';

const WALLET_ONLY_PATHS = new Set([
  '/api/x402/api-pass-starter',
  '/api/x402/api-pass',
  '/api/x402/api-pass-pro',
  '/api/x402/send-gas',
  '/api/x402/gas-drop',
  '/api/x402/micro-bridge',
]);

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToJson(b64) {
  if (!b64) return null;
  try {
    const bin = atob(String(b64).trim());
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    try {
      return JSON.parse(String(b64));
    } catch {
      return null;
    }
  }
}

function randomNonce32() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let out = '0x';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function pickBaseAccept(paymentRequired) {
  const list = Array.isArray(paymentRequired?.accepts) ? paymentRequired.accepts : [];
  return (
    list.find((a) => {
      const n = String(a?.network || a?.networkCaip2 || '').toLowerCase();
      return n === 'eip155:8453' || n === 'base' || n === 'base-mainnet' || Number(a?.chainId) === BASE_CHAIN_ID_DEC;
    }) || null
  );
}

export class ApexBrowserX402 {
  constructor(opts = {}) {
    this.baseUrl = String(opts.baseUrl || 'https://apexfaucet.xyz').replace(/\/+$/, '');
    this.mode = opts.mode || 'auto'; // 'auto' | 'wallet' | 'pass'
    this.maxSpendUsd = Number(opts.maxSpendUsd ?? 0.15);
    this.account = null;
    this.usdcBalance = null;
    this.passKey = opts.apiKey || this._loadStoredKey();
    this.passBalance = null;
    this.onPayment = typeof opts.onPayment === 'function' ? opts.onPayment : null;
    this.onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : null;
  }

  _loadStoredKey() {
    try {
      return localStorage.getItem(CANONICAL_STORAGE_KEY) || localStorage.getItem(STORAGE_KEY) || null;
    } catch {
      return null;
    }
  }

  _saveStoredKey(key) {
    try {
      if (key) {
        localStorage.setItem(CANONICAL_STORAGE_KEY, key);
        localStorage.setItem(STORAGE_KEY, key);
      } else {
        localStorage.removeItem(CANONICAL_STORAGE_KEY);
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {}
  }

  _emitState() {
    if (this.onStateChange) {
      try {
        this.onStateChange(this.getState());
      } catch {}
    }
  }

  getState() {
    return {
      mode: this.mode,
      account: this.account,
      usdcBalance: this.usdcBalance,
      hasPass: Boolean(this.passKey),
      passPrefix: this.passKey ? `${this.passKey.slice(0, 8)}...${this.passKey.slice(-4)}` : null,
      passBalance: this.passBalance,
    };
  }

  setMode(mode) {
    if (['auto', 'wallet', 'pass'].includes(mode)) {
      this.mode = mode;
      this._emitState();
    }
  }

  setPassKey(key) {
    this.passKey = key ? String(key).trim() : null;
    this._saveStoredKey(this.passKey);
    if (!this.passKey) this.passBalance = null;
    this._emitState();
  }

  getEthereum() {
    if (typeof window === 'undefined' || !window.ethereum) return null;
    return window.ethereum;
  }

  async connectWallet() {
    const eth = this.getEthereum();
    if (!eth) throw new Error('No EVM wallet detected. Install MetaMask, Coinbase Wallet, Rabby, or use a $0.05 Free Trial / $1 Card Pass.');
    const accounts = await eth.request({ method: 'eth_requestAccounts' });
    if (!accounts || !accounts.length) throw new Error('Wallet connection cancelled.');
    this.account = accounts[0];
    await this.ensureBaseChain();
    await this.refreshUsdcBalance();
    this._emitState();
    return this.account;
  }

  async ensureBaseChain() {
    const eth = this.getEthereum();
    if (!eth) return;
    const current = await eth.request({ method: 'eth_chainId' });
    if (String(current).toLowerCase() === BASE_CHAIN_ID_HEX) return;
    try {
      await eth.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: BASE_CHAIN_ID_HEX }],
      });
    } catch (e) {
      if (e && (e.code === 4902 || String(e.message || '').includes('Unrecognized chain'))) {
        await eth.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: BASE_CHAIN_ID_HEX,
              chainName: 'Base',
              nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
              rpcUrls: ['https://mainnet.base.org'],
              blockExplorerUrls: ['https://basescan.org'],
            },
          ],
        });
      } else {
        throw e;
      }
    }
  }

  async refreshUsdcBalance() {
    const eth = this.getEthereum();
    if (!eth || !this.account) return null;
    try {
      const addrPad = this.account.replace(/^0x/i, '').toLowerCase().padStart(64, '0');
      const data = `0x70a08231${addrPad}`;
      const hex = await eth.request({
        method: 'eth_call',
        params: [{ to: BASE_USDC, data }, 'latest'],
      });
      const raw = BigInt(hex && hex !== '0x' ? hex : '0x0');
      this.usdcBalance = Number(raw) / 1e6;
      this._emitState();
      return this.usdcBalance;
    } catch {
      return null;
    }
  }

  async refreshPassBalance() {
    if (!this.passKey) {
      this.passBalance = null;
      this._emitState();
      return null;
    }
    try {
      const res = await fetch(`${this.baseUrl}/api/pass/balance`, {
        headers: { 'X-APEX-PASS': this.passKey },
      });
      const j = await res.json().catch(() => null);
      if (res.ok && j && j.ok) {
        this.passBalance = Number(j.balanceUsd ?? 0);
        this._emitState();
        return this.passBalance;
      }
      if (res.status === 404 || res.status === 401) {
        this.setPassKey(null);
      }
    } catch {}
    return this.passBalance;
  }

  async startFreeTrial(label = 'apex-arcade') {
    const res = await fetch(`${this.baseUrl}/api/pass/trial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok || !j.key) {
      throw new Error(j.error || `Trial unavailable (HTTP ${res.status})`);
    }
    this.setPassKey(j.key);
    this.passBalance = Number(j.balanceUsd ?? 0.05);
    this._emitState();
    return j;
  }

  async startCardCheckout(tier = 'entry', from = '/arcade/') {
    const res = await fetch(`${this.baseUrl}/api/pass/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier, from }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok || !j.url) {
      throw new Error(j.error || `Card checkout failed (HTTP ${res.status})`);
    }
    return j;
  }

  async signBaseEip3009(paymentRequired, accept) {
    const eth = this.getEthereum();
    if (!eth) throw new Error('Connect an EVM wallet (MetaMask / Coinbase Wallet / Rabby) first.');
    if (!this.account) await this.connectWallet();
    await this.ensureBaseChain();

    const nowSec = Math.floor(Date.now() / 1000);
    const amount = String(accept.amount ?? accept.maxAmountRequired ?? accept.priceMinor);
    const priceUsd = Number(amount) / 1e6;
    if (priceUsd > this.maxSpendUsd) {
      throw new Error(`Call price $${priceUsd.toFixed(4)} exceeds safety cap $${this.maxSpendUsd.toFixed(2)}`);
    }

    const authorization = {
      from: this.account,
      to: accept.payTo || accept.receiver,
      value: amount,
      validAfter: String(Math.max(0, nowSec - 60)),
      validBefore: String(nowSec + Number(accept.maxTimeoutSeconds || 300)),
      nonce: randomNonce32(),
    };

    const typedData = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        TransferWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      primaryType: 'TransferWithAuthorization',
      domain: {
        name: accept.extra?.name || 'USD Coin',
        version: accept.extra?.version || '2',
        chainId: BASE_CHAIN_ID_DEC,
        verifyingContract: accept.asset || BASE_USDC,
      },
      message: authorization,
    };

    const signature = await eth.request({
      method: 'eth_signTypedData_v4',
      params: [this.account, JSON.stringify(typedData)],
    });

    const accepted = {
      scheme: accept.scheme || 'exact',
      network: 'eip155:8453',
      amount,
      asset: accept.asset || BASE_USDC,
      payTo: accept.payTo || accept.receiver,
      maxTimeoutSeconds: Number(accept.maxTimeoutSeconds || 300),
      extra: accept.extra || { name: 'USD Coin', version: '2' },
    };

    const envelope = {
      x402Version: 2,
      resource: paymentRequired?.resource || (accept.resource ? { url: accept.resource } : undefined),
      accepted,
      payload: { signature, authorization },
    };
    return { header: utf8ToBase64(JSON.stringify(envelope)), priceUsd };
  }

  async buyArcadePassWithWallet() {
    const out = await this.call('/api/x402/api-pass-starter', { method: 'GET', forceWallet: true });
    const key = out.data?.creditKey || out.data?.key;
    if (!out.ok || !key) {
      throw new Error(out.data?.error || out.data?.errorMessage || `Could not purchase starter pass (HTTP ${out.status})`);
    }
    this.setPassKey(key);
    this.passBalance = Number(out.data?.balanceUsd ?? 0.12);
    await this.refreshUsdcBalance();
    this._emitState();
    return out;
  }

  async call(path, opts = {}) {
    const startedAt = performance.now();
    const u = new URL(path.startsWith('http') ? path : `${this.baseUrl}${path}`);
    if (opts.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
      }
    }
    const pathname = u.pathname;
    const method = String(opts.method || (opts.body ? 'POST' : 'GET')).toUpperCase();
    const headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    let body = opts.body;
    if (body && typeof body === 'object') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }

    const walletOnly = Boolean(opts.forceWallet) || WALLET_ONLY_PATHS.has(pathname);
    const shouldTryPass = !walletOnly && Boolean(this.passKey) && (this.mode === 'pass' || this.mode === 'auto');
    if (shouldTryPass) {
      headers['X-APEX-PASS'] = this.passKey;
    }

    let res = await fetch(u.toString(), { method, headers, body });
    let data = await res.json().catch(() => null);
    let paymentMode = shouldTryPass ? 'pass' : 'free';
    let costUsd = Number(res.headers.get('x-apex-pass-cost-usd') || 0) || null;
    let txHash = null;

    const balHdr = res.headers.get('x-apex-pass-balance');
    if (balHdr != null && !Number.isNaN(Number(balHdr))) {
      this.passBalance = Number(balHdr);
      this._emitState();
    }

    if (res.status === 402 && (this.mode === 'wallet' || this.mode === 'auto' || walletOnly)) {
      const paymentRequired = base64ToJson(res.headers.get('payment-required')) || data;
      const accept = pickBaseAccept(paymentRequired);
      if (!accept) {
        return { ok: false, status: 402, data, error: 'No Base USDC x402 option returned.' };
      }
      if (!this.getEthereum()) {
        return {
          ok: false,
          status: 402,
          needsPayment: true,
          priceUsd: Number(accept.amount || accept.maxAmountRequired || 0) / 1e6,
          data,
          error: 'Payment required: start a $0.05 Free Trial (50 calls), buy a $1 Card Pass, or connect an EVM wallet on Base.',
        };
      }
      const signed = await this.signBaseEip3009(paymentRequired, accept);
      const retryHeaders = Object.assign({}, headers, { 'PAYMENT-SIGNATURE': signed.header });
      delete retryHeaders['X-APEX-PASS'];
      res = await fetch(u.toString(), { method, headers: retryHeaders, body });
      data = await res.json().catch(() => null);
      paymentMode = 'x402-base-eip3009';
      costUsd = signed.priceUsd;
      const pResp = base64ToJson(res.headers.get('payment-response') || res.headers.get('x-payment-response'));
      txHash = pResp?.transaction || pResp?.txHash || data?.settlement?.transaction || null;
      if (res.ok) this.refreshUsdcBalance();
    }

    const ms = Math.round(performance.now() - startedAt);
    const receipt = res.headers.get('x-apex-receipt') || data?.receipt?.id || data?.omegaReceipt?.id || null;

    if (res.ok && (costUsd || txHash) && this.onPayment) {
      try {
        this.onPayment({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          at: new Date().toISOString(),
          path: pathname,
          method,
          paymentMode,
          costUsd,
          balanceUsd: this.passBalance,
          txHash,
          receipt,
          ms,
        });
      } catch {}
    }

    return { ok: res.ok, status: res.status, path: pathname, paymentMode, costUsd, balanceUsd: this.passBalance, txHash, receipt, ms, data };
  }

  chat(messages, opts = {}) {
    return this.call('/api/x402/chat-completions', {
      method: 'POST',
      body: {
        model: opts.model || 'gpt-oss-120b',
        messages,
        max_tokens: Number(opts.max_tokens || 450),
        temperature: opts.temperature ?? 0.7,
      },
    });
  }

  search(q, limit = 6) {
    return this.call('/api/x402/web-search', { query: { q, limit } });
  }

  image(prompt, opts = {}) {
    return this.call('/api/x402/image-generate', {
      query: { prompt, style: opts.style || 'cyberpunk', size: opts.size || 'square', format: 'jpeg' },
    });
  }

  rugGate(token, chain) {
    return this.call('/api/x402/token-rug-gate', { query: { token, chain } });
  }

  momentumTape(chain = 'all') {
    return this.call('/api/x402/hot-momentum-tape', { query: { chain } });
  }

  solArbRadar() {
    return this.call('/api/x402/sol-arb-radar');
  }

  cryptoPrice(symbols = 'BTC,ETH,SOL') {
    return this.call('/api/x402/crypto-price', { query: { symbols } });
  }

  cryptoNews(coin) {
    return this.call('/api/x402/crypto-news', { query: { coin, limit: 8 } });
  }

  predictionOdds(q) {
    return this.call('/api/x402/prediction-odds', { query: { q, limit: 8 } });
  }

  sendGas(chain, to) {
    return this.call('/api/x402/send-gas', { query: { chain, to }, forceWallet: true });
  }

  omegaPay(url, method = 'GET', body) {
    return this.call('/api/x402/omega-pay', { method: 'POST', body: { url, method, body } });
  }
}

export default ApexBrowserX402;
