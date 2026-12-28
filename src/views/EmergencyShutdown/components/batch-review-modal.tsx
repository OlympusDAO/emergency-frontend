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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { IconAlertTriangle, IconExternalLink, IconCheck, IconX } from "@tabler/icons-react";
import type { EmergencyComponent, ChainId, MultisigOwner } from "@/generated/emergency";
import { CHAIN_ID_TO_NAME, EMERGENCY_ADDRESSES } from "@/generated/emergency";
import { useLatest, useShutdownCheck, type BatchOutcome } from "../hooks";
import { ShutdownWarnings } from "./shutdown-warnings.tsx";

interface BatchReviewModalProps {
  batchByOwner: Partial<Record<MultisigOwner, EmergencyComponent[]>>;
  chainId: ChainId;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: () => Promise<BatchOutcome[]>;
  onRemove: (...componentIds: string[]) => void;
  isPending: boolean;
}

export function BatchReviewModal({
  batchByOwner,
  chainId,
  open,
  onOpenChange,
  onSubmit,
  onRemove,
  isPending,
}: BatchReviewModalProps) {
  const [outcomes, setOutcomes] = useState<BatchOutcome[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { warnings, isChecking, runCheck, resetCheck } = useShutdownCheck(chainId);
  const isOpen = useLatest(open);

  const addresses = EMERGENCY_ADDRESSES[chainId];
  const allComponents = Object.values(batchByOwner).flat();
  const totalCalls = allComponents.reduce((sum, c) => sum + c.calls.length, 0);
  const ownerCount = Object.keys(batchByOwner).length;

  const failingIds = warnings.filter((w) => w.kind === "reverts").map((w) => w.component.id);

  const submit = async () => {
    resetCheck();
    try {
      setError(null);
      const res = await onSubmit();
      // If the dialog was closed, the next review must not start with this outcome.
      if (isOpen.current) setOutcomes(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    }
  };

  const handleSubmit = async () => {
    setError(null);
    if (await runCheck(allComponents)) await submit();
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetCheck();
      setOutcomes(null);
      setError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleRemoveFailing = () => {
    onRemove(...failingIds);
    resetCheck();
    if (failingIds.length === allComponents.length) handleClose(false);
  };

  // Outcome state
  if (outcomes) {
    const failedCount = outcomes.filter((o) => o.status === "failed").length;
    const submittedCount = outcomes.length - failedCount;

    let description = `${submittedCount} batch proposals have been submitted.`;
    if (failedCount > 0) {
      description = `${submittedCount} of ${outcomes.length} batch ${outcomes.length === 1 ? "proposal" : "proposals"} submitted. Failed components are still selected, so you can retry them.`;
    } else if (submittedCount === 1) {
      description = "1 batch proposal has been submitted.";
    }

    return (
      <AlertDialog open={open} onOpenChange={handleClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              {failedCount === 0 ? (
                <>
                  <IconCheck className="size-4 text-green-500" />
                  {submittedCount === 1 ? "Batch Proposal Submitted" : "Batch Proposals Submitted"}
                </>
              ) : (
                <>
                  <IconAlertTriangle className="size-4 text-destructive" />
                  {submittedCount > 0
                    ? "Batch Partially Submitted"
                    : `Batch ${failedCount === 1 ? "Proposal" : "Proposals"} Failed`}
                </>
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {description} No component is shut down until its proposal has the required signatures
              and is executed.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-3 max-h-[60vh] overflow-y-auto">
            {outcomes.map((o) => (
              <div
                key={o.owner}
                data-testid={`batch-outcome-${o.owner}`}
                className="rounded-md bg-muted p-3 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">
                      {o.owner === "emergency" ? "Emergency MS" : "DAO MS"}
                    </Badge>
                    <Badge variant={o.status === "failed" ? "destructive" : "secondary"}>
                      {o.status === "failed" ? "Failed" : "Submitted"}
                    </Badge>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {o.components.length} {o.components.length === 1 ? "component" : "components"}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {o.components.map((c) => c.name).join(", ")}
                </p>
                {o.status === "failed" ? (
                  <p className="text-sm text-destructive break-words">{o.error}</p>
                ) : (
                  <>
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-foreground">Safe TX Hash</p>
                      <p className="text-xs text-muted-foreground font-mono break-all">
                        {o.result.safeTxHash}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => window.open(o.result.safeAppUrl, "_blank")}
                    >
                      <IconExternalLink className="size-3.5" />
                      Open in Safe App
                    </Button>
                  </>
                )}
              </div>
            ))}
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel size="lg">Close</AlertDialogCancel>
            {failedCount > 0 && (
              <Button size="lg" onClick={() => setOutcomes(null)}>
                Review and Retry
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  // Review state
  return (
    <AlertDialog open={open} onOpenChange={handleClose}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <div className="flex items-start justify-between">
          <AlertDialogHeader className="flex-1">
            <AlertDialogTitle>Review Batch Shutdown</AlertDialogTitle>
            <AlertDialogDescription>
              You are about to propose {allComponents.length}{" "}
              {allComponents.length === 1 ? "component shutdown" : "component shutdowns"} (
              {totalCalls} {totalCalls === 1 ? "call" : "calls"} total) on{" "}
              <span className="font-medium text-foreground">{CHAIN_ID_TO_NAME[chainId]}</span>.
              {ownerCount > 1 && " This will create a separate proposal for each Safe."} No
              component is shut down until its proposal has the required signatures and is executed.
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

        {/* Shrinks to keep the warnings and the buttons on screen. */}
        <div
          className={`space-y-4 overflow-y-auto ${warnings.length > 0 ? "max-h-[30vh]" : "max-h-[60vh]"}`}
        >
          {(Object.entries(batchByOwner) as [MultisigOwner, EmergencyComponent[]][]).map(
            ([owner, components]) => {
              const safeAddress =
                owner === "emergency" ? addresses?.multisigs.emergency : addresses?.multisigs.dao;

              return (
                <div key={owner} className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Badge
                      variant="outline"
                      className={owner === "emergency" ? "text-destructive" : ""}
                    >
                      {owner === "emergency" ? "Emergency MS" : "DAO MS"}
                    </Badge>
                    <span className="text-xs font-mono text-muted-foreground">
                      {safeAddress ?? "N/A"}
                    </span>
                  </div>

                  {components.map((component) => (
                    <div key={component.id} className="rounded-md bg-muted p-3 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-foreground">
                          {component.name}
                        </span>
                        <Badge variant="secondary">
                          {component.calls.length} {component.calls.length === 1 ? "call" : "calls"}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {component.calls.map((call) => (
                          <span
                            key={`${call.contractKey}-${call.signature}`}
                            className="rounded bg-background px-2 py-0.5 text-xs font-mono text-muted-foreground"
                          >
                            {call.signature}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}

                  <Separator />
                </div>
              );
            },
          )}
        </div>

        <ShutdownWarnings warnings={warnings}>
          {failingIds.length > 0 && (
            <Button variant="outline" size="sm" onClick={handleRemoveFailing}>
              Remove Failing {failingIds.length === 1 ? "Component" : "Components"}
            </Button>
          )}
        </ShutdownWarnings>

        {error && (
          <div className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
            {error}
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending} size="lg">
            Cancel
          </AlertDialogCancel>
          <Button
            variant="destructive"
            size="lg"
            onClick={warnings.length > 0 ? submit : handleSubmit}
            disabled={isPending || isChecking || allComponents.length === 0}
          >
            {isPending
              ? "Submitting..."
              : isChecking
                ? "Checking..."
                : warnings.length > 0
                  ? "Submit Anyway"
                  : `Submit ${ownerCount > 1 ? `${ownerCount} Proposals` : "Batch Proposal"}`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
