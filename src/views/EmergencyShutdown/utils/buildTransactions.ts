import { encodeFunctionData, type Abi } from "viem";
import { readContract } from "wagmi/actions";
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
  ccipLockReleasePoolAbi,
  heartAbi,
  emissionManagerAbi,
  bondManagerAbi,
} from "@/generated/emergency";
import { config } from "@/config/wagmi";

const ABI_MAP: Record<string, Abi> = {
  emergency: emergencyAbi as Abi,
  cooler_v2: coolerV2Abi as Abi,
  heart: heartAbi as Abi,
  emission_manager: emissionManagerAbi as Abi,
  cross_chain_bridge: crossChainBridgeAbi as Abi,
  periphery_enabler: peripheryEnablerAbi as Abi,
  reserve_migrator: reserveMigratorAbi as Abi,
  yield_repurchase_facility: yieldRepurchaseFacilityAbi as Abi,
  ccip_lock_release_pool: ccipLockReleasePoolAbi as Abi,
  bond_manager: bondManagerAbi as Abi,
};

function resolveContractAddress(contractKey: string, chainId: ChainId): `0x${string}` {
  const addresses = EMERGENCY_ADDRESSES[chainId];
  if (!addresses) throw new Error(`No addresses for chain ${chainId}`);

  const contractName = contractKey.split(".").pop()!;
  const address = addresses.contracts[contractName];
  if (!address) throw new Error(`Contract ${contractName} not found on chain ${chainId}`);
  return address;
}

const erc20BalanceOfAbi = [
  {
    inputs: [{ name: "account", type: "address" }],
    name: "balanceOf",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

/**
 * Resolve a dynamic arg value at runtime.
 *
 * - `pool_balance`: reads the OHM balance of the token pool contract
 * - `external.tokens.*`: resolves a comma-separated list to token addresses
 * - Static values pass through as-is
 */
async function resolveDynamicArg(
  arg: EmergencyCallArg,
  contractAddress: `0x${string}`,
  chainId: ChainId,
): Promise<unknown> {
  if (arg.value !== "dynamic" || !arg.envKey) {
    // Static value
    if (arg.type === "bytes" && arg.value === "") return "0x";
    if (arg.type === "bool") return Boolean(arg.value);
    return arg.value;
  }

  const addresses = EMERGENCY_ADDRESSES[chainId];
  if (!addresses) throw new Error(`No addresses for chain ${chainId}`);

  // pool_balance: read OHM.balanceOf(tokenPoolContract)
  if (arg.envKey === "pool_balance") {
    const ohmAddress = addresses.contracts["OHM"];
    if (!ohmAddress) throw new Error(`OHM contract not found on chain ${chainId}`);

    const balance = await readContract(config, {
      address: ohmAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [contractAddress],
      chainId,
    });
    return balance;
  }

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
export async function buildTransactions(
  components: EmergencyComponent[],
  chainId: ChainId,
): Promise<MetaTransactionData[]> {
  const transactions: MetaTransactionData[] = [];

  for (const component of components) {
    for (const call of component.calls) {
      const abiKey = call.function === "withdrawLiquidity" ? "ccip_lock_release_pool" : call.abi;
      const abi = ABI_MAP[abiKey];
      if (!abi) throw new Error(`Unknown ABI key: ${abiKey}`);

      const contractAddress = resolveContractAddress(call.contractKey, chainId);

      const args = await Promise.all(
        call.args.map((arg: EmergencyCallArg) => resolveDynamicArg(arg, contractAddress, chainId)),
      );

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
