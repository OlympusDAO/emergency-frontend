import type { ReactNode } from "react";
import { IconAlertTriangle } from "@tabler/icons-react";
import type { ShutdownWarning } from "../utils";

interface ShutdownWarningsProps {
  warnings: ShutdownWarning[];
  children?: ReactNode;
}

export function ShutdownWarnings({ warnings, children }: ShutdownWarningsProps) {
  if (warnings.length === 0) return null;

  const hasReverts = warnings.some((w) => w.kind === "reverts");

  return (
    <div
      role="alert"
      className="rounded-md bg-destructive/10 border border-destructive/20 p-3 space-y-2 text-sm"
    >
      <p className="flex items-center gap-2 font-medium text-destructive">
        <IconAlertTriangle className="size-4 shrink-0" />
        {hasReverts ? "This shutdown would fail if executed now" : "The shutdown was not checked"}
      </p>
      <ul className="space-y-1 max-h-40 overflow-y-auto">
        {warnings.map(({ component, kind, message }) => (
          <li key={component.id} className="break-words text-muted-foreground">
            <span className="font-medium text-foreground">{component.name}</span>
            {kind === "unchecked" && " (not checked)"}: {message}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        {hasReverts
          ? "Calls in one Safe proposal succeed or fail together, so one failing call blocks the whole proposal."
          : "You can still submit the proposal, but it may fail when it is executed."}
      </p>
      {children}
    </div>
  );
}
