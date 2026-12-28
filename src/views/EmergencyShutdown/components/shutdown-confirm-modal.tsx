import { useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { EmergencyComponent, ChainId } from "@/generated/emergency";
import { CHAIN_ID_TO_NAME, EMERGENCY_ADDRESSES } from "@/generated/emergency";
import { IconExternalLink, IconCheck, IconX } from "@tabler/icons-react";
import { useLatest, useShutdownCheck, type SafeQueue } from "../hooks";
import { hasQueueConflict, QueueNotice, SubmittingNotice } from "./queue-notice.tsx";
import { ShutdownWarnings } from "./shutdown-warnings.tsx";

interface ShutdownConfirmModalProps {
  component: EmergencyComponent | null;
  chainId: ChainId;
  /** The queue of the Safe that owns the component. */
  queue?: SafeQueue;
  /** Another proposal to that Safe is being submitted. */
  isSafeBusy: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (
    component: EmergencyComponent,
    addToEnd: boolean,
  ) => Promise<{ safeTxHash: string; safeAppUrl: string }>;
  isPending: boolean;
}

export function ShutdownConfirmModal({
  component,
  chainId,
  queue,
  isSafeBusy,
  open,
  onOpenChange,
  onConfirm,
  isPending,
}: ShutdownConfirmModalProps) {
  const [result, setResult] = useState<{
    safeTxHash: string;
    safeAppUrl: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addToEnd, setAddToEnd] = useState(false);
  const { warnings, isChecking, runCheck, resetCheck } = useShutdownCheck(chainId);
  const latestQueue = useLatest(queue);
  const openId = useLatest(open ? component?.id : undefined);

  if (!component) return null;

  const addresses = EMERGENCY_ADDRESSES[chainId];
  const safeAddress =
    component.owner === "emergency" ? addresses?.multisigs.emergency : addresses?.multisigs.dao;

  const submit = async () => {
    resetCheck();
    // The dialog can be closed or show another component by the time this ends.
    const isStillOpen = () => openId.current === component.id;
    try {
      setError(null);
      const res = await onConfirm(component, addToEnd && hasQueueConflict(queue));
      if (isStillOpen()) setResult(res);
    } catch (e) {
      if (isStillOpen()) setError(e instanceof Error ? e.message : "Unknown error");
    }
  };

  const handleConfirm = async () => {
    setError(null);
    const sawConflict = hasQueueConflict(queue);
    if (!(await runCheck([component]))) return;
    // The signer has not seen a conflict that appeared during the check.
    if (!sawConflict && hasQueueConflict(latestQueue.current)) return;
    await submit();
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetCheck();
      setResult(null);
      setError(null);
      setAddToEnd(false);
    }
    onOpenChange(nextOpen);
  };

  // Success state
  if (result) {
    return (
      <AlertDialog open={open} onOpenChange={handleClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <IconCheck className="size-4 text-green-500" />
              Proposal Submitted
            </AlertDialogTitle>
            <AlertDialogDescription>
              The shutdown proposal for{" "}
              <span className="font-medium text-foreground">{component.name}</span> has been
              submitted to the Safe Transaction Service. The component is not shut down until the
              proposal has the required signatures and is executed.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-2 px-0">
            <div className="rounded-md bg-muted p-3 space-y-1">
              <p className="text-base font-semibold">Safe TX Hash</p>
              <p className="text-sm text-muted-foreground font-mono break-all">
                {result.safeTxHash}
              </p>
            </div>
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel size="lg">Close</AlertDialogCancel>
            <Button
              size="lg"
              className="bg-foreground text-background hover:bg-foreground/80"
              onClick={() => window.open(result.safeAppUrl, "_blank")}
            >
              <IconExternalLink className="size-3.5" />
              Open in Safe App
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  // Confirmation state
  return (
    <AlertDialog open={open} onOpenChange={handleClose}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <div className="flex items-start justify-between">
          <AlertDialogHeader className="flex-1">
            <AlertDialogTitle>Propose Emergency Shutdown</AlertDialogTitle>
            <AlertDialogDescription>
              You are about to propose an emergency shutdown for{" "}
              <span className="font-medium text-foreground">{component.name}</span>. This creates a
              Safe transaction. The component is not shut down until the transaction has the
              required signatures and is executed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => handleClose(false)}
            className="shrink-0 -mt-1 -mr-2"
          >
            <IconX className="size-4" />
          </Button>
        </div>

        <div className="space-y-3">
          <div className="rounded-md bg-muted p-3 space-y-2">
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Component</span>
              <span className="text-sm font-medium text-foreground">{component.name}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Network</span>
              <span className="text-sm font-medium text-foreground">
                {CHAIN_ID_TO_NAME[chainId]}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Owner</span>
              <Badge
                variant="outline"
                className={component.owner === "emergency" ? "text-destructive" : ""}
              >
                {component.owner === "emergency" ? "Emergency MS" : "DAO MS"}
              </Badge>
            </div>
            <div className="flex justify-between items-start">
              <span className="text-sm text-muted-foreground">Target Safe</span>
              <span className="text-xs font-mono break-all text-right max-w-[200px] text-foreground">
                {safeAddress ?? "N/A"}
              </span>
            </div>
          </div>

          <div>
            <p className="text-base font-semibold mb-1">Transaction Details</p>
            <div className="space-y-1">
              {component.calls.map((call) => (
                <div
                  key={`${call.contractKey}-${call.signature}`}
                  className="rounded-md bg-muted p-2 text-sm font-mono"
                >
                  {call.signature}
                </div>
              ))}
            </div>
          </div>

          {component.shutdownCriteria.length > 0 && (
            <div>
              <p className="text-base font-semibold mb-1">Shutdown Criteria</p>
              <ul className="text-sm text-muted-foreground list-disc list-inside space-y-0.5">
                {component.shutdownCriteria.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          {isSafeBusy && <SubmittingNotice owner={component.owner} />}
          <QueueNotice
            owner={component.owner}
            queue={queue}
            addToEnd={addToEnd}
            onAddToEndChange={setAddToEnd}
            disabled={isPending || isChecking}
          />

          <ShutdownWarnings warnings={warnings} />

          {error && (
            <div className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
              {error}
            </div>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending} size="lg">
            Cancel
          </AlertDialogCancel>
          <Button
            variant="destructive"
            size="lg"
            onClick={warnings.length > 0 ? submit : handleConfirm}
            disabled={isPending || isChecking}
          >
            {isPending
              ? "Submitting..."
              : isChecking
                ? "Checking..."
                : warnings.length > 0
                  ? "Submit Anyway"
                  : "Submit Shutdown Proposal"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
