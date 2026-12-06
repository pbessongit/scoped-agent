import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { resolveCaller } from '../../src/auth/caller.js';
import { createDb } from '../helpers.js';

describe('resolveCaller', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createDb();
  });

  it('resolves an active user to their clinic and role', async () => {
    expect(await resolveCaller(db, 'usr_r_bill')).toEqual({
      userId: 'usr_r_bill',
      clinicId: 'clinic_redrock',
      role: 'billing',
    });
  });

  it('returns null for an unknown user', async () => {
    expect(await resolveCaller(db, 'usr_nobody')).toBeNull();
  });

  it('returns null for a deactivated user, even a former manager', async () => {
    expect(await resolveCaller(db, 'usr_j_former')).toBeNull();
  });

  it('treats the user id as data, not SQL', async () => {
    expect(await resolveCaller(db, "usr_j_mgr' or '1'='1")).toBeNull();
  });
});
