"use client";

import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

export interface RunCancelConfirmDialogProps {
  open: boolean;
  activeUserExchangesCount: number;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function RunCancelConfirmDialog({
  open,
  activeUserExchangesCount,
  busy = false,
  onConfirm,
  onCancel,
}: RunCancelConfirmDialogProps) {
  const hasActiveExchanges = activeUserExchangesCount > 0;

  const description = hasActiveExchanges
    ? `This will stop the workflow run. ${activeUserExchangesCount} direct agent conversation exchange${activeUserExchangesCount === 1 ? "" : "s"} will keep running and are not cancelled.`
    : "This will stop the workflow run. Any direct agent conversations you started separately will keep running.";

  return (
    <ConfirmDialog
      open={open}
      title="Cancel this run?"
      description={description}
      confirmLabel={busy ? "Cancelling…" : "Cancel run"}
      cancelLabel="Keep running"
      destructive
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}