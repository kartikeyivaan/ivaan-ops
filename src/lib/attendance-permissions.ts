import { ROLES, hasRole } from "@/lib/rbac";

const HR_ADMIN_ROLES = [ROLES.SUPER_ADMIN, ROLES.HR] as const;

/** Attendance admin screen (/admin/attendance): HR and Super Admin. Settings, location, holidays and shifts are Super Admin only in the API. */
export function canManageAttendanceAdmin(roles: string[]) {
  return hasRole(roles, [...HR_ADMIN_ROLES]);
}

/** Manual log entry and Manual employee management. */
export function canEnterManualLogs(roles: string[]) {
  return hasRole(roles, [...HR_ADMIN_ROLES]);
}

/** Org-wide settings, location, holidays, scope flags and shifts. */
export function canManageAttendanceSettings(roles: string[]) {
  return hasRole(roles, [ROLES.SUPER_ADMIN]);
}

/**
 * Approve or reject a correction or leave request.
 * The reporting manager, HR or Super Admin may decide; never the applicant.
 */
export function canApproveRequests(params: {
  roles: string[];
  userId: string;
  /** User id of the applicant (null for Manual employees, who cannot apply). */
  applicantUserId: string | null;
  /** User id of the applicant's reporting manager. */
  managerUserId: string | null;
}) {
  const { roles, userId, applicantUserId, managerUserId } = params;
  if (applicantUserId && userId === applicantUserId) return false;
  if (hasRole(roles, [...HR_ADMIN_ROLES])) return true;
  return managerUserId !== null && userId === managerUserId;
}

/** Self, the reporting manager, HR or Super Admin may view an employee's record. */
export function canViewEmployee(params: {
  roles: string[];
  userId: string;
  employeeUserId: string | null;
  managerUserId: string | null;
}) {
  const { roles, userId, employeeUserId, managerUserId } = params;
  if (employeeUserId !== null && userId === employeeUserId) return true;
  if (managerUserId !== null && userId === managerUserId) return true;
  return hasRole(roles, [...HR_ADMIN_ROLES]);
}

/** Turn the org-wide QR requirement on or off. */
export function canToggleQrRequired(roles: string[]) {
  return hasRole(roles, [...HR_ADMIN_ROLES]);
}

/** Finalize or reopen a month. */
export function canFinalizeMonth(roles: string[]) {
  return hasRole(roles, [ROLES.SUPER_ADMIN]);
}

/** Open the QR display page / read the QR token. */
export function canShowQrDisplay(roles: string[]) {
  return hasRole(roles, [ROLES.SUPER_ADMIN, ROLES.ATTENDANCE_DISPLAY]);
}

/** Org-wide read and export of all attendance data. */
export function canViewAllAttendance(roles: string[]) {
  return hasRole(roles, [...HR_ADMIN_ROLES]);
}
