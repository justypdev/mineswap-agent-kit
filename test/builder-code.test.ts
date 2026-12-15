/**
 * The MineSwap builder code (ERC-8021): every transaction the kit sends carries it, AFTER the guard
 * has authorized the exact call. The guard itself still refuses trailing data, the code is compiled
 * in, and it never stops a transaction the operator's CDP policy would otherwise allow.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { concatHex, hexToString, parseTransaction, sliceHex, type Hex } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { BUILDER_CODE, BUILDER_CODE_SUFFIX } from '../src/attribution.js';
import { resolveConfig } from '../src/config.js';
import { decodeIntent } from '../src/guard/decode.js';
import { createCdpSigner, type CdpClientLike } from '../src/signers/cdp.js';
import { createLocalTestSigner } from '../src/signers/local.js';
import { ADDR, SELECTOR } from '../src/pins.js';
import { FakeChain, ONE_USDC, SELF, TENTH_BG, v1Entry, walletOn } from './helpers.js';

const WANT = { tokenIn: ADDR.usdc, tokenOut: ADDR.bg, minOutFloor: TENTH_BG };
const FEES = { gas: 200_000n, maxFeePerGas: 9n, maxPriorityFeePerGas: 1n };

describe('the suffix', () => {
  it('is the ERC-8021 schema-0 encoding of MineSwap\'s builder code', () => {
    const n = BUILDER_CODE.length;
    expect(hexToString(sliceHex(BUILDER_CODE_SUFFIX, 0, n))).toBe('bc_nhzfvm8n');
    expect(sliceHex(BUILDER_CODE_SUFFIX, n)).toBe(`0x${n.toString(16).padStart(2, '0')}00${'8021'.repeat(8)}`);
  });
});

describe('GuardedWallet', () => {
  it('sends the approval, the swap and activate() with the suffix, and the authorized call data untouched', async () => {
    const chain = new FakeChain();
    chain.setBal(ADDR.usdc, 5n * ONE_USDC);
    const w = walletOn(chain);
    const data = v1Entry();
    await w.executeSwap(await w.prepareSwap({ to: ADDR.routerV1, data, value: 0n }, WANT));
    await w.activateMine();
    expect(chain.sent).toHaveLength(4);
    for (const t of chain.sent) expect(t.dataSuffix).toBe(BUILDER_CODE_SUFFIX);
    expect(chain.sent[1]!.data).toBe(data);
    expect(chain.sent[3]!.data).toBe(SELECTOR.activate);
  });

  it('estimates gas for the bytes it will really send', async () => {
    const chain = new FakeChain();
    chain.setBal(ADDR.bg, TENTH_BG);
    await walletOn(chain).activateMine();
    expect(chain.estimated).toHaveLength(2);
    for (const d of chain.estimated) expect(d.endsWith(BUILDER_CODE_SUFFIX.slice(2))).toBe(true);
  });

  it('sends and estimates the bare call when the operator turned the code off', async () => {
    const chain = new FakeChain();
    chain.setBal(ADDR.bg, TENTH_BG);
    await walletOn(chain, {}, undefined, { builderCode: false }).activateMine();
    expect(chain.sent.map((t) => t.dataSuffix)).toEqual([undefined, undefined]);
    expect(chain.estimated.at(-1)).toBe(SELECTOR.activate);
  });

  it('still refuses calldata that ARRIVES with trailing bytes, the builder code included', () => {
    for (const data of [concatHex([v1Entry(), BUILDER_CODE_SUFFIX]), concatHex([v1Entry(), '0x00'])]) {
      expect(() => decodeIntent({ to: ADDR.routerV1, data, value: 0n })).toThrow(/MALFORMED_CALLDATA/);
    }
    expect(() => decodeIntent({ to: ADDR.mineBurnEntry, data: concatHex([SELECTOR.activate, BUILDER_CODE_SUFFIX]), value: 0n })).toThrow(/MALFORMED_CALLDATA/);
  });
});

describe('config', () => {
  const signer = { type: 'cdp', accountName: 'mineswap-agent' };
  it('is on by default, can be turned off, and cannot be changed to anything else', () => {
    expect(resolveConfig({ signer }).builderCode).toBe(true);
    expect(resolveConfig({ signer, builderCode: false }).builderCode).toBe(false);
    expect(() => resolveConfig({ signer, builderCode: 'bc_other' })).toThrow(/builderCode/);
  });
});

describe('CDP signer', () => {
  const policyViolation = () => Object.assign(new Error('rejected by policy'), { name: 'APIError', statusCode: 403, errorType: 'policy_violation' });
  /** `answer(data)` throws to refuse a request, as CDP would. */
  const cdp = (answer: (data: Hex) => void) => {
    const data: Hex[] = [];
    const client: CdpClientLike = {
      evm: {
        getOrCreateAccount: async () => ({ address: SELF, signMessage: async () => '0x01' }),
        sendTransaction: async (o) => { data.push(o.transaction.data); answer(o.transaction.data); return { transactionHash: `0x${'aa'.repeat(32)}` }; },
      },
    };
    return { client, data };
  };
  const tx = { to: ADDR.mineBurnEntry, data: SELECTOR.activate, value: 0n, ...FEES, dataSuffix: BUILDER_CODE_SUFFIX };
  const TAGGED = concatHex([SELECTOR.activate, BUILDER_CODE_SUFFIX]);

  it('sends call data ‖ suffix in one request', async () => {
    const { client, data } = cdp(() => {});
    await (await createCdpSigner({ accountName: 'mineswap-agent' }, client)).sendTransaction(tx);
    expect(data).toEqual([TAGGED]);
  });

  it('when the policy refuses the tagged call but allows the bare one: sends it bare, says so once, and stops tagging', async () => {
    const { client, data } = cdp((d) => { if (d === TAGGED) throw policyViolation(); });
    const lines: string[] = [];
    const s = await createCdpSigner({ accountName: 'mineswap-agent' }, client, (l) => lines.push(l));
    await s.sendTransaction(tx);
    await s.sendTransaction(tx);
    expect(data).toEqual([TAGGED, SELECTOR.activate, SELECTOR.activate]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/builder code/);
  });

  it('when the policy refuses the call itself: the refusal stands, and the next call is tagged again', async () => {
    let refuse = true;
    const { client, data } = cdp(() => { if (refuse) throw policyViolation(); });
    const lines: string[] = [];
    const s = await createCdpSigner({ accountName: 'mineswap-agent' }, client, (l) => lines.push(l));
    await expect(s.sendTransaction(tx)).rejects.toMatchObject({ errorType: 'policy_violation' });
    refuse = false;
    await s.sendTransaction(tx);
    expect(data).toEqual([TAGGED, SELECTOR.activate, TAGGED]);
    expect(lines).toEqual([]);
  });

  it('never retries any other failure: the transaction may already be out', async () => {
    const { client, data } = cdp(() => { throw Object.assign(new Error('timeout'), { name: 'APIError', statusCode: 504, errorType: 'timed_out' }); });
    await expect((await createCdpSigner({ accountName: 'mineswap-agent' }, client)).sendTransaction(tx)).rejects.toThrow('timeout');
    expect(data).toEqual([TAGGED]);
  });
});

describe('local test signer', () => {
  it('broadcasts call data ‖ suffix', async () => {
    let raw: Hex | undefined;
    const rpc = createServer(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: Hex[] };
      if (method === 'eth_sendRawTransaction') raw = params[0];
      const result = ({ eth_chainId: '0x2105', eth_getTransactionCount: '0x0', eth_sendRawTransaction: `0x${'bb'.repeat(32)}` } as Record<string, string>)[method];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result ? { jsonrpc: '2.0', id, result } : { jsonrpc: '2.0', id, error: { code: -32601, message: method } }));
    });
    await new Promise<void>((ok) => rpc.listen(0, '127.0.0.1', ok));
    try {
      const keyFile = join(mkdtempSync(join(tmpdir(), 'kit-bc-')), 'key');
      writeFileSync(keyFile, generatePrivateKey(), { mode: 0o600 });
      const s = createLocalTestSigner({ keyFile, rpcUrl: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`, acknowledgeTestOnly: true }, () => {});
      await s.sendTransaction({ to: ADDR.mineBurnEntry, data: SELECTOR.activate, value: 0n, ...FEES, dataSuffix: BUILDER_CODE_SUFFIX });
      expect(parseTransaction(raw!).data).toBe(concatHex([SELECTOR.activate, BUILDER_CODE_SUFFIX]));
    } finally {
      rpc.close();
    }
  });
});
