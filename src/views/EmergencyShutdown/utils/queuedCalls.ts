import { toFunctionSelector } from "viem";
import { decodeMultiSendData } from "@safe-global/protocol-kit";
import type { ChainId, EmergencyComponent } from "@/generated/emergency";
import { buildTransactions } from "./buildTransactions.ts";

const MULTI_SEND_SELECTOR = toFunctionSelector("function multiSend(bytes)");
/** MultiSend and MultiSendCallOnly 1.1.1 to 1.5.0, from `@safe-global/safe-deployments`. */
const MULTI_SEND_CONTRACTS = new Set(
  [
    "0x8D29bE29923b68abfDD21e541b9374737B49cdAD",
    "0xA238CBeb142c10Ef7Ad8442C6D1f9E89e07e7761",
    "0x998739BFdAAdde7C933B942a68053933098f9EDa",
    "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526",
    "0x218543288004CD07832472D464648173c77D7eB7",
    "0x40A2aCCbd92BCA938b02010E17A5b8929b49130D",
    "0xA1dabEF33b3B82c7814B6D82A79e50F4AC44102B",
    "0x9641d764fc13c8B624c04430C7356C1C7C8102e2",
    "0xA83c336B20401Af773B6219BA5027174338D1836",
  ].map((address) => address.toLowerCase()),
);
/** `operation` of a plain call. The other value is a delegatecall. */
const CALL = 0;

/** Identifies a call by its target and full calldata, so different arguments do not match. */
const callKey = (to: string, data: string) => `${to}:${data}`.toLowerCase();

/** The calls that a queued Safe transaction makes, including those inside a batch. */
export function getQueuedCalls(tx: {
  to: string;
  data?: string | null;
  operation: number;
}): Set<string> {
  if (!tx.data) return new Set();
  if (tx.operation === CALL) return new Set([callKey(tx.to, tx.data)]);
  // Another contract can do anything in a delegatecall, whatever the calldata looks like.
  if (!MULTI_SEND_CONTRACTS.has(tx.to.toLowerCase())) return new Set();
  if (!tx.data.startsWith(MULTI_SEND_SELECTOR)) return new Set();

  try {
    return new Set(
      decodeMultiSendData(tx.data)
        .filter((call) => call.operation === CALL)
        .map((call) => callKey(call.to, call.data)),
    );
  } catch {
    // Not a valid batch, so it cannot be a shutdown proposal.
    return new Set();
  }
}

/** The calls that shut a component down, or `null` if they cannot be built on this chain. */
export function getShutdownCalls(component: EmergencyComponent, chainId: ChainId): string[] | null {
  try {
    return buildTransactions([component], chainId).map(({ to, data }) => callKey(to, data));
  } catch {
    return null;
  }
}
