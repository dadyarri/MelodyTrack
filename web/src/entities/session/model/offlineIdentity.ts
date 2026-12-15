import { readStaffIdentity, type StaffIdentity } from "@/shared/api";
import {
  hasOfflineVault,
  isOfflineVaultBlocked,
  needsOfflineVaultDeletion,
} from "@/shared/offline";

export const offlineIdentityKey = "melodytrack.offline.identity.v1";
const key = offlineIdentityKey;

export function isOfflineIdentityCurrent(staffId: string): boolean {
  return readIdentity()?.staffId === staffId;
}

export function rememberOfflineIdentity(identity: StaffIdentity) {
  try {
    localStorage.setItem(key, JSON.stringify({ version: 1, staff: readStaffIdentity(identity) }));
  } catch {
    // Storage availability does not change the server authentication outcome.
    forgetOfflineIdentity();
  }
}

export function forgetOfflineIdentity(staffId?: string) {
  try {
    if (!staffId || readIdentity()?.staffId === staffId) localStorage.removeItem(key);
  } catch {
    // A storage failure cannot grant offline access.
  }
}

export function retainOfflineIdentity(staffId: string) {
  if (readIdentity()?.staffId !== staffId) forgetOfflineIdentity();
}

function readIdentity(): StaffIdentity | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1)
      return null;
    return "staff" in value ? readStaffIdentity(value.staff) : null;
  } catch {
    return null;
  }
}

export async function restoreOfflineIdentity(): Promise<StaffIdentity | null> {
  try {
    const identity = readIdentity();
    if (!identity || localStorage.getItem(`melodytrack.offline.blocked:${identity.staffId}`))
      return null;
    const id = identity.staffId;
    if (
      !(await hasOfflineVault(id)) ||
      (await isOfflineVaultBlocked(id)) ||
      (await needsOfflineVaultDeletion(id))
    )
      return null;
    // Recheck the durable pointer after asynchronous storage access and cross-tab logout.
    if (
      JSON.stringify(readIdentity()) !== JSON.stringify(identity) ||
      localStorage.getItem(`melodytrack.offline.blocked:${id}`)
    )
      return null;
    return identity;
  } catch {
    return null;
  }
}
