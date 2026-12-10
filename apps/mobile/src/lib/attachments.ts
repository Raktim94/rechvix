import { File } from "expo-file-system";
import type { Api } from "../api/client";

import { attachmentProblem, type Attached } from "./attachmentRules";

export const listAttachments = async (api: Api, docId: string): Promise<Attached[]> =>
  (await api.get<{ attachments: Attached[] }>(`/sales/documents/${docId}/attachments`)).attachments;

export const removeAttachment = (api: Api, id: string): Promise<void> => api.delete<void>(`/sales/attachments/${id}`);

/** Opens the system picker, checks the choice, and uploads it. Returns null if the person backed out; throws a readable Error otherwise. */
export async function pickAndAttach(api: Api, docId: string): Promise<Attached | null> {
  const r = await File.pickFileAsync({ mimeTypes: ["image/*", "application/pdf"] });
  if (r.canceled) return null;
  const f = r.result;
  const problem = attachmentProblem({ name: f.name, type: f.type, size: f.size });
  if (problem) throw new Error(problem);
  return api.post<Attached>(`/sales/documents/${docId}/attachments`, { filename: f.name, content_type: f.type, data_base64: await f.base64() });
}
