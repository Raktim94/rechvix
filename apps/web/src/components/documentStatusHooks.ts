import type { DocAssignment, DocStatus } from "./DocumentStatuses";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";

export function useDocStatuses() {
  return useQuery({ queryKey: ["doc-statuses"], queryFn: () => api.getListField<DocStatus>("/document-statuses", "statuses") });
}

export function useDocAssignments(ids: string[]) {
  const key = ids.join(",");
  return useQuery({
    queryKey: ["doc-assignments", key],
    enabled: ids.length > 0,
    queryFn: () => api.getListField<DocAssignment>(`/document-statuses/assignments?ids=${key}`, "assignments"),
  });
}
