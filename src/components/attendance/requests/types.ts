export interface EmployeeRef {
  id: string;
  name: string;
  userId: string | null;
  reportsToId: string | null;
}

export interface CorrectionItem {
  id: string;
  employeeId: string;
  date: string;
  type: string;
  proposedIn: string | null;
  proposedOut: string | null;
  reason: string;
  attachmentUrl: string | null;
  status: string;
  decidedAt: string | null;
  decisionComment: string | null;
  createdAt: string;
  employee: EmployeeRef;
  approver: { id: string; name: string } | null;
}

export interface LeaveItem {
  id: string;
  employeeId: string;
  fromDate: string;
  toDate: string;
  dayPart: string;
  category: string;
  reason: string;
  status: string;
  decidedAt: string | null;
  decisionComment: string | null;
  cancelReason: string | null;
  createdAt: string;
  employee: EmployeeRef;
  approver: { id: string; name: string } | null;
}
