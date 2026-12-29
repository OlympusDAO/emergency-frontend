import { useReadContracts } from "wagmi";
import {
  EMERGENCY_ADDRESSES,
  EMERGENCY_COMPONENTS,
  CHAIN_ID_TO_NAME,
  type ChainId,
  type ChainName,
  type EmergencyCall,
  type EmergencyComponent,
  emergencyAbi,
  coolerV2Abi,
  crossChainBridgeAbi,
  reserveMigratorAbi,
  yieldRepurchaseFacilityAbi,
  peripheryEnablerAbi,
  mintrAbi,
  trsryAbi,
} from "@/generated/emergency";
import type { Abi } from "viem";
import { useCcipRoutesDisabled } from "./useCcipRoutesDisabled.ts";

/** `partial`: some of the component's calls are already in effect, but not all. */
export type ComponentStatus = "active" | "partial" | "disabled" | "unknown";

interface StatusCheckConfig {
  abi: Abi;
  functionName: string;
  /** If true, the returned boolean `true` means shutdown */
  trueIsShutdown: boolean;
}

const ABI_MAP: Record<string, Abi> = {
  periphery_enabler: peripheryEnablerAbi as Abi,
  cooler_v2: coolerV2Abi as Abi,
  cross_chain_bridge: crossChainBridgeAbi as Abi,
  reserve_migrator: reserveMigratorAbi as Abi,
  yield_repurchase_facility: yieldRepurchaseFacilityAbi as Abi,
  emergency: emergencyAbi as Abi,
  mintr: mintrAbi as Abi,
  trsry: trsryAbi as Abi,
};

/**
 * Maps a call to the default status-check function and its interpretation.
 * Used when a component does not specify an explicit `statusCheck`.
 */
function getDefaultStatusCheck(call: EmergencyCall): StatusCheckConfig | null {
  switch (call.abi) {
    case "periphery_enabler":
      return {
        abi: peripheryEnablerAbi as Abi,
        functionName: "isEnabled",
        trueIsShutdown: false, // true = active, false = shutdown
      };
    case "cooler_v2":
      return {
        abi: coolerV2Abi as Abi,
        functionName:
          call.function === "setLiquidationsPaused" ? "liquidationsPaused" : "borrowsPaused",
        trueIsShutdown: true, // true = paused = shutdown
      };
    case "cross_chain_bridge":
      return {
        abi: crossChainBridgeAbi as Abi,
        functionName: "bridgeActive",
        trueIsShutdown: false, // false = shutdown
      };
    case "reserve_migrator":
      return {
        abi: reserveMigratorAbi as Abi,
        functionName: "locallyActive",
        trueIsShutdown: false, // false = shutdown
      };
    case "yield_repurchase_facility":
      return {
        abi: yieldRepurchaseFacilityAbi as Abi,
        functionName: "isShutdown",
        trueIsShutdown: true, // true = shutdown
      };
    case "emergency":
      return {
        abi: emergencyAbi as Abi,
        functionName: "isActive",
        trueIsShutdown: false, // false = shutdown
      };
    default:
      return null;
  }
}

/**
 * Resolves the on-chain read that tells if a call is already in effect.
 * Uses the component's `statusCheck` when present, otherwise the default check
 * for the ABI key of the call, on the contract that the call targets.
 */
function resolveStatusCheck(
  component: EmergencyComponent,
  call: EmergencyCall,
  chainId: ChainId,
): (StatusCheckConfig & { address: `0x${string}` }) | null {
  const { statusCheck } = component;
  const contractName = (statusCheck ?? call).contractKey.split(".").pop()!;
  const address = EMERGENCY_ADDRESSES[chainId]?.contracts[contractName];
  if (!address) return null;

  if (statusCheck) {
    const abi = ABI_MAP[statusCheck.abi];
    return abi ? { ...statusCheck, abi, address } : null;
  }

  const check = getDefaultStatusCheck(call);
  return check && { ...check, address };
}

/** `disableAllChains` has no single status read, so `useCcipRoutesDisabled` checks it. */
const usesRouteStatus = ({ statusCheck }: EmergencyComponent, call: EmergencyCall) =>
  !statusCheck && call.abi === "ccip_token_pool_config" && call.function === "disableAllChains";

export function useComponentStatus(chainId: ChainId): {
  statuses: Record<string, ComponentStatus>;
  /** The calls that still need to run. Leaves out those already in effect if the status is `partial`. */
  remainingCalls: Record<string, readonly EmergencyCall[]>;
  /** The calls that are confirmed in effect. */
  completedCalls: Record<string, readonly EmergencyCall[]>;
  /** Per component, so slow CCIP route reads do not hide the status of the others. */
  loading: Record<string, boolean>;
} {
  const chainName: ChainName | undefined = CHAIN_ID_TO_NAME[chainId];
  const chainComponents = EMERGENCY_COMPONENTS.filter(
    (c) => chainName && c.availableOn.includes(chainName),
  );

  const checks = chainComponents.flatMap((component) =>
    component.calls.flatMap((call) => {
      const check = resolveStatusCheck(component, call, chainId);
      return check ? [{ call, check }] : [];
    }),
  );

  const { routesDisabled, isLoading: areRoutesLoading } = useCcipRoutesDisabled(chainId);
  const { data, isLoading: areChecksLoading } = useReadContracts({
    contracts: checks.map(({ check }) => ({
      address: check.address,
      abi: check.abi,
      functionName: check.functionName,
      chainId,
    })),
    query: {
      refetchInterval: 30_000,
      staleTime: 10_000,
    },
  });

  // A call without an entry has no check, or its read failed.
  const isShutdown = new Map<EmergencyCall, boolean>();
  checks.forEach(({ call, check }, i) => {
    const result = data?.[i];
    if (result?.status === "success") {
      isShutdown.set(call, result.result === check.trueIsShutdown);
    }
  });
  if (routesDisabled !== undefined) {
    for (const component of chainComponents) {
      for (const call of component.calls) {
        if (usesRouteStatus(component, call)) isShutdown.set(call, routesDisabled);
      }
    }
  }

  const statuses: Record<string, ComponentStatus> = {};
  const remainingCalls: Record<string, readonly EmergencyCall[]> = {};
  const completedCalls: Record<string, readonly EmergencyCall[]> = {};
  const loading: Record<string, boolean> = {};

  for (const component of chainComponents) {
    const { id, calls } = component;
    const remaining = calls.filter((call) => !isShutdown.get(call));
    const isPartial = remaining.length > 0 && remaining.length < calls.length;

    remainingCalls[id] = isPartial ? remaining : calls;
    completedCalls[id] = calls.filter((call) => isShutdown.get(call));
    if (isPartial) statuses[id] = "partial";
    else if (remaining.length === 0) statuses[id] = "disabled";
    else statuses[id] = calls.some((call) => isShutdown.has(call)) ? "active" : "unknown";
    loading[id] =
      areChecksLoading ||
      (areRoutesLoading && calls.some((call) => usesRouteStatus(component, call)));
  }

  return { statuses, remainingCalls, completedCalls, loading };
}
