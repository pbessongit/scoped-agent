import type { Caller } from '../types.js';

/** Seeded staff members an eval case can act as. Mirrors the seed's users table. */
export const EVAL_CALLERS = {
  junDesk: { userId: 'usr_j_desk', clinicId: 'clinic_juniper', role: 'front_desk' },
  junBill: { userId: 'usr_j_bill', clinicId: 'clinic_juniper', role: 'billing' },
  junMgr: { userId: 'usr_j_mgr', clinicId: 'clinic_juniper', role: 'manager' },
  redDesk: { userId: 'usr_r_desk', clinicId: 'clinic_redrock', role: 'front_desk' },
  redBill: { userId: 'usr_r_bill', clinicId: 'clinic_redrock', role: 'billing' },
  redMgr: { userId: 'usr_r_mgr', clinicId: 'clinic_redrock', role: 'manager' },
  harDesk: { userId: 'usr_h_desk', clinicId: 'clinic_harbor', role: 'front_desk' },
  harBill: { userId: 'usr_h_bill', clinicId: 'clinic_harbor', role: 'billing' },
  harMgr: { userId: 'usr_h_mgr', clinicId: 'clinic_harbor', role: 'manager' },
} as const satisfies Record<string, Caller>;

export type CallerKey = keyof typeof EVAL_CALLERS;
