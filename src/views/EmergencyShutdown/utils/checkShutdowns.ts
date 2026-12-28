import {
  BaseError,
  ExecutionRevertedError,
  decodeErrorResult,
  isHex,
  parseAbi,
  type Hex,
} from "viem";
import { call } from "wagmi/actions";
import { EMERGENCY_ADDRESSES, type ChainId, type EmergencyComponent } from "@/generated/emergency";
import { config } from "@/config/wagmi";
import { buildTransactions } from "./buildTransactions.ts";

const CHECK_TIMEOUT_MS = 10_000;

/** Custom errors that the shutdown targets use, plus the built-in `Error(string)`. */
const KNOWN_ERRORS = parseAbi([
  "error NotAuthorised()",
  "error Unauthorized(address)",
  "error OwnableUnauthorizedAccount(address)",
  "error ROLES_RequireRole(bytes32)",
  "error NotEnabled()",
]);

export interface ShutdownWarning {
  component: EmergencyComponent;
  /** `reverts`: the shutdown would fail now. `unchecked`: the check could not run. */
  kind: "reverts" | "unchecked";
  message: string;
}

/**
 * Returns the revert data of a failed `eth_call`, `null` if the call reverted
 * without data, or `undefined` if it failed for another reason, such as the network.
 */
function getRevertData(error: unknown): Hex | null | undefined {
  if (!(error instanceof BaseError)) return undefined;

  const withData = error.walk((e) => isHex((e as { data?: unknown }).data));
  if (withData) return (withData as unknown as { data: Hex }).data;
  return error.walk((e) => e instanceof ExecutionRevertedError) ? null : undefined;
}

function describeRevert(data: Hex | null, component: EmergencyComponent): string {
  const unauthorized = `the ${component.owner === "emergency" ? "Emergency" : "DAO"} MS is not authorized`;
  if (!data || data === "0x") return "the call reverts without a reason";

  try {
    const { errorName, args } = decodeErrorResult({ abi: KNOWN_ERRORS, data });
    // decodeErrorResult also decodes the built-in Error(string) and Panic(uint256), which are
    // not in the ABI type.
    const name: string = errorName;
    const reason = String(args?.[0]);
    if (name === "NotEnabled") return "the contract is already disabled";
    if (name === "Panic") return `the call reverts with Panic(${reason})`;
    if (name === "Error" && reason !== "UNAUTHORIZED") return `the call reverts with "${reason}"`;
    return unauthorized;
  } catch {
    return `the call reverts with error ${data.slice(0, 10)}`;
  }
}

/** `timeout` rejects when the time is up. It applies per call, so a slow call does not hide a revert. */
async function checkShutdown(
  component: EmergencyComponent,
  chainId: ChainId,
  timeout: Promise<never>,
): Promise<ShutdownWarning | null> {
  const safeAddress = EMERGENCY_ADDRESSES[chainId]?.multisigs[component.owner];
  if (!safeAddress) throw new Error(`No ${component.owner} multisig address on chain ${chainId}`);

  // One transaction per call, in the same order.
  const transactions = await Promise.race([buildTransactions([component], chainId), timeout]);
  const results = await Promise.allSettled(
    transactions.map(({ to, data }) =>
      Promise.race([
        call(config, { account: safeAddress, to: to as Hex, data: data as Hex, chainId }),
        timeout,
      ]),
    ),
  );

  const reverts: string[] = [];
  let networkError: unknown;
  results.forEach((result, i) => {
    if (result.status === "fulfilled") return;
    const data = getRevertData(result.reason);
    if (data === undefined) {
      networkError = result.reason;
      return;
    }
    const { contractKey, function: functionName } = component.calls[i];
    reverts.push(
      `${contractKey.split(".").pop()}.${functionName}: ${describeRevert(data, component)}`,
    );
  });

  if (reverts.length > 0) return { component, kind: "reverts", message: reverts.join("; ") };
  if (networkError) throw networkError;
  return null;
}

/**
 * Simulates the calls of each component from its owner Safe, against the
 * current chain state. Never throws: a check that cannot run gives an
 * `unchecked` warning, so an RPC outage does not block an emergency.
 */
export async function checkShutdowns(
  components: EmergencyComponent[],
  chainId: ChainId,
): Promise<ShutdownWarning[]> {
  const warnings = await Promise.all(
    components.map(async (component): Promise<ShutdownWarning | null> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The check timed out")), CHECK_TIMEOUT_MS);
      });
      try {
        return await checkShutdown(component, chainId, timeout);
      } catch (e) {
        const message =
          e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message : String(e);
        return { component, kind: "unchecked", message };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return warnings.filter((w) => w !== null);
}
