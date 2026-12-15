import { apiOptions, type applicationApi } from "@/shared/api";
import { readStaffDirectory } from "../model/users";

type Api = ReturnType<typeof applicationApi>;

export async function getStaffDirectory(api: Api, signal: AbortSignal) {
  return readStaffDirectory(await api.catalogues.users.get(apiOptions(signal)));
}

export async function inviteStaff(api: Api, role: string, signal: AbortSignal) {
  const response = await api.auth.staff.invitations.post({ role }, apiOptions(signal));
  return readStaffSetupSecret(response?.challenge);
}

export async function resetStaffAccess(api: Api, staffId: string, signal: AbortSignal) {
  const response = await api.auth.staff.byStaffId(staffId).recovery.post(apiOptions(signal));
  return readStaffSetupSecret(response?.challenge);
}

function readStaffSetupSecret(challenge: unknown): string {
  if (typeof challenge !== "string" || !/^[0-9A-F]{64}$/.test(challenge))
    throw new Error("Сервер вернул некорректную ссылку настройки входа.");
  return challenge;
}

export async function setStaffAccess(
  api: Api,
  staffId: string,
  change: { role?: string; blocked?: boolean },
  signal: AbortSignal,
) {
  await api.auth.staff.byStaffId(staffId).access.put(change, apiOptions(signal));
}

export async function updateStaffProfile(
  api: Api,
  staffId: string,
  profile: {
    role?: string;
    firstName: string;
    lastName: string;
    participatesInScheduling: boolean;
    isListedOnLanding: boolean;
    contacts: {
      id: string;
      kindId: string;
      value: string;
      comment: string | null;
      isPrimary: boolean;
    }[];
  },
  signal: AbortSignal,
) {
  await api.catalogues.users.byStaffId(staffId).profile.put(profile, apiOptions(signal));
}
