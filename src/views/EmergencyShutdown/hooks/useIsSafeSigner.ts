import { useQueries } from "@tanstack/react-query";
import { useAccount, useChainId } from "wagmi";
import { readContract } from "wagmi/actions";
import { BaseError, ContractFunctionZeroDataError, parseAbi, type Address } from "viem";
import { EMERGENCY_ADDRESSES, type ChainId, type MultisigOwner } from "@/generated/emergency";
import { config } from "@/config/wagmi";
import { createSafeApiKit } from "../utils/safeTransaction.ts";

const SAFE_ABI = parseAbi(["function getOwners() view returns (address[])"]);
const READ_TIMEOUT_MS = 10_000;
const MULTISIGS: MultisigOwner[] = ["emergency", "dao"];

interface SafeSignerResult {
  isEmergencySigner: boolean;
  isDaoSigner: boolean;
  /** Safes whose owners could not be read, so the wallet may still be a signer. */
  uncheckedSafes: MultisigOwner[];
  isLoading: boolean;
  /** Reads the owners of the unchecked Safes again. */
  retry: () => void;
}

async function readOwnersOnChain(safe: Address, chainId: ChainId): Promise<readonly string[]> {
  try {
    return await readContract(config, {
      address: safe,
      abi: SAFE_ABI,
      functionName: "getOwners",
      chainId,
    });
  } catch (e) {
    // The address has no contract on this chain, so it has no signers.
    if (e instanceof BaseError && e.walk((c) => c instanceof ContractFunctionZeroDataError)) {
      return [];
    }
    throw e;
  }
}

async function readOwnersFromSafeApi(safe: Address, chainId: ChainId): Promise<readonly string[]> {
  const { owners } = await createSafeApiKit(chainId).getSafeInfo(safe);
  return owners;
}

/**
 * Either source is enough, so an outage of one does not lock signers out. The
 * timeout is for rate-limited RPCs, which can tell the client to wait for minutes.
 */
function readOwners(safe: Address, chainId: ChainId): Promise<readonly string[]> {
  const onChain = readOwnersOnChain(safe, chainId);
  // A faulty RPC can also return no data, so "no contract" counts only if the Safe API has no answer.
  const onChainOwners = onChain.then((owners) => {
    if (owners.length === 0) throw new Error("No Safe contract found");
    return owners;
  });
  return Promise.race([
    Promise.any([onChainOwners, readOwnersFromSafeApi(safe, chainId)]).catch(() => onChain),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("The signer check timed out")), READ_TIMEOUT_MS);
    }),
  ]);
}

export function useIsSafeSigner(): SafeSignerResult {
  const { address } = useAccount();
  const chainId = useChainId() as ChainId;
  const multisigs = EMERGENCY_ADDRESSES[chainId]?.multisigs;

  const queries = useQueries({
    queries: MULTISIGS.map((owner) => {
      const safe = multisigs?.[owner];
      return {
        queryKey: ["safe-owners", chainId, safe],
        queryFn: () => readOwners(safe!, chainId),
        enabled: !!address && !!safe,
        staleTime: Infinity,
        retry: false,
        // By default, an offline query pauses instead of failing, which looks like "not a signer".
        networkMode: "always" as const,
        refetchOnReconnect: true,
      };
    }),
  });

  const isSigner = (owner: MultisigOwner) =>
    !!address &&
    !!queries[MULTISIGS.indexOf(owner)].data?.some(
      (o) => o.toLowerCase() === address.toLowerCase(),
    );

  return {
    isEmergencySigner: isSigner("emergency"),
    isDaoSigner: isSigner("dao"),
    uncheckedSafes: MULTISIGS.filter((_, i) => queries[i].isError),
    isLoading: queries.some((q) => q.isLoading),
    retry: () => {
      for (const query of queries) if (query.isError) query.refetch();
    },
  };
}
