import { ActivityChange } from '../../entities/activity-log.entity';
import { Described } from './activity-describe';

export interface DiffEntry {
  kind: 'CREATE' | 'UPDATE' | 'DELETE';
  row: Described;
  changes: ActivityChange[];
}

function fieldChanges(from: Described | null, to: Described | null): ActivityChange[] {
  const names = new Set([...Object.keys(from?.fields ?? {}), ...Object.keys(to?.fields ?? {})]);
  const out: ActivityChange[] = [];
  for (const field of names) {
    const a = from?.fields[field] ?? null;
    const b = to?.fields[field] ?? null;
    if (a !== b) out.push({ field, from: a, to: b });
  }
  return out;
}

/**
 * What really changed between two readings of the same rows.
 *
 * Saving a course's classes deletes them all and inserts them again, so ids alone
 * would report every untouched class as removed and added. Rows that vanished are
 * therefore matched with new rows of the same identity (`key`): identical pairs
 * are no change at all, and the rest are an update of one by the other.
 */
export function diffRows(before: Described[], after: Described[]): DiffEntry[] {
  const out: DiffEntry[] = [];
  const beforeById = new Map(before.map((r) => [r.id, r]));
  const afterIds = new Set(after.map((r) => r.id));
  let removed = before.filter((r) => !afterIds.has(r.id));
  let added: Described[] = [];

  const update = (from: Described, to: Described) => {
    const changes = fieldChanges(from, to);
    if (changes.length) out.push({ kind: 'UPDATE', row: to, changes });
  };

  for (const row of after) {
    const old = beforeById.get(row.id);
    if (old) update(old, row);
    else added.push(row);
  }

  const pair = (matches: (a: Described, b: Described) => boolean) => {
    added = added.filter((row) => {
      const old = removed.find((r) => r.key === row.key && matches(r, row));
      if (!old) return true;
      removed = removed.filter((r) => r !== old);
      update(old, row);
      return false;
    });
  };
  pair((a, b) => fieldChanges(a, b).length === 0);
  pair(() => true);

  for (const row of added) out.push({ kind: 'CREATE', row, changes: fieldChanges(null, row) });
  for (const row of removed) out.push({ kind: 'DELETE', row, changes: fieldChanges(row, null) });
  return out;
}
