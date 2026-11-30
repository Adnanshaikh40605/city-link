import { prisma } from './prisma.js';

type AuditInput = {
  actorId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  summary?: string;
  meta?: Record<string, unknown>;
};

/** Persist an admin action. Never include passwords, OTPs, tokens, or message bodies. */
export async function recordAdminAudit(input: AuditInput) {
  try {
    await prisma.adminAuditLog.create({
      data: {
        actorId: input.actorId,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        summary: (input.summary ?? '').slice(0, 500),
        meta: input.meta ? (input.meta as object) : undefined,
      },
    });
  } catch {
    // Audit must never break the primary admin action.
  }
}
