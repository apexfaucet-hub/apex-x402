import crypto from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';

const UTF8 = new TextEncoder();

export const BASE_USDC_ADDRESS = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const BASE_CHAIN_ID = 8453;

const DOMAIN_TYPEHASH = keccak_256(
  UTF8.encode('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')
);
const AUTH_TYPEHASH = keccak_256(
  UTF8.encode(
    'TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)'
  )
);

function strip0x(hex) {
  return String(hex || '').replace(/^0x/i, '');
}

function hexToBytes(hex, expectedLen) {
  const clean = strip0x(hex);
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error(`Invalid hex string: ${String(hex).slice(0, 24)}`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  if (expectedLen != null && out.length !== expectedLen) {
    throw new Error(`Expected ${expectedLen} bytes, got ${out.length}`);
  }
  return out;
}

function bytesToHex(bytes) {
  let out = '0x';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function encodeUint256(value) {
  const n = BigInt(value);
  if (n < 0n) throw new Error('uint256 cannot be negative');
  const hex = n.toString(16).padStart(64, '0');
  return hexToBytes(hex, 32);
}

function encodeAddress(addr) {
  const raw = hexToBytes(addr, 20);
  const out = new Uint8Array(32);
  out.set(raw, 12);
  return out;
}

function encodeBytes32(hex) {
  return hexToBytes(hex, 32);
}

export function checksumAddress(address) {
  const lower = strip0x(address).toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(lower)) {
    throw new Error(`Invalid EVM address: ${address}`);
  }
  const hash = bytesToHex(keccak_256(UTF8.encode(lower))).slice(2);
  let out = '0x';
  for (let i = 0; i < 40; i++) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

export function privateKeyToAddress(privateKeyHex) {
  const pk = hexToBytes(privateKeyHex, 32);
  const pubUncompressed = secp256k1.getPublicKey(pk, false); // 65 bytes, 0x04 || X || Y
  const addrHash = keccak_256(pubUncompressed.slice(1));
  return checksumAddress(bytesToHex(addrHash.slice(12)));
}

export function randomNonce32() {
  return '0x' + crypto.randomBytes(32).toString('hex');
}

export function buildEip3009Domain(accept) {
  const chainId = Number(accept.chainId || (String(accept.network || '').includes('5042') ? 5042 : BASE_CHAIN_ID));
  const extra = accept.extra || {};
  return {
    name: extra.name || (chainId === 5042 ? 'USDC' : 'USD Coin'),
    version: extra.version || '2',
    chainId,
    verifyingContract: checksumAddress(accept.asset || BASE_USDC_ADDRESS),
  };
}

export function buildTypedData(accept, fromAddress, opts = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const validAfter = String(opts.validAfter ?? Math.max(0, nowSec - 60));
  const validBefore = String(opts.validBefore ?? nowSec + Number(opts.ttlSeconds || accept.maxTimeoutSeconds || 300));
  const nonce = opts.nonce || randomNonce32();
  const value = String(accept.amount ?? accept.maxAmountRequired ?? accept.priceMinor);
  const domain = buildEip3009Domain(accept);
  const message = {
    from: checksumAddress(fromAddress),
    to: checksumAddress(accept.payTo || accept.receiver),
    value,
    validAfter,
    validBefore,
    nonce,
  };
  return {
    domain,
    primaryType: 'TransferWithAuthorization',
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
    message,
  };
}

export function hashEip3009TypedData(typedData) {
  const { domain, message } = typedData;
  const domainSeparator = keccak_256(
    concatBytes(
      DOMAIN_TYPEHASH,
      keccak_256(UTF8.encode(String(domain.name))),
      keccak_256(UTF8.encode(String(domain.version))),
      encodeUint256(domain.chainId),
      encodeAddress(domain.verifyingContract)
    )
  );
  const structHash = keccak_256(
    concatBytes(
      AUTH_TYPEHASH,
      encodeAddress(message.from),
      encodeAddress(message.to),
      encodeUint256(message.value),
      encodeUint256(message.validAfter),
      encodeUint256(message.validBefore),
      encodeBytes32(message.nonce)
    )
  );
  return keccak_256(concatBytes(new Uint8Array([0x19, 0x01]), domainSeparator, structHash));
}

export function signEip3009Authorization({ privateKey, accept, opts = {} }) {
  const from = privateKeyToAddress(privateKey);
  const typedData = buildTypedData(accept, from, opts);
  const digest = hashEip3009TypedData(typedData);
  const pk = hexToBytes(privateKey, 32);
  const sig = secp256k1.sign(digest, pk, { lowS: true });
  const rHex = sig.r.toString(16).padStart(64, '0');
  const sHex = sig.s.toString(16).padStart(64, '0');
  const vHex = (27 + sig.recovery).toString(16).padStart(2, '0');
  return {
    signature: `0x${rHex}${sHex}${vHex}`,
    authorization: typedData.message,
    typedData,
    digest: bytesToHex(digest),
  };
}

export function pickBaseAccept(paymentRequired) {
  const accepts = Array.isArray(paymentRequired?.accepts) ? paymentRequired.accepts : [];
  return (
    accepts.find((a) => {
      const n = String(a?.network || a?.networkCaip2 || '').toLowerCase();
      return n === 'eip155:8453' || n === 'base' || n === 'base-mainnet' || Number(a?.chainId) === 8453;
    }) || null
  );
}

export function decodePaymentRequiredHeader(headerValue) {
  if (!headerValue) return null;
  try {
    return JSON.parse(Buffer.from(String(headerValue).trim(), 'base64').toString('utf8'));
  } catch {
    try {
      return JSON.parse(String(headerValue));
    } catch {
      return null;
    }
  }
}

export function encodePaymentSignature({ paymentRequired, accept, signature, authorization }) {
  const accepted = {
    scheme: accept.scheme || 'exact',
    network: accept.networkCaip2 || (String(accept.network || '').startsWith('eip155:') ? accept.network : 'eip155:8453'),
    amount: String(accept.amount ?? accept.maxAmountRequired ?? accept.priceMinor),
    asset: checksumAddress(accept.asset || BASE_USDC_ADDRESS),
    payTo: checksumAddress(accept.payTo || accept.receiver),
    maxTimeoutSeconds: Number(accept.maxTimeoutSeconds || 300),
    extra: accept.extra || { name: 'USD Coin', version: '2' },
  };
  const envelope = {
    x402Version: 2,
    resource: paymentRequired?.resource || (accept.resource ? { url: accept.resource } : undefined),
    accepted,
    payload: {
      signature,
      authorization,
    },
  };
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64');
}
