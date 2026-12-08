import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { api } from "../../lib/api-client";
import { useMoveOpportunity, type Stage } from "./crm";
import { LossDialog } from "./LossDialog";

interface Move {
  id: string;
  stageId: string;
}

/**
 * Moves a deal like useMoveOpportunity, but moving it into a Lost stage first
 * asks why. The answer is saved on the deal's timeline as a note, so the
 * reason survives and shows up in the activity history.
 */
export function useMoveWithReason(stages: Stage[] | undefined): {
  mutate: (v: Move) => void;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  dialog: ReactNode;
} {
  const base = useMoveOpportunity(stages);
  const [asking, setAsking] = useState<Move | null>(null);
  const note = useMutation({
    mutationFn: (v: { id: string; subject: string; notes: string }) => api.post(`/crm/opportunities/${v.id}/activities`, { kind: "NOTE", subject: v.subject, notes: v.notes }),
  });
  return {
    mutate: (v) => {
      if (stages?.find((s) => s.id === v.stageId)?.kind === "LOST") setAsking(v);
      else base.mutate(v);
    },
    isPending: base.isPending,
    isError: base.isError,
    error: base.error,
    dialog: asking ? (
      <LossDialog
        onCancel={() => setAsking(null)}
        onConfirm={(reason, detail) => {
          const v = asking;
          setAsking(null);
          base.mutate(v, { onSuccess: () => note.mutate({ id: v.id, subject: `Lost: ${reason}`, notes: detail }) });
        }}
      />
    ) : null,
  };
}

