import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { auditLogs } from '../db/schema.ts';

export type DbOrTx = any;

export async function recordAudit(
  executor: DbOrTx,
  data: {
    entityType: string;
    entityId: number;
    entityRef: string;
    action: string;
    actorId: number;
    actorName: string;
    actorRole: string;
    beforeJson?: any;
    afterJson?: any;
    note?: string;
  }
) {
  try {
    await executor.insert(auditLogs).values({
      entityType: data.entityType,
      entityId: data.entityId,
      entityRef: data.entityRef,
      action: data.action,
      actorId: data.actorId,
      actorName: data.actorName,
      actorRole: data.actorRole,
      beforeJson: data.beforeJson ?? null,
      afterJson: data.afterJson ?? null,
      note: data.note || '',
    });
  } catch (err) {
    console.error('Failed to record audit log:', err);
  }
}

export async function getRecentAuditLogs(limitCount = 300) {
  return await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limitCount);
}

export async function getEntityTimeline(entityType: string, entityId: number) {
  return await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.entityType, entityType), eq(auditLogs.entityId, entityId)))
    .orderBy(desc(auditLogs.createdAt));
}
