/** User-facing text for early-invoice errors thrown by the services. */
const ERRORS: Record<string, { message: string; status: number }> = {
  NOT_FOUND: { message: "Early invoice request not found.", status: 404 },
  VEHICLE_NUMBER_REQUIRED: { message: "Vehicle number is required for an early invoice.", status: 400 },
  DISPATCH_TODAY_NOT_ACTIVE: {
    message: "Early invoice needs an approved, active dispatch today.",
    status: 400,
  },
  DISPATCH_TODAY_QTY_REQUIRED: { message: "There is no quantity left to invoice.", status: 400 },
  PI_EDIT_PENDING: { message: "This PI has an edit waiting for approval.", status: 400 },
  EARLY_INVOICE_ALREADY_OPEN: { message: "An early invoice is already open for this PI.", status: 400 },
  EARLY_INVOICE_LOCKED: {
    message:
      "This PI has a recorded early invoice. Ask Accounts to cancel the invoice before making this change.",
    status: 400,
  },
  EARLY_INVOICE_QTY_LOCKED: {
    message: "Dispatch quantity is locked while an early invoice is open.",
    status: 400,
  },
  INVOICE_NUMBER_REQUIRED: { message: "Invoice number is required.", status: 400 },
  REASON_REQUIRED: { message: "Enter a reason.", status: 400 },
  INVALID_STATUS: { message: "This request has already been handled. Refresh the page.", status: 400 },
  CORRECTION_PENDING: {
    message: "Resolve the short-dispatch correction in the Invoice Queue first.",
    status: 400,
  },
};

export function describeEarlyInvoiceError(error: unknown) {
  if (!(error instanceof Error)) return null;
  const known = ERRORS[error.message];
  return known ? { code: error.message, ...known } : null;
}
