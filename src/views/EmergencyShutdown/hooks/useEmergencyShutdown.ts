import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useAccount, useChainId } from "wagmi";
import type { Address } from "viem";
import type { MetaTransactionData } from "@safe-global/types-kit";
import Safe from "@safe-global/protocol-kit";
import {
  EMERGENCY_ADDRESSES,
  type ChainAddresses,
  type ChainId,
  type EmergencyComponent,
  type MultisigOwner,
} from "@/generated/emergency";
import { buildTransactions } from "../utils/buildTransactions.ts";
import { createSafeApiKit, getSafeAppUrl } from "../utils/safeTransaction.ts";

interface ShutdownResult {
  safeTxHash: string;
  safeAppUrl: string;
}

/** Outcome of the proposal submission to one Safe. */
export type BatchOutcome = {
  owner: MultisigOwner;
  components: EmergencyComponent[];
} & ({ status: "submitted"; result: ShutdownResult } | { status: "failed"; error: string });

/**
 * Propose a batch of transactions to a Safe.
 */
async function proposeSafeTransaction(
  transactions: MetaTransactionData[],
  safeAddress: `0x${string}`,
  senderAddress: Address,
  chainId: ChainId,
): Promise<ShutdownResult> {
  const provider = (window as any).ethereum;
  if (!provider)
    throw new Error(
      "No browser wallet found. Proposals can only be signed with a browser extension wallet.",
    );

  const protocolKit = await Safe.init({
    provider: provider as string,
    safeAddress,
  });

  const safeTransaction = await protocolKit.createTransaction({
    transactions,
  });

  const safeTxHash = await protocolKit.getTransactionHash(safeTransaction);

  const signedTransaction = await protocolKit.signTransaction(safeTransaction);

  const apiKit = createSafeApiKit(chainId);
  await apiKit.proposeTransaction({
    safeAddress,
    safeTransactionData: signedTransaction.data,
    safeTxHash,
    senderAddress,
    senderSignature: signedTransaction.getSignature(senderAddress)!.data,
  });

  const safeAppUrl = getSafeAppUrl(chainId, safeAddress, safeTxHash);
  return { safeTxHash, safeAppUrl };
}

/**
 * Build the shutdown calls for a list of components and propose them to the
 * Safe of their owner.
 */
async function proposeShutdown(
  owner: MultisigOwner,
  components: EmergencyComponent[],
  senderAddress: Address,
  { chainId, multisigs }: ChainAddresses,
): Promise<ShutdownResult> {
  const safeAddress = multisigs[owner];
  if (!safeAddress) throw new Error(`No ${owner} multisig address on chain ${chainId}`);

  const transactions = await buildTransactions(components, chainId);
  return proposeSafeTransaction(transactions, safeAddress, senderAddress, chainId);
}

export function useEmergencyShutdown() {
  const { address } = useAccount();
  const chainId = useChainId() as ChainId;
  const [lastResult, setLastResult] = useState<ShutdownResult | null>(null);

  const mutation = useMutation({
    mutationFn: async (component: EmergencyComponent): Promise<ShutdownResult> => {
      if (!address) throw new Error("Wallet not connected");

      const addresses = EMERGENCY_ADDRESSES[chainId];
      if (!addresses) throw new Error(`No addresses for chain ${chainId}`);

      const result = await proposeShutdown(component.owner, [component], address, addresses);
      setLastResult(result);
      return result;
    },
  });

  const batchMutation = useMutation({
    mutationFn: async (
      grouped: Partial<Record<MultisigOwner, EmergencyComponent[]>>,
    ): Promise<BatchOutcome[]> => {
      if (!address) throw new Error("Wallet not connected");

      const addresses = EMERGENCY_ADDRESSES[chainId];
      if (!addresses) throw new Error(`No addresses for chain ${chainId}`);

      const entries = Object.entries(grouped) as [MultisigOwner, EmergencyComponent[]][];

      return Promise.all(
        entries.map(async ([owner, components]): Promise<BatchOutcome> => {
          try {
            const result = await proposeShutdown(owner, components, address, addresses);
            return { status: "submitted", owner, components, result };
          } catch (e) {
            return {
              status: "failed",
              owner,
              components,
              error: e instanceof Error ? e.message : String(e),
            };
          }
        }),
      );
    },
  });

  return {
    shutdown: mutation.mutateAsync,
    isPending: mutation.isPending,
    error: mutation.error,
    lastResult,
    reset: () => {
      mutation.reset();
      setLastResult(null);
    },
    shutdownBatch: batchMutation.mutateAsync,
    isBatchPending: batchMutation.isPending,
    batchError: batchMutation.error,
  };
}
