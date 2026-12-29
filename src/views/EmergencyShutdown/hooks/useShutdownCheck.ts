import { useCallback, useEffect, useRef, useState } from "react";
import type { ChainId, EmergencyComponent } from "@/generated/emergency";
import { checkShutdowns, type ShutdownWarning } from "../utils";

/**
 * Runs the pre-signing check for a dialog and holds its warnings. A reset or a
 * network change cancels a running check, so its result can no longer start a
 * submission.
 */
export function useShutdownCheck(chainId: ChainId) {
  const [warnings, setWarnings] = useState<ShutdownWarning[]>([]);
  const [isChecking, setIsChecking] = useState(false);
  const runId = useRef(0);

  const resetCheck = useCallback(() => {
    runId.current++;
    setWarnings([]);
    setIsChecking(false);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: chainId is the trigger
  useEffect(() => resetCheck, [chainId, resetCheck]);

  /** Resolves to `true` only if the check found nothing and was not cancelled. */
  const runCheck = async (components: EmergencyComponent[]): Promise<boolean> => {
    const id = ++runId.current;
    setWarnings([]);
    setIsChecking(true);
    const found = await checkShutdowns(components, chainId);
    if (id !== runId.current) return false;
    setWarnings(found);
    setIsChecking(false);
    return found.length === 0;
  };

  return { warnings, isChecking, runCheck, resetCheck };
}
