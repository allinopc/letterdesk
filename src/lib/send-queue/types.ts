import type { PrismaClient, Prisma, Account, Task } from "../../generated/prisma/client";
import type { ApprovedAttachment, AttachmentReference } from "../attachments";
import type { SmtpDeliveryStatus, SmtpDiagnostic } from "../mailer";

export type QueueDb = PrismaClient;
export type QueueTx = Prisma.TransactionClient;
export type QueueTask = Task;
export type Payload = {
  subject: string; html: string; text: string; attachments: AttachmentReference[];
  footerHtml: string; unsubscribeLink: boolean; replyTo?: string;
};
export type TransportResult = { success: boolean; status: SmtpDeliveryStatus; error?: string; uncertain: boolean; smtp: SmtpDiagnostic };
export type QueueOptions = {
  db: QueueDb;
  transport: (account: Account, to: string, subject: string, html: string, text?: string,
    replyTo?: string, attachments?: ApprovedAttachment[]) => Promise<TransportResult>;
  resolveAttachments: (userId: string, refs: AttachmentReference[]) => Promise<ApprovedAttachment[]>;
  track: (html: string, recordId: string) => string;
  clock?: () => Date;
  leaseMs?: number;
  transportTimeoutMs?: number;
  maxConcurrentTasks?: number;
  log?: (event: string, fields: Record<string, string | number>) => void;
};
export class QueueError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export const runnableStatuses = ["queued", "scheduled", "quota_waiting", "sending"];
export const editableStatuses = ["draft", "pending", "ready", "paused", "stopped", "completed", "failed", "needs_review"];
// E29: type declarations perform no authentication; actual SMTP rate limiting lives in quota.ts.
export function normalizeEmail(email: string) { return email.trim().toLowerCase(); }
export async function transaction<T>(db: QueueDb, work: (tx: QueueTx) => Promise<T>): Promise<T> {
  // Only database work is retried; SMTP is always outside this boundary.
  for (let attempt = 0; ; attempt++) {
    try { return await db.$transaction(work, { maxWait: 5000, timeout: 30000 }); }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= 2 || !["P2034", "P1008", "P2028"].includes(code || "")) throw error;
    }
  }
}
