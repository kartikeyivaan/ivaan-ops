# Ivaan Ops — Project Dispatch Channel (Simplified) PRD

**Document Type:** Product Requirements Document
**Project:** Ivaan Ops
**Status:** Draft v0.3 for review — no implementation started
**Version:** 0.3
**Date:** 2026-11-27
**Company scope:** Ivaan Solar Energy (ISE) only, for dispatch. Stock may be sourced from any company and is transferred into ISE first.
**Primary users:** Documentation Executive, Projects Manager, Super Admin
**Related:** `PRD-SIMPLE-PROJECT-DISPATCH.md` (superseded by this PRD), `PRD-PROJECT-MATERIAL-DISPATCH.md` (legacy assignment-based flow, history only)

---

## 1. Purpose

The current Projects material dispatch process is hard for the team to run. It involves several steps, roles and hand-offs. This PRD defines a **single, simpler Project Dispatch channel**: a short, linear flow from project lookup to serial scan to confirmed Delivery Challan (DC), with a clean audit trail and its own DC series.

This channel **replaces** the Simple Project Dispatch channel. Legacy records stay visible as history.

---

## 2. Goals

1. Replace the multi-step project dispatch with one flow: **Search project → Scan serials → Enter receiver → Review summary → Confirm**.
2. Make project creation a single short form (register number, customer name, mobile, location).
3. Let **Inverters and Modules** (and any other serialized product) go on the same dispatch.
4. Allow serials from **any company** to be part of one project dispatch. Serials are transferred internally into ISE, then dispatched from ISE.
5. On confirm, serials leave inventory and are recorded against the project, with the **dispatch time** and the **person who dispatched** captured.
6. Issue Delivery Challans from a **separate DC series**.
7. Support **cancel with Super Admin approval**. On cancel, serials return to inventory and can be dispatched again.
8. Show only **Active** projects in the dispatch picker.

---

## 3. Non-Goals

- Material assignment, reservation, purchase-request backfill, or kit/BOM explosion (legacy flow).
- Non-serialized products (cables, structures). Out of scope in v1.
- Invoicing, payment, PI, or Tally posting for project dispatches.
- Site installation scheduling, service visits, or customer portal.
- Changing the B2B Sales dispatch or Retail DC flow.
- Editing stock levels directly. All stock movement goes through dispatch confirm, dispatch cancel and the internal transfer.

---

## 4. Roles and permissions

| Action | Documentation Executive | Projects Manager | Super Admin |
|---|:---:|:---:|:---:|
| Create project | ✓ | ✓ | ✓ |
| Edit project (register no., customer, mobile, location) | ✓ | ✓ | ✓ |
| Change project status (Active / Complete / Dropped) | ✓ | ✓ | ✓ |
| Delete project (no dispatch, or all dispatches Cancelled) | ✓ | ✓ | ✓ |
| Delete a **Dropped** project | Request | Request | Approve |
| Start project dispatch (search, scan, draft) | ✓ | ✓ | ✓ |
| Confirm project dispatch | ✓ | ✓ | ✓ |
| Request dispatch cancel | ✓ | ✓ | ✓ |
| Approve dispatch cancel | — | — | ✓ (any Super Admin) |
| View dispatch register and DC archive | ✓ | ✓ | ✓ |

**Assumption (A1):** Any user in these three roles can edit and delete a project, subject to the delete rule in 5.2. Warehouse and other roles have no access in v1.

---

## 5. Project master

### 5.1 Create project

| Field | Required | Rule |
|---|:---:|---|
| Register Number | Yes | Physical register number. Unique, and stays reserved when a project is Dropped (no re-creation with the same number). Used as the search key. |
| Customer Name | Yes | Free text, trimmed. |
| Mobile Number | Yes | 10-digit Indian mobile, digits only. Duplicates allowed with a warning. |
| Location | Yes | Site location / address. |
| Status | Auto | Defaults to **Active**. |

On save, the project card shows Register No., Customer, Mobile, Location and Status. Creator and timestamp are recorded.

### 5.2 Edit and delete

- Any of the three roles can edit the four master fields. The register number must stay unique.
- **Delete rule:** a project can be deleted only when it has **no dispatch**, or **all of its dispatches are Cancelled**.
- A project in **Active** or **Complete** status can be deleted by any of the three roles under the rule above.
- A project in **Dropped** status can be deleted only with **Super Admin approval**. Requesters raise the request, and any Super Admin approves it.
- Deletes are soft (flagged and hidden) so the audit trail is kept. Every edit and delete is audited (who, when, before/after).

### 5.3 Project status: Active / Complete / Dropped

| Status | Shown in Project Dispatch picker | New dispatch allowed | Notes |
|---|:---:|:---:|---|
| **Active** | Yes | Yes | Default on create |
| **Complete** | No | No | Reversible to Active |
| **Dropped** | No | No | Reversible to Active |

- Status changes are reversible between all three by the three roles. Each change is audited.
- Moving to **Complete** is blocked while any draft dispatch exists on the project.
- Existing confirmed dispatches stay visible in history for Complete and Dropped projects.
- Dropping a project does **not** cancel its dispatches. Cancel dispatches separately (section 9).

---

## 6. Project Dispatch flow

### Step 1 — Search project
- Search by **Register Number, Customer Name or Mobile Number**.
- Results show **only Active projects**. Each result shows Register No., Customer, Mobile, Location.
- If none is found, show "No active project found". Create Project is linked for roles that can create.

### Step 2 — Scan serial numbers
- Scanner input (camera or keyboard-wedge) and manual typing are both supported.
- Scanned serials are validated:

| Condition | Behaviour |
|---|---|
| Serial not found | Hard block with message |
| Serial found but not **In Stock** (sold, booked, damaged, already dispatched, under transfer) | Hard block, status shown |
| Serial already on this draft | Ignored with a "duplicate" note |
| Serial **In Stock** in any company or warehouse | Accepted to the draft |

- Inverters and Modules can be mixed on one dispatch. The draft groups serials by product with counts. Any serial can be removed before confirm.

### Step 3 — Receiver details
- **Receiver Name** (mandatory) and **Receiver Number** (mandatory, 10-digit mobile).
- Defaults to the project's customer name and mobile, editable per dispatch.

### Step 4 — Summary
- Shows project (Register No., Customer, Location), receiver name and number, product-wise quantities, full serial list with origin company/warehouse, total serial count, dispatching user, and the date/time that will be recorded.
- Lets the user go back to Step 2 or 3.

### Step 5 — Confirm dispatch
In a single transaction:
1. For each serial **not already in ISE**, post an **internal transfer** from its current company/warehouse into ISE's dispatch warehouse. No approval is needed. Record the original company and warehouse on the serial's movement, since cancel needs it.
2. Assign the next DC number from the project DC series (section 8).
3. Set each serial to **Dispatched** and remove it from stock.
4. Write inventory transactions for each serial, linked to the DC number and project.
5. Record **dispatch date/time** (server time) and **dispatched by** (user id and name).
6. Lock the dispatch.

If any serial fails validation at confirm, the whole dispatch is rejected and the failing serials are listed. No partial transfer or stock move.

Confirmation screen offers the DC PDF and a link to the dispatch record.

---

## 7. Dispatch record and audit

Each dispatch stores:
- DC number, DC date, dispatch date/time.
- Project snapshot (Register No., Customer, Mobile, Location).
- Receiver name and number.
- Lines: product, serial numbers, qty, **original company and warehouse** of each serial before transfer, and the ISE warehouse it was dispatched from.
- Dispatched by (user id, name, role), created at, confirmed at.
- Status: **Draft / Confirmed / Cancel Requested / Cancelled**.
- Cancel request: requested by, requested at, mandatory reason; approved or rejected by, at, remarks.

Dispatch history is visible per project and in a dispatch register filtered by date, product, status and user.

---

## 8. Delivery Challan series

- Format: **`PDC/{FY}/{NNNN}`** (e.g. `PDC/2026-27/0001`). The sequence is per financial year across all project dispatches.
- The series is separate from all other DC series, including legacy `ProjectDispatch` numbers.
- Gapless within a financial year. A cancelled DC keeps its number and is marked **Cancelled**.

---

## 9. Cancel and restock

### 9.1 Request cancel
- Documentation Executive, Projects Manager or Super Admin can request cancel on a **Confirmed** dispatch.
- Reason is mandatory.
- Status becomes **Cancel Requested**. Serials stay out of stock until approval.

### 9.2 Approve cancel (any Super Admin)
- Any Super Admin can approve or reject, with remarks, including a cancel they requested themselves.
- **Approve:**
  1. Dispatch becomes **Cancelled** and the DC is marked cancelled.
  2. Each serial is transferred **back to its original company and warehouse** recorded at dispatch (section 7), posted as an internal transfer.
  3. Each serial returns to **In Stock** and can be dispatched again, on the same DC or any other DC.
  4. Inventory transactions reverse the original movement and link to the cancelled DC.
- **Reject:** dispatch returns to **Confirmed**. No stock change.

### 9.3 Re-dispatch after cancel
- A cancelled serial is an ordinary In Stock serial. No special approval is needed to dispatch it again.
- A serial can be on only one confirmed DC at a time. Scanning a serial that is on a confirmed DC is blocked, with the DC number shown. To dispatch it again, the older DC must be cancelled first (D15).

### 9.4 Rules
- A cancelled DC cannot be reopened. A correction is a new dispatch.
- Cancel of a serial that has been **sold or booked elsewhere** is blocked. The system lists those serials.

---

## 10. Inventory rules

- **Confirmed** dispatch: serials leave stock and no longer count as available, in any company, from confirm.
- **Cancelled** dispatch: serials return to their original company and warehouse, and are available again.
- Every movement (internal transfer, dispatch, cancel return) carries the DC number and actor.
- Partial dispatch is another dispatch on the same project. There is no open dispatch that holds stock.

---

## 11. Acceptance criteria

1. Documentation Executive, Projects Manager and Super Admin can create, edit and delete projects per section 5.2.
2. Status Active / Complete / Dropped changes are reversible and immediately change picker visibility.
3. The dispatch picker lists only Active projects and searches by Register No., Customer and Mobile.
4. One dispatch can include Inverters and Modules, and serials from multiple companies.
5. Serials from other companies are internally transferred into ISE on confirm, without approval.
6. Scanning rejects serials that are not In Stock, with a clear reason.
7. Confirm writes a DC from `PDC/{FY}/{NNNN}`, dispatch time and dispatched-by user, and removes all serials from stock in one transaction.
8. A failed serial at confirm blocks the whole dispatch, including transfers.
9. Cancel needs a reason, and any Super Admin can approve, including the one who requested it. On approval, serials return to their original company and warehouse and are available for dispatch again.
10. Deleting a project with a confirmed dispatch is blocked.
11. Deleting a Dropped project requires Super Admin approval.

---

## 12. Decisions log

| # | Decision |
|---|---|
| D1 | Replaces Simple Project Dispatch. Legacy records are history only. |
| D2 | Serials from other companies are auto-transferred into ISE, then dispatched from ISE. |
| D3 | Internal transfers need no approval. |
| D4 | Cancel is approved by any Super Admin, including the requester. |
| D5 | Project statuses: Active, Complete, Dropped. All reversible to Active. |
| D6 | Dropped projects require Super Admin approval to delete. |
| D7 | Delete project allowed when no dispatch exists or all dispatches are Cancelled. |
| D8 | DC format `PDC/{FY}/{NNNN}`, sequence per FY across all projects. |
| D9 | Receiver name and number are mandatory. |
| D10 | Non-serialized items out of scope. |
| D11 | Cancelled serials return to their original company and warehouse, and can be re-dispatched on any DC. |
| D12 | Re-dispatch after cancel needs no approval. |
| D13 | Moving to Complete or Dropped is blocked while a draft dispatch exists. |
| D14 | A Dropped project keeps its register number reserved; no re-creation with the same number. |
| D15 | A serial can be on only one confirmed DC. To re-dispatch it, the older DC must be cancelled first. |

---

## 13. Open items

None. All items from v0.2 are resolved (see D4, D14, D15).

---

## 14. Implementation notes for the build phase (not started)

- Reuse the existing `Project` model where possible. It has `customerName`, `customerMobile`, `siteAddress` (use for Location) and status. New fields needed: a **register number** (unique) and a **soft-delete** flag. Map Active / Complete / Dropped to the existing `ProjectStatus` values after checking the enum.
- New dispatch table and DC series, separate from `ProjectDispatch`, so legacy flows are untouched.
- Internal transfers and cancel returns must reuse the existing stock-move services so that ledgers stay consistent.
- Permissions go into `src/lib/rbac.ts`, not ad hoc component checks.
- Tests before build: confirm atomicity, cancel reversal to original warehouse, re-dispatch after cancel, multi-company transfer, picker visibility by status, delete guards.

---

## 15. Next steps

1. Approve v0.3 scope.
2. Build the implementation map as a separate step.

---

## 16. Implementation status (as of 2026-11-30)

| Area | Status | Notes |
|---|---|---|
| Schema and migration | Written, **not applied** | `prisma/migrations/20261130100000_project_dispatch_channel`. Needs a dev database. |
| Project master (create with mobile and location, soft delete) | Done in code | Create via `/api/projects/minimal`. Delete via `/api/simple-project-dispatch-projects/[id]`. |
| Active / Complete / Dropped | Done in code | Status switch via `/api/simple-project-dispatch-projects/[id]/status`. |
| Dispatch flow (search, scan, receiver, summary, confirm) | Done in code | Confirm needs a 10-digit receiver number. No approval step. |
| Cancel request and Super Admin decision | Done in code | Restock returns serials to recorded origin by internal transfer. |
| Roles | Done in code | Documentation Executive, Projects Manager, Super Admin. Warehouse removed from the channel. |
| Project list screen (all projects, all states) | **Not built** | Status and delete controls exist only on the dispatch detail page. |
| Browser verification | **Not done** | Needs a database and a signed-in user. |
| Automated tests | Pass | Full suite: 845 of 846 pass. The one failure (`uat.test.ts`, vendor management navigation) is in code this work did not touch. |

## 17. Open verification steps

1. Apply the migration to a dev database.
2. Sign in as Documentation Executive and walk through create, search, scan, receiver, summary, confirm.
3. Sign in as Projects Manager and request a cancel on a confirmed DC.
4. Sign in as Super Admin, approve the cancel, and confirm the serials are back at their origin warehouse.
5. Confirm a Complete or Dropped project does not appear in the dispatch picker.
