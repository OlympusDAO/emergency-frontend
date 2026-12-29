import { encodeFunctionData, type Abi } from "viem";
import type { MetaTransactionData } from "@safe-global/types-kit";
import {
  EMERGENCY_ADDRESSES,
  type ChainId,
  type EmergencyComponent,
  type EmergencyCallArg,
  emergencyAbi,
  coolerV2Abi,
  crossChainBridgeAbi,
  peripheryEnablerAbi,
  reserveMigratorAbi,
  yieldRepurchaseFacilityAbi,
  heartAbi,
  emissionManagerAbi,
  bondManagerAbi,
  ccipTokenPoolConfigAbi,
} from "@/generated/emergency";

const ABI_MAP: Record<string, Abi> = {
  emergency: emergencyAbi as Abi,
  cooler_v2: coolerV2Abi as Abi,
  heart: heartAbi as Abi,
  emission_manager: emissionManagerAbi as Abi,
  cross_chain_bridge: crossChainBridgeAbi as Abi,
  periphery_enabler: peripheryEnablerAbi as Abi,
  reserve_migrator: reserveMigratorAbi as Abi,
  yield_repurchase_facility: yieldRepurchaseFacilityAbi as Abi,
  bond_manager: bondManagerAbi as Abi,
  ccip_token_pool_config: ccipTokenPoolConfigAbi as Abi,
};

function resolveContractAddress(contractKey: string, chainId: ChainId): `0x${string}` {
  const addresses = EMERGENCY_ADDRESSES[chainId];
  if (!addresses) throw new Error(`No addresses for chain ${chainId}`);

  const contractName = contractKey.split(".").pop()!;
  const address = addresses.contracts[contractName];
  if (!address) throw new Error(`Contract ${contractName} not found on chain ${chainId}`);
  return address;
}

/**
 * Resolve a dynamic arg value at runtime.
 *
 * - `external.tokens.*`: resolves a comma-separated list to token addresses
 * - Static values pass through as-is
 */
function resolveDynamicArg(arg: EmergencyCallArg, chainId: ChainId): unknown {
  if (arg.value !== "dynamic" || !arg.envKey) {
    // Static value
    if (arg.type === "bytes" && arg.value === "") return "0x";
    if (arg.type === "bool") return Boolean(arg.value);
    return arg.value;
  }

  const addresses = EMERGENCY_ADDRESSES[chainId];
  if (!addresses) throw new Error(`No addresses for chain ${chainId}`);

  // external.tokens.X,external.tokens.Y → resolve token addresses from the generated addresses
  if (arg.envKey.startsWith("external.tokens.")) {
    return arg.envKey.split(",").map((key) => {
      const token = addresses.tokens[key.replace("external.tokens.", "")];
      if (!token) throw new Error(`No address for ${key} on chain ${chainId}`);
      return token;
    });
  }

  throw new Error(`Unknown dynamic envKey: ${arg.envKey}`);
}

/**
 * Build MetaTransactionData[] for a list of components.
 * All components must target the same Safe.
 */
export function buildTransactions(
  components: EmergencyComponent[],
  chainId: ChainId,
): MetaTransactionData[] {
  const transactions: MetaTransactionData[] = [];

  for (const component of components) {
    for (const call of component.calls) {
      const abi = ABI_MAP[call.abi];
      if (!abi) throw new Error(`Unknown ABI key: ${call.abi}`);

      const contractAddress = resolveContractAddress(call.contractKey, chainId);

      const args = call.args.map((arg) => resolveDynamicArg(arg, chainId));

      const data = encodeFunctionData({
        abi,
        functionName: call.function,
        args: args.length > 0 ? args : undefined,
      });

      transactions.push({
        to: contractAddress,
        data,
        value: "0",
      });
    }
  }

  return transactions;
}
