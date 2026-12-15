/**
 * MineSwap's Base builder code (ERC-8021). Every transaction the kit sends ends with it, so Base can
 * see that the transaction came through MineSwap (README, "The MineSwap builder code").
 *
 * It is compiled in, like the pins: no server response, tool argument, prompt or config value can
 * change these bytes. The config can only turn them off (`builderCode: false`). GuardedWallet adds
 * them after `authorizeTransaction` has approved the exact call, so the guard never has to accept
 * trailing data. The EVM ignores bytes after a call's arguments: the call does exactly the same thing.
 */
import type { Hex } from 'viem';

export const BUILDER_CODE = 'bc_nhzfvm8n';

/**
 * ERC-8021 schema 0, read backwards from the end of the call data: the code in ASCII, its length
 * (0x0b), the schema id (0x00), then the 16-byte marker. 29 bytes, under 500 gas.
 */
export const BUILDER_CODE_SUFFIX: Hex = '0x62635f6e687a66766d386e0b0080218021802180218021802180218021';
