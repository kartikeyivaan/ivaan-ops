import { NextResponse } from "next/server";

const SERVICE_ERRORS: Record<string, { message: string; status: number }> = {
  NOT_FOUND: { message: "Project or dispatch not found.", status: 404 },
  PROJECTS_ISE_ONLY: {
    message: "Project proposals, projects and project dispatches are available only for Ivaan Solar Energy.",
    status: 403,
  },
  PROJECT_CLOSED: { message: "This project is closed and cannot be dispatched.", status: 400 },
  FORBIDDEN: { message: "You do not have permission for this action.", status: 403 },
  LINES_REQUIRED: { message: "Add at least one line with quantity greater than zero.", status: 400 },
  INVALID_LINE: { message: "Invalid dispatch line.", status: 400 },
  EXCEEDS_REMAINING_QTY: { message: "Quantity exceeds remaining balance in Projects warehouse.", status: 400 },
  SERIAL_REQUIRED: {
    message:
      "Serial-tracked items need one serial per dispatched unit. Scan or add serials to match dispatch qty, or dispatch only the serials already accepted.",
    status: 400,
  },
  INVALID_SERIAL_SELECTION: { message: "Invalid serial selection.", status: 400 },
  KIT_BOM_EMPTY: { message: "Kit has no components configured.", status: 400 },
  KIT_COMPONENT_MISSING: {
    message: "Dispatch all kit components together with matching quantities.",
    status: 400,
  },
  KIT_QTY_MISMATCH: {
    message: "Kit component quantities must match the BOM ratio.",
    status: 400,
  },
  INVALID_QUANTITY: { message: "Invalid quantity.", status: 400 },
  INVALID_STATUS: { message: "Dispatch is not in a valid status for this action.", status: 400 },
  MANDATORY_DISPATCH_FIELDS_REQUIRED: {
    message: "Receiver name and vehicle number are required.",
    status: 400,
  },
  RECEIVER_NAME_REQUIRED: {
    message: "Receiver name is required.",
    status: 400,
  },
  RECEIVER_MOBILE_REQUIRED: {
    message: "Receiver number is required (10-digit mobile).",
    status: 400,
  },
  MOBILE_INVALID: { message: "Enter a 10-digit mobile number.", status: 400 },
  LOCATION_REQUIRED: { message: "Location is required.", status: 400 },
  PROJECT_NO_REQUIRED: { message: "Project number is required.", status: 400 },
  CUSTOMER_NAME_REQUIRED: { message: "Customer name is required.", status: 400 },
  PROJECT_NO_EXISTS: {
    message: "A project with this project number already exists.",
    status: 409,
  },
  APPROVAL_NOT_REQUIRED: {
    message: "Project dispatches are confirmed directly. No approval step is needed.",
    status: 400,
  },
  CANCEL_REQUEST_REQUIRED: {
    message: "A confirmed dispatch can only be cancelled through a cancel request approved by Super Admin.",
    status: 400,
  },
  CANCEL_REASON_REQUIRED: { message: "A reason is required to request cancel.", status: 400 },
  PROJECT_HAS_OPEN_DRAFT: {
    message: "Finish or cancel the draft dispatch on this project first.",
    status: 409,
  },
  PROJECT_HAS_DISPATCHES: {
    message: "This project has dispatches that are not cancelled, so it cannot be deleted.",
    status: 409,
  },
  SUPER_ADMIN_APPROVAL_REQUIRED: {
    message: "Deleting a Dropped project needs Super Admin approval.",
    status: 403,
  },
  CANCEL_STOCK_MOVED: {
    message: "Cannot cancel: one or more serials have moved since dispatch. Resolve manually.",
    status: 409,
  },
  CANCEL_NON_SERIAL_UNSUPPORTED: {
    message: "Cannot cancel a dispatch that includes non-serial lines.",
    status: 400,
  },
  NEGATIVE_STOCK_BLOCKED: {
    message: "Insufficient available stock to complete this dispatch.",
    status: 400,
  },
  INSUFFICIENT_STOCK: {
    message: "Insufficient available stock to complete this dispatch.",
    status: 400,
  },
  INVENTORY_OPS_BLOCKED: {
    message: "Inventory operations are blocked until Opening Stock Audit is approved for all warehouses.",
    status: 423,
  },
  WRONG_PRODUCT: { message: "Serial belongs to a different product.", status: 400 },
  SERIAL_NOT_FOUND: { message: "Serial not found or not available.", status: 404 },
};

export function projectDispatchErrorResponse(
  code: string,
  message: string,
  status: number,
  details?: unknown,
) {
  return NextResponse.json({ code, message, details }, { status });
}

export function mapProjectDispatchError(error: unknown) {
  if (!(error instanceof Error)) return null;

  const mapped = SERVICE_ERRORS[error.message];
  if (mapped) {
    return projectDispatchErrorResponse(error.message, mapped.message, mapped.status);
  }

  if (error.message.startsWith("SERIAL_NOT_FOUND|")) {
    return projectDispatchErrorResponse(
      "SERIAL_NOT_FOUND",
      error.message.slice("SERIAL_NOT_FOUND|".length),
      404,
    );
  }

  if (error.message.startsWith("KIT_BOM_EMPTY|")) {
    return projectDispatchErrorResponse(
      "KIT_BOM_EMPTY",
      SERVICE_ERRORS.KIT_BOM_EMPTY.message,
      400,
    );
  }

  return null;
}
