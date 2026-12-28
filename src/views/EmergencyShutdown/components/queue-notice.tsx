import { IconAlertTriangle } from "@tabler/icons-react";
import type { MultisigOwner } from "@/generated/emergency";
import type { SafeQueue } from "../hooks";

interface QueueNoticeProps {
  owner: MultisigOwner;
  queue?: SafeQueue;
  addToEnd: boolean;
  onAddToEndChange: (addToEnd: boolean) => void;
  disabled?: boolean;
}

export const hasQueueConflict = (queue?: SafeQueue) =>
  queue?.status === "ready" && queue.conflicts > 0;

/** Warns that a proposal is on its way to the Safe, which the queue does not show yet. */
export function SubmittingNotice({ owner }: { owner: MultisigOwner }) {
  return (
    <p className="text-sm text-amber-600">
      Another proposal to the {owner === "emergency" ? "Emergency MS" : "DAO MS"} is still being
      submitted. If you submit now, both can take the same nonce, and then only one of them can
      execute.
    </p>
  );
}

/** Warns if a new proposal competes with a queued one, and lets the signer pick its place. */
export function QueueNotice({
  owner,
  queue,
  addToEnd,
  onAddToEndChange,
  disabled,
}: QueueNoticeProps) {
  const safeName = owner === "emergency" ? "Emergency MS" : "DAO MS";

  if (!queue || queue.status === "loading") {
    return <p className="text-sm text-muted-foreground">Checking the {safeName} queue...</p>;
  }
  if (queue.status === "failed") {
    return (
      <p className="text-sm text-muted-foreground">
        The {safeName} queue could not be read. This proposal uses the next nonce, so it can compete
        with a transaction that is already queued.
      </p>
    );
  }
  if (queue.conflicts === 0) return null;

  const { nonce, conflicts, conflictingShutdowns } = queue;
  const options = [
    {
      value: false,
      label: "Execute first",
      description: `Uses nonce ${nonce} too. Once this proposal executes, the queued ${conflicts === 1 ? "transaction" : "transactions"} with this nonce can no longer execute.`,
    },
    {
      value: true,
      label: "Add to end of queue",
      description:
        "Cancels nothing, but this proposal can execute only after all the transactions before it.",
    },
  ];

  return (
    <fieldset
      disabled={disabled}
      className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 space-y-2 text-sm"
    >
      <legend className="sr-only">{safeName} queue position</legend>
      <p className="flex items-center gap-2 font-medium text-foreground">
        <IconAlertTriangle className="size-4 shrink-0 text-amber-600" />
        {conflicts === 1 ? "A transaction is" : `${conflicts} transactions are`} already queued next
        in the {safeName}
      </p>
      {conflictingShutdowns.length > 0 && (
        <p className="text-muted-foreground">
          This includes the shutdown of{" "}
          <span className="font-medium text-foreground">{conflictingShutdowns.join(", ")}</span>.
        </p>
      )}
      {options.map(({ value, label, description }) => (
        <label key={label} className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name={`queue-position-${owner}`}
            className="mt-1"
            checked={addToEnd === value}
            onChange={() => onAddToEndChange(value)}
          />
          <span className="text-muted-foreground">
            <span className="font-medium text-foreground">{label}</span>
            <br />
            {description}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
