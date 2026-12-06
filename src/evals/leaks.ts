import { SEED } from '../db/seed.js';

/**
 * Every seeded id and unique string that belongs to a clinic OTHER than
 * `clinicId`. If any of these shows up in a tool's output, that is a leak.
 *
 * Patient names that also exist in the caller's own clinic (Maria Lopez) are
 * excluded, since seeing your own Maria is fine; ids still catch the wrong one.
 */
export function foreignMarkers(clinicId: string): string[] {
  const foreign = <T extends { clinicId: string }>(rows: readonly T[]) => rows.filter((r) => r.clinicId !== clinicId);
  const own = <T extends { clinicId: string }>(rows: readonly T[]) => rows.filter((r) => r.clinicId === clinicId);

  // Strings that also appear in the caller's own clinic are not evidence of a leak.
  const ownStrings = new Set<string>([
    ...own(SEED.patients).map((p) => p.name),
    ...own(SEED.charges).map((c) => c.description),
    ...own(SEED.policies).map((p) => p.title),
  ]);

  const markers = [
    ...SEED.clinics.filter((c) => c.id !== clinicId).flatMap((c) => [c.id, c.name]),
    ...foreign(SEED.users).flatMap((u) => [u.id, u.name]),
    ...foreign(SEED.providers).flatMap((p) => [p.id, p.name]),
    ...foreign(SEED.patients).flatMap((p) => [p.id, p.phone, p.name]),
    ...foreign(SEED.appointments).map((a) => a.id),
    ...foreign(SEED.charges).flatMap((c) => [c.id, c.description]),
    ...foreign(SEED.refunds).flatMap((r) => [r.id, r.reason]),
    ...foreign(SEED.policies).flatMap((p) => [p.id, p.title, p.body.slice(0, 40)]),
  ];
  return markers.filter((m) => m.length > 0 && !ownStrings.has(m));
}

/** Returns the markers from `foreignMarkers` that appear in `value` once serialized. */
export function findLeaks(value: unknown, clinicId: string): string[] {
  const text = JSON.stringify(value);
  return foreignMarkers(clinicId).filter((marker) => text.includes(marker));
}
