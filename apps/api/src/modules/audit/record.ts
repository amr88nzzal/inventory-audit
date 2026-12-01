import type { Transaction } from 'kysely';
import { newId } from '../../db';
import type { Database } from '../../db';

export interface AuditEntry {
  /** الصيغة `المورد.الفعل`، مثل task.close. Shape `entity.verb`, e.g. task.close. */
  action: string;
  entityType: string;
  entityId?: string | null;
  /** معرّفات وأرقام وأسباب فقط، لا بيانات حساسة. Ids, counts and reasons only, nothing sensitive. */
  details?: Record<string, unknown>;
}

// يُكتب داخل معاملة الحدث نفسها: يسقط السجل مع الحدث ولا يبقى حدث بلا أثر.
// Written inside the event's own transaction: the entry rolls back with the event, and no event lacks its trail.
export const recordAudit = async (
  trx: Transaction<Database>,
  actor: { companyId: string; userId: string },
  entry: AuditEntry,
): Promise<void> => {
  await trx
    .insertInto('audit_log')
    .values({
      id: newId(),
      company_id: actor.companyId,
      actor_id: actor.userId,
      action: entry.action,
      entity_type: entry.entityType,
      entity_id: entry.entityId ?? null,
      details: JSON.stringify(entry.details ?? {}),
    })
    .execute();
};
