import type { Address, Hex } from 'viem';

/** The fee terms the kit decided (and capped) itself; a signer must send exactly these. */
export interface TxFees {
  readonly gas: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

/**
 * A raw signer: it signs whatever it is handed. It is NEVER exported from the package index and
 * never handed to a tool. The only object that holds one is `GuardedWallet` (src/guard/wallet.ts),
 * which runs every transaction and message through the guard first.
 */
export interface RawSigner {
  readonly kind: 'cdp' | 'local-test';
  readonly address: Address;
  signMessage(message: string): Promise<Hex>;
  /**
   * `data` is the call the guard authorized. `dataSuffix` is the kit's compiled-in builder code
   * (src/attribution.ts), or absent when the operator turned it off: the signer sends data ‖ suffix.
   */
  sendTransaction(tx: { to: Address; data: Hex; value: bigint; dataSuffix?: Hex } & TxFees): Promise<Hex>;
}
