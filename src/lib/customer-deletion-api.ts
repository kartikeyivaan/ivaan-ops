import { NextResponse } from "next/server";
import type { Session } from "next-auth";
import { describeCustomerDeletionError } from "@/lib/customer-deletion-service";
import { requireActiveCompany } from "@/lib/session";

export function deletionErrorResponse(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status });
}

/** Customers are global; the company is only recorded on the audit row when one is active. */
export function optionalActiveCompany(session: Session): string | null {
  try {
    return requireActiveCompany(session);
  } catch {
    return null;
  }
}

export function mapDeletionError(error: unknown): NextResponse {
  const known = describeCustomerDeletionError(error);
  if (known) return deletionErrorResponse(known.code, known.message, known.status);
  throw error;
}
