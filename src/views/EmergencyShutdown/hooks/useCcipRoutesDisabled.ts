import { useReadContracts } from "wagmi";
import { parseAbi } from "viem";
import { EMERGENCY_ADDRESSES, type ChainId } from "@/generated/emergency";

/** Not in the generated ABIs, which only have the functions of the upstream emergency config. */
const CCIP_ABI = parseAbi([
  "function getSupportedChains() view returns (uint64[])",
  "function isChainDisabled(uint64 chainSelector) view returns (bool)",
]);

const QUERY_OPTIONS = { refetchInterval: 30_000, staleTime: 10_000 };

/**
 * Tells if `CCIPTokenPoolConfig.disableAllChains` is in effect on a chain. The
 * contract has no single read for it, so this checks every route of the pool.
 */
export function useCcipRoutesDisabled(chainId: ChainId): {
  /** `undefined` if the chain has no such contract, or the routes could not be read. */
  routesDisabled: boolean | undefined;
  isLoading: boolean;
} {
  const { CCIPTokenPoolConfig: config, CCIPLockReleaseTokenPool: pool } =
    EMERGENCY_ADDRESSES[chainId]?.contracts ?? {};

  const { data: routeList, isLoading: isListLoading } = useReadContracts({
    contracts:
      config && pool
        ? [{ address: pool, abi: CCIP_ABI, functionName: "getSupportedChains", chainId } as const]
        : [],
    query: QUERY_OPTIONS,
  });
  const routes = routeList?.[0]?.status === "success" ? routeList[0].result : undefined;

  const { data: results, isLoading: areRoutesLoading } = useReadContracts({
    contracts: (routes ?? []).map(
      (route) =>
        ({
          address: config,
          abi: CCIP_ABI,
          functionName: "isChainDisabled",
          args: [route],
          chainId,
        }) as const,
    ),
    query: QUERY_OPTIONS,
  });

  let routesDisabled: boolean | undefined;
  if (routes) {
    const states = routes.map((_, i) => {
      const result = results?.[i];
      return result?.status === "success" ? result.result : undefined;
    });
    // One open route is enough to know. Without routes there is nothing to disable, and
    // `disableAllChains` reverts.
    if (states.includes(false)) routesDisabled = false;
    else if (!states.includes(undefined)) routesDisabled = true;
  }

  return { routesDisabled, isLoading: isListLoading || areRoutesLoading };
}
