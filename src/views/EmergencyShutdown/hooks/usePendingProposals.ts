import { useQueries } from "@tanstack/react-query";
import { useChainId } from "wagmi";
import { readContract } from "wagmi/actions";
import { parseAbi, type Address } from "viem";
import {
  EMERGENCY_ADDRESSES,
  EMERGENCY_COMPONENTS,
  CHAIN_ID_TO_NAME,
  type ChainId,
  type EmergencyCall,
  type MultisigOwner,
} from "@/generated/emergency";
import { config } from "@/config/wagmi";
import { getQueuedCalls, getShutdownCalls } from "../utils/queuedCalls.ts";
import { createSafeApiKit, getSafeAppUrl } from "../utils/safeTransaction.ts";

const SAFE_ABI = parseAbi(["function nonce() view returns (uint256)"]);
const NONCE_TIMEOUT_MS = 5_000;
const MULTISIGS: MultisigOwner[] = ["emergency", "dao"];

export const safeQueueKey = (chainId: ChainId) => ["safe-queue", chainId];

export interface PendingProposal {
  nonce: number;
  confirmations: number;
  threshold: number;
  safeAppUrl: string;
  /** It repeats a call that is already in effect. Some contracts then revert the whole proposal. */
  mayFail: boolean;
}

/** What a new proposal to a Safe competes with. */
export type SafeQueue =
  | { status: "loading" }
  | { status: "failed" }
  | {
      status: "ready";
      /** The next nonce that the Safe executes. */
      nonce: number;
      /** Number of queued transactions with that nonce. Only one of them can execute. */
      conflicts: number;
      /** Names of the components that those transactions shut down. */
      conflictingShutdowns: string[];
    };

/**
 * Reads the nonce on-chain, because a new proposal takes it from there and the
 * Safe API can lag behind. The timeout is for rate-limited RPCs, which can tell
 * the client to wait for minutes.
 */
async function readNonce(safe: Address, chainId: ChainId): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const nonce = await Promise.race([
      readContract(config, { address: safe, abi: SAFE_ABI, functionName: "nonce", chainId }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The nonce read timed out")), NONCE_TIMEOUT_MS);
      }),
    ]);
    return Number(nonce);
  } catch {
    return Number((await createSafeApiKit(chainId).getSafeInfo(safe)).nonce);
  } finally {
    clearTimeout(timer);
  }
}

async function readQueue(safe: Address, chainId: ChainId) {
  const nonce = await readNonce(safe, chainId);
  const { results } = await createSafeApiKit(chainId).getPendingTransactions(safe, {
    currentNonce: nonce,
    // The first page then holds the transactions that can execute first.
    ordering: "nonce",
  });
  return {
    nonce,
    transactions: results.map((tx) => ({
      nonce: Number(tx.nonce),
      confirmations: tx.confirmations?.length ?? 0,
      threshold: tx.confirmationsRequired ?? 0,
      safeAppUrl: getSafeAppUrl(chainId, safe, tx.safeTxHash),
      calls: getQueuedCalls(tx),
    })),
  };
}

/**
 * Reads the transaction queues of both Safes and finds the shutdown proposals
 * in them. A proposal belongs to a component if it holds every call that the
 * component still needs.
 */
export function usePendingProposals({
  remainingCalls,
  completedCalls,
}: {
  remainingCalls: Record<string, readonly EmergencyCall[]>;
  completedCalls: Record<string, readonly EmergencyCall[]>;
}): {
  pendingProposals: Record<string, PendingProposal>;
  queues: Partial<Record<MultisigOwner, SafeQueue>>;
  /** Reads the queues again. */
  refresh: () => void;
} {
  const chainId = useChainId() as ChainId;
  const chainName = CHAIN_ID_TO_NAME[chainId];
  const multisigs = EMERGENCY_ADDRESSES[chainId]?.multisigs;
  const safes = MULTISIGS.flatMap((owner) => {
    const address = multisigs?.[owner];
    return address ? [{ owner, address }] : [];
  });

  const queries = useQueries({
    queries: safes.map(({ address }) => ({
      queryKey: [...safeQueueKey(chainId), address],
      queryFn: () => readQueue(address, chainId),
      staleTime: 30_000,
      refetchInterval: 60_000,
      retry: 1,
    })),
  });

  const pendingProposals: Record<string, PendingProposal> = {};
  const queues: Partial<Record<MultisigOwner, SafeQueue>> = {};

  safes.forEach(({ owner }, i) => {
    const { data, isError } = queries[i];
    if (!data) {
      queues[owner] = { status: isError ? "failed" : "loading" };
      return;
    }

    const conflictingShutdowns: string[] = [];
    if (data.transactions.length > 0) {
      const components = EMERGENCY_COMPONENTS.filter(
        (c) => c.owner === owner && c.availableOn.includes(chainName),
      );
      // Of all components, because one reverting call takes the whole batch down.
      const completed = components.flatMap(
        (c) => getShutdownCalls({ ...c, calls: completedCalls[c.id] ?? [] }, chainId) ?? [],
      );
      const transactions = data.transactions.map((tx) => ({
        ...tx,
        mayFail: completed.some((call) => tx.calls.has(call)),
      }));

      for (const component of components) {
        const calls = getShutdownCalls(
          { ...component, calls: remainingCalls[component.id] ?? component.calls },
          chainId,
        );
        if (!calls?.length) continue;

        const proposals = transactions.filter((tx) => calls.every((call) => tx.calls.has(call)));
        if (proposals.length === 0) continue;
        pendingProposals[component.id] = proposals.find((tx) => !tx.mayFail) ?? proposals[0];
        if (proposals.some((tx) => tx.nonce === data.nonce)) {
          conflictingShutdowns.push(component.name);
        }
      }
    }

    queues[owner] = {
      status: "ready",
      nonce: data.nonce,
      conflicts: data.transactions.filter((tx) => tx.nonce === data.nonce).length,
      conflictingShutdowns,
    };
  });

  return {
    pendingProposals,
    queues,
    refresh: () => {
      for (const query of queries) query.refetch();
    },
  };
}
