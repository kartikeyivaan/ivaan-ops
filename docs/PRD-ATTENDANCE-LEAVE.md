# Ivaan Ops — Attendance, Leave & Monthly Calculation PRD

**Document Type:** Product Requirements Document
**Project:** Ivaan Ops
**Status:** Draft v0.7 for review
**Version:** 0.7
**Date:** 2026-12-10
**Scope:** Selected staff only (per-user flag). Single office, static public IP. Delivered in **one phase**.
**Primary users:** Selected employees (self punch), staff without IvaanOps access (manual entry), Reporting Managers, HR, Super Admin
**Related:** `PRD-PROJECT-DISPATCH-CHANNEL.md` (format reference), `src/lib/rbac.ts` (roles and nav), `src/lib/audit.ts` (audit trail), `src/lib/notification-service.ts` (notifications)

---

## 1. Purpose

Ivaan Ops has no way to record who is at the office. This PRD defines an **attendance module for selected personnel**. They log in and log out **only from the office premises**, proven by **office IP and GPS geofence** on every punch, plus a **rotating QR code** shown at the office **when HR turns the QR requirement on**. With the QR requirement off, employees punch themselves in and out with IP and GPS alone.

The module also covers **correction requests**, **leave records with approval**, and a **monthly attendance calculation** that merges automatic punches and approved manual entries into a payable-days figure, with a report and export.

---

## 2. Goals

1. Let selected users **punch IN and OUT** from the office only. A punch is valid only when **IP and GPS pass**, and also the **QR** when the QR requirement is on.
2. Flag **late arrival** and **early departure** automatically.
3. Let employees **request corrections** for missed or wrong punches. Approved corrections become **manual log entries**, kept separate from automatic logs.
4. Record **leave** with a request-and-approve flow. No fixed leave schedule or quota.
5. Compute **monthly attendance per employee** from automatic and manual logs, holidays, weekly offs, leave, late and early marks, and unapproved absence.
6. Provide a **monthly report** and **CSV / Excel export**, with a month **finalize / lock** step.
7. Keep a full **audit trail**. Nothing is edited in place. Every change is a new, attributed record.

---

## 3. Non-Goals

- Payroll processing, salary amounts, payslips, tax or statutory deductions. The module outputs **payable days** only.
- Continuous or background location tracking. Location is read **only at the moment of a punch**.
- Biometric devices, face recognition or selfie capture (not in v1).
- Rotating shift rosters or night shifts. Each employee has **one fixed shift (start, end) and weekly off**, set individually, but there is no roster that changes by date.
- Leave quotas, accrual, carry-forward or encashment.
- Field or remote attendance outside the office. Out-of-office work is handled through a correction request.
- Overtime pay calculation. Extra hours are shown but not paid or credited.
- Native mobile app. v1 is a **mobile-friendly web page (PWA-ready)**.

---

## 4. Key Definitions

| Term | Meaning |
|---|---|
| **Attendance employee** | Anyone tracked for attendance. Two kinds: **Self-punch employee** (an IvaanOps user with `attendanceRequired = true`, set by Super Admin) and **Manual employee** (a person with **no IvaanOps login**, added by HR or Super Admin). |
| **Self-punch employee** | Uses IvaanOps to punch IN and OUT (IP, GPS, optional QR), raises corrections and leave, and sees their own record. |
| **Manual employee** | Does not use IvaanOps. Attendance and leave are **entered by HR or Super Admin**. No punch, no checks, no self-view. |
| **In-scope user** | Shorthand used in this PRD for a Self-punch employee. |
| **Punch** | One IN or OUT event, valid only if IP and GPS pass (and QR, when required). Time is **server time**, never the device clock. A day has **at most one IN and one OUT**. |
| **Auto log** | A punch recorded by the system through the three-check flow. |
| **Manual log** | A time entry created from an **approved correction request** or by a Super Admin manual entry. It carries a reason and approver. |
| **Day record** | The computed result for one user on one date, from all logs, holiday, weekly off and leave data. |
| **Declared holiday** | A date the office declares as a holiday. Paid, no deduction. |
| **Weekly off** | A weekday the office is closed (default Sunday). Paid, no deduction. |
| **Approved leave** | A leave request approved by the approver. Paid, no deduction. |
| **Very late arrival** | An IN later than shift start + the very-late limit (default **60 minutes**). The day is treated as a **Half Day**, not just a late mark (section 7.6). |
| **Unapproved absence** | A working day with no valid presence and no approved leave. Costs **1.25 days** (section 11). |
| **Month lock** | Super Admin finalizes a month. Records for that month become read-only until reopened. |

---

## 5. Roles and permissions

| Action | In-scope employee | Reporting Manager | HR | Super Admin |
|---|:---:|:---:|:---:|:---:|
| Punch IN / OUT | ✓ (self) | ✓ (if in scope) | — | ✓ (if in scope) |
| View own attendance, deductions and late / early remarks (live) | ✓ | ✓ | — | ✓ |
| View team attendance | — | ✓ (direct reports) | ✓ (all, read-only) | ✓ (all) |
| Raise correction request | ✓ (self) | ✓ (self) | — | ✓ (self) |
| Approve / reject correction | — | ✓ (direct reports) | ✓ (any, either-or with manager) | ✓ (any, and fallback) |
| Raise leave request | ✓ (self) | ✓ (self) | — | ✓ (self) |
| Approve / reject leave | — | ✓ (direct reports) | ✓ (any, either-or with manager) | ✓ (any, and fallback) |
| Manual log entry on behalf of someone (self-punch employees) | — | — | ✓ (reason required) | ✓ (reason required) |
| Add and manage **Manual employees**, enter their daily attendance and leave | — | — | ✓ | ✓ |
| Mark user in scope, set reporting manager | — | — | — | ✓ |
| Link a login to an attendance employee | — | — | ✓ | ✓ |
| Manage office location, IPs, company rules | — | — | — | ✓ |
| Set an employee's shift and weekly off (SELF employees) | — | — | — | ✓ |
| Manage holiday calendar | — | — | — | ✓ |
| Turn the QR requirement on or off | — | — | ✓ | ✓ |
| Show the QR display screen | — | — | — | ✓ (and the dedicated QR display login) |
| Monthly report view | Own row | Direct reports | All | All |
| Export monthly report | Own | Direct reports | All | All |
| Finalize / reopen month | — | — | — | ✓ |

**Decision (A1):** Read and export access to all in-scope users is given to **Super Admin and a new HR role**, not Accounts. The **HR** role does not exist in `src/lib/rbac.ts` yet and must be added (nav entry, role seed). HR can **view and export all**, **approve or reject** correction and leave requests, and **turn the QR requirement on or off**. Manager and HR approval is **either-or**: whichever acts first decides, and the other sees the request as decided. HR cannot approve its own requests. **HR can also enter manual logs, void manual logs and link a login to an attendance employee** for any employee and manage Manual employees, the same as Super Admin. **Limit:** only Super Admin can change a SELF employee's shift, reporting person, scope flag or join and exit dates; HR may link a login but nothing else on a SELF employee.
**Assumption (A2):** If an employee has no reporting manager, or the manager is on leave or is the applicant, approval falls back to any Super Admin. The approver can never approve their own request.

---

## 6. Setup (Super Admin)

### 6.1 Attendance employees and reporting line
- On the user admin screen, add **Attendance required** (on/off), **Reports to** (user, optional), and the employee's **shift start, shift end and weekly off days** (section 6.3).
- Turning attendance off keeps all past records. It stops new punches and removes the user from later months' reports (effective date recorded).
- Joining and exit dates are recorded so days outside employment are not counted as absence.

**Manual employees (no IvaanOps login)**
- HR or Super Admin adds them from the attendance admin screen: name, employee code, mobile (optional), designation, joining date, exit date, shift start, shift end, weekly off days, and an optional reporting person.
- They have no login, no punch screen, no corrections or leave requests, and no self-view.
- If a Manual employee later gets an IvaanOps login, HR or Super Admin can **link** the login and switch the person to Self-punch from an effective date. Earlier records stay as they are.
- Reports, monthly calculation, holidays, shift, weekly off and finalize work the same as for Self-punch employees, and each Manual employee is tagged "Manual" in reports.

### 6.2 Office location and network
| Field | Rule |
|---|---|
| Office name | Display only |
| Latitude, longitude | Office centre |
| Radius (metres) | Default **100 m** |
| Max GPS accuracy (metres) | Default **100 m**. Readings with a worse accuracy are rejected |
| Allowed public IPs / CIDR ranges | One or more static IPs. Must be set before attendance can be enabled |

Only **one office** in v1. The data model keeps a `locationId` so more sites can be added later without a migration of logs.

### 6.3 Shift and rules

**Per employee (set individually by Super Admin):**
| Setting | Default if blank | Notes |
|---|---|---|
| Shift start | 10:00 | Local time (Asia/Kolkata). Different for each employee |
| Shift end | 18:30 | Different for each employee |
| Weekly off days | Sunday | One or more days. Different for each employee |

Full-day and half-day thresholds **follow the employee's shift length**: full day = shift end − shift start, half day = half of that. They are not set per person.

**Company-wide (editable by Super Admin):**
| Setting | Default | Notes |
|---|---|---|
| Late grace (minutes) | **5** | IN after shift start + 5 minutes is **Late** |
| Early-out grace (minutes) | 0 | OUT before shift end − grace is **Early** |
| **Very-late limit (minutes)** | **60** | IN later than shift start + this limit makes the day a **Half Day** (section 7.6). Editable |
| Late / early marks per penalty | 3 | Every N marks in a month = one penalty |
| Penalty size (days) | 0.5 | Deducted from payable days per penalty |
| **Unapproved absence cost (days)** | **1.25** | **Editable** (for example 1.5 or 2). Applies to Absent days; half-day cost is half of this value |
| Correction window (days) | 7 | Last day on which a correction for a past date can be raised |
| Leave back-dating window (days) | 7 | Last day on which leave for a past date can be raised |

Changes apply **from the effective date forward** and never recompute a locked month. A per-employee shift change also takes effect from its effective date, and earlier dates keep the shift that applied then.

### 6.4 Holiday calendar
- Super Admin adds declared holidays (date, name, optional note). Holidays are **paid** with no deduction.
- A holiday that falls on a weekly off is still shown once and counts once.
- The calendar is organisation-wide (not per company).

### 6.5 QR requirement (optional)
- A single **"Require QR scan on punch"** switch controls the whole organisation. It is **off or on** at any time, set by **HR or Super Admin**.
- **On:** every punch needs IP, GPS and a valid QR. The QR display login must be in use.
- **Off:** employees punch IN and OUT themselves with IP and GPS only, with no scan step.
- A change takes effect for the next punch. Each change is audited (who, when, old and new value). Existing punches are not changed.
- Each punch stores whether QR was verified, so reports show the rule that applied on that day.

---

## 7. Punch flow (IN / OUT)

### 7.1 The three checks
**IP and GPS must always pass. QR must also pass when the QR requirement is on** (section 6.5). Any failure rejects the punch and shows the reason.

| # | Check | How it works | On failure |
|---|---|---|---|
| 1 | **IP** | Server reads the client IP from the platform-trusted header and matches it against the allowed list. | "Not on office network" |
| 2 | **GPS** | The browser reads GPS at the moment of the punch (`enableHighAccuracy`). Distance from the office centre must be within the radius, and accuracy within the limit. | "Outside office area" or "GPS accuracy too low" |
| 3 | **QR** (only when required) | The employee scans the QR on the office display screen. The QR holds a signed, time-limited token. The server validates signature and age. | "QR expired / invalid" |

Distance is calculated **on the server** from the coordinates sent. The client never decides pass or fail.

### 7.2 Rotating QR (when required)
- The QR token is `HMAC(secret, locationId + timeWindow)`, with a **30-second window**.
- The server accepts the current window and the **previous** one (about 10 seconds of tolerance for scanning).
- A token can be used **once per user per window** (replay by the same user is rejected). Different users may use the same window.
- The secret lives only on the server and can be rotated by Super Admin.
- When the QR requirement is **off**, the server does not ask for or check a token, and the punch is stored with `qrVerified = false`.

### 7.3 QR display screen and login
- A page (`/attendance/qr-display`) shows the current QR, a countdown and the office name, and is meant for the reception tablet or a monitor.
- It is opened with a **separate, dedicated login** (an "Attendance Display" account) that Super Admin creates. This login can open **only** the QR display page and nothing else in the app. It has no employee data, no punch rights, and no attendance flag.
- Super Admin can disable the login or reset its password at any time. Its sign-ins are audited.
- A Super Admin session can also open the page.
- The screen shows no employee data. If the QR requirement is off, the page says "QR not required" and shows no code.

### 7.4 Punch screen
1. The employee opens **Attendance** and sees today's status, IN time, OUT time, worked time, and flags.
2. Taps **Punch IN** or **Punch OUT**. The app asks for location permission. **If QR is required**, it then opens the camera to scan the QR. If not, the punch is sent straight away.
3. The result appears at once: **Recorded at HH:MM** with the flags, or the reason for rejection.
4. Rejected attempts are saved (user, time, reason, IP, coordinates) so Super Admin can investigate. They never count as presence.

### 7.5 Punch rules
- Each day allows **one IN and one OUT**. The system chooses the next punch type: IN first, then OUT.
- A second IN, or any punch after the OUT, is rejected: "Already punched in / out for today". A wrong punch is fixed through a correction request (section 8).
- **Worked time = OUT − IN.**
- A day with an IN and no OUT is **Incomplete**. It is **not** closed automatically. The employee must raise a correction (section 8). It counts as **absent** at month close if still uncorrected (section 11.4).
- Minimum gap between IN and OUT: 60 seconds (protects against double taps).
- The date boundary is **midnight local time**. Night shifts are not supported in v1.

### 7.6 Late, early and very-late flags
- **Late**: the IN is later than the employee's shift start + late grace (default 5 minutes), up to the very-late limit.
- **Very late**: the IN is **more than 60 minutes** after shift start (limit editable). The day is considered a **Half Day** (section 10). It is shown as "Very late" and is **not** also counted as a late mark, so the employee is not penalised twice.
- **Early**: the OUT is earlier than the employee's shift end − early grace, and the day has an OUT.
- A very-late day is covered at no cost only if the employee has **approved half-day leave** for the first half (section 9). Otherwise it costs the unapproved half-day amount (U ÷ 2).
- Flags are computed from the **effective logs** (auto plus approved manual), so a corrected punch removes or adds a flag.
- A day that is Approved Leave, Holiday or Weekly Off carries no flags.

---

## 8. Correction requests and manual logs

### 8.1 Who and when
- An in-scope employee raises a correction for **their own** date within the correction window (default 7 days). Past that, only Super Admin can create a manual entry.
- Not allowed on a **locked month**. Super Admin must reopen the month first.

### 8.2 Request fields
| Field | Required | Rule |
|---|:---:|---|
| Date | Yes | Today or earlier, inside the window |
| Type | Yes | Missing IN · Missing OUT · Wrong IN time · Wrong OUT time · Forgot to punch (full day present) · Worked outside office |
| Proposed IN / OUT time | As needed | Local time. OUT must be after IN |
| Reason | Yes | Free text, minimum 10 characters |
| Attachment | No | Optional proof (image or PDF) |

### 8.3 Approval
1. The request goes to the **reporting manager** (or Super Admin by fallback, A2). It appears in the **Approvals** inbox and as a notification.
2. The approver approves or rejects with a comment. Rejection needs a comment.
3. On approval, the system writes a **manual log** (source = MANUAL) with the proposed times, a link to the request and the approver. Original auto logs are **kept untouched**.
4. The day record and flags are recomputed. The employee is notified.
5. A pending request can be withdrawn by the employee.

### 8.4 HR / Super Admin manual entry

**For Self-punch employees:** HR or Super Admin can add a manual log for any date in an open month, with a **mandatory reason**. It follows the same record shape (source = MANUAL, entered by the HR or Super Admin user).

**For Manual employees (no IvaanOps login), attendance is entered only this way:**
- A **Daily sheet** screen lists all active Manual employees for a chosen date. For each person HR or Super Admin enters one of:
  - **Present** with IN time and OUT time,
  - **Leave** (full day, first half or second half), recorded as approved,
  - **Absent**.
- A **Month grid** screen allows the same entry across dates for faster catch-up, and **bulk fill** (for example the same IN and OUT times for several employees and dates).
- Weekly offs and declared holidays are filled in automatically and need no entry.
- Late, early and very-late flags are computed from the entered times, using the employee's own shift, exactly as for punched times.
- A reason is required for any entry **older than the correction window** and for any edit of an existing entry.
- **No unmarked days:** a working day with no entry shows as **Not entered**. A month **cannot be finalized** while any Manual employee has a Not entered day. This stops forgotten entries from silently becoming 1.25-day deductions.
- Leave for a Manual employee is recorded directly as approved, with the entering user as approver. It is audited like any other leave decision.
- Edits are made by voiding the old entry and creating a new one. The history stays visible.

Manual entries are visibly marked in every report and the day detail (an "M" tag).

### 8.5 Conflict rules
- Because a day has one IN and one OUT, an approved manual IN or OUT **replaces** the auto IN or OUT of the same type for calculation, and both stay visible.
- A manual log never deletes an auto log. To cancel a manual log, HR or Super Admin voids it (reason required). The void is an audit event, and the day is recomputed.

---

## 9. Leave: record and approval

### 9.1 Model
- **No fixed leave schedule or quota.** An employee may request leave for any working day.
- **All approved personal absence is paid** (no deduction).
- **Declared office holidays are paid** (no deduction).
- A single leave type is used in v1, with a free-text **reason category** for reporting (Personal, Medical, Family, Other). There is no paid / unpaid split, because every approved leave is paid.

### 9.2 Request fields
| Field | Required | Rule |
|---|:---:|---|
| From date, To date | Yes | A range. Past dates allowed inside the back-dating window |
| Day part | Yes | Full day, First half, Second half (half-day only for a single date) |
| Reason category | Yes | Personal · Medical · Family · Other |
| Reason | Yes | Free text, minimum 10 characters |

- Weekly offs and declared holidays inside the range are **skipped** and not counted as leave days.
- Overlap with an existing pending or approved leave for the same date is blocked.
- A day that already has valid presence cannot also carry full-day leave. A half-day leave can combine with a half-day of presence.

### 9.3 Approval
1. The request goes to the reporting manager (A2 fallback). It appears in **Approvals** and notifies the approver.
2. Approved leave becomes **Approved Leave** on each date. Rejected or withdrawn leave has no effect.
3. An approved leave can be **cancelled** by the employee before it starts, or by Super Admin at any time (reason required). Cancelling a past, unattended day turns it into an unapproved absence.
4. **Retro conversion:** an unapproved absence inside the back-dating window can be converted by raising a leave request for that date. Once approved, the 1.25-day cost no longer applies.

### 9.4 Leave record
A leave register lists every request with status (Pending, Approved, Rejected, Withdrawn, Cancelled), approver, decision time and comment. It feeds the monthly report.

---

## 10. Day status

For each in-scope user and date within employment, the day record is computed in this order:

| Order | Condition | Day status | Counts as |
|:---:|---|---|---|
| 1 | Declared holiday | **Holiday** | Paid |
| 2 | Weekly off (the employee's own weekly off days) | **Weekly Off** | Paid |
| 3 | Approved full-day leave | **Leave** | Paid |
| 4 | Worked hours ≥ full-day minimum (the employee's shift length) **and** IN not very late | **Present** | Paid |
| 5 | Worked hours ≥ half-day minimum (half the shift length), **or** IN very late (more than 60 minutes) | **Half Day** | Half paid, the other half follows 11.3 |
| 6 | Otherwise | **Absent** | Unapproved absence (11.2) |

- **Worked hours** come from effective logs (auto plus approved manual).
- A holiday or weekly off with presence is still a paid day. Hours worked on those days are shown but earn no extra credit (v1).
- Approved half-day leave plus a half day of presence = a full paid day. This includes a very-late arrival covered by approved first-half leave.
- A very-late arrival can never produce more than a Half Day. If worked hours are also below the half-day minimum, the day is **Absent**.
- Dates before the joining date or after the exit date are **Not Applicable**.

---

## 11. Monthly calculation

### 11.1 Inputs
Effective logs, declared holidays, weekly offs, approved leave, shift rules and the user's employment dates, for one calendar month.

### 11.2 Unapproved absence
A day with status **Absent** and no approved leave costs **1.25 days** by default, that is 1 day not paid plus a 0.25-day penalty. The value is an **editable setting** (section 6.3). Every figure below uses the current setting value, written as **U** (default 1.25).

### 11.3 Half-day handling
**An unapproved half day costs exactly half of an unapproved full day**, that is **U ÷ 2** (0.625 at the default 1.25). If the admin changes U, the half-day cost follows.

| Case | Cost |
|---|---|
| Half Day from worked hours (≥ half-day minimum, below full) with **no** approved half leave | **U ÷ 2** |
| Half Day from a **very-late arrival** (more than 60 minutes) with **no** approved half leave | **U ÷ 2** |
| Half Day with approved half-day leave | No cost |

**Decision (A3):** half-day cost = half of the unapproved-absence cost.

### 11.4 Incomplete days
A day with an IN and no OUT, with no correction, is treated as **Absent** at month close, and costs U days (1.25 at the default). The employee sees it flagged during the month so it can be corrected inside the window. This pushes timely corrections, and removes any need for automatic OUT times.

### 11.5 Late and early penalty
- Count all **Late** and **Early** flags in the month, **one combined total**: a late arrival and an early departure on the same day count as **2 marks**, on days that are Present or Half Day. **Very-late** days are not counted here, because they already cost a half day (section 7.6).
- Every **N marks** (default 3) costs **0.5 day**. The remainder carries no cost and does not roll over to the next month.
- Example: 7 marks with N = 3 gives 2 penalties = 1.0 day.

### 11.6 Payable days

```
Calendar days                          = days in the month inside employment
Paid days (no deduction)               = Present + Leave + Holiday + Weekly Off
Half-day credit                        = 0.5 per Half Day
Deductions
  Unapproved absence                   = U × Absent days
  Unapproved half-day                  = (U ÷ 2) × Half Days without approved half leave
  Late / early penalty                 = 0.5 × floor(marks ÷ N)

Payable days = Calendar days − (all deductions)
Payable days is never below 0
```

- **Present, Leave, Holiday, Weekly Off** days are paid in full.
- A Half Day's uncovered half is the 0.625 deduction. Its covered half is paid.
- The monthly summary lists every figure, so any payable-days number can be traced to specific days.

### 11.7 Worked example (30-day month)
| Item | Value |
|---|---:|
| Weekly offs (Sundays) | 4 |
| Declared holidays | 1 |
| Approved leave days | 2 |
| Present days | 20 |
| Half days (no approved half leave) | 1 |
| Absent days | 2 |
| Late / early marks | 4 |
| Deductions (U = 1.25) | 2 × 1.25 = 2.5 · 1 × 0.625 = 0.625 · floor(4÷3) × 0.5 = 0.5 → **3.625** |
| **Payable days** | 30 − 3.625 = **26.375** |

### 11.8 Month states
- **Open**: figures recompute live from logs, requests and leave, as of the current India (IST) date.
  - Days **after today** are **Upcoming**: neither paid days nor deductions, shown as **UP** ("Upcoming") in the daily grid and self-view. **Today** with no punch yet is also Upcoming until the day ends, and today with an IN only stays **Incomplete** without a deduction. Past days are judged normally (no punch = Absent, U days).
  - **Projected payable days** = calendar days minus the deductions so far, so Upcoming days are assumed paid. The figure falls only as absences, half days and penalties actually occur.
  - Future holidays, weekly offs and approved leave keep their own status. Late/early marks come only from days with punches, never from Upcoming days.
- **Finalized**: Super Admin locks the month, **only after the month has fully ended** (any month on or after the current IST month is rejected with `MONTH_NOT_ENDED`, HTTP 409; the Finalize button is disabled with an explanation). Finalizing is also blocked while any Manual employee has a Not entered day, section 8.4. Finalize judges every day (no Upcoming): an Incomplete day becomes Absent and a day with no punch is Absent. The worked example in 11.7 uses these closing rules. A snapshot of every employee's figures is stored. Edits, corrections and leave decisions for the month are blocked.
- **Reopened**: Super Admin reopens with a reason. Changes are made and the month is finalized again. Every lock and reopen is audited, and previous snapshots are kept.

---

## 12. Reports and export

### 12.1 Reports
| Report | Contents |
|---|---|
| **Monthly summary** | One row per employee: present, half days, leave, holidays, weekly offs, absent, late marks, early marks, deductions, **payable days**, month state |
| **Daily grid** | Employee × date matrix with status codes (P, H, L, HOL, WO, A, I for incomplete, UP for upcoming days in an open month) and an "M" tag where a manual log is in effect |
| **Employee month detail** | Every date with IN, OUT, worked time, flags, source (Auto / Manual), leave or holiday note |
| **Late and early report** | Dates, times and counts per employee |
| **Leave register** | All leave requests in a period with status and approver |
| **Corrections register** | All correction requests with status, original and approved times |
| **Rejected punch log** | Failed attempts with reason, IP and distance (Super Admin) |

Filters: month, employee, reporting manager, status.

### 12.2 Export
- **CSV** and **Excel (.xlsx)** for the monthly summary, daily grid and employee detail, using the existing report export utility pattern.
- The export header carries month, generated-by, generated-at and the **month state** (Open exports are watermarked "Provisional").
- Exports respect the role rules in section 5. **HR** and **Super Admin** can export all in-scope users.

### 12.3 Employee self-view

Every in-scope employee sees **their own** record at any time, without asking a manager. The view is live for an open month and shows the final snapshot for a finalized month.

| Section | What the employee sees |
|---|---|
| **Today** | IN time, OUT time, worked time, status, and any flag raised so far |
| **Daily record** | For each date of the month: status (Present, Half Day, Leave, Holiday, Weekly Off, Absent, Incomplete, Upcoming), IN, OUT, worked time, source (Auto or Manual "M"), and a **remark** such as "Late 12 min", "Very late 75 min, half day", "Early 20 min", "Incomplete, correction needed" |
| **Late / early remarks** | A list of all marks this month with date, minutes late or early, and the running count toward the penalty (for example "2 of 3 marks") |
| **Deductions** | A line-by-line breakdown: each absent day (U), each half day (U ÷ 2), each late / early penalty (0.5), with the **date and reason** for every line, and the total deducted |
| **Payable days** | Calendar days, paid days, total deductions, and the **projected payable days** for the month |
| **Requests** | Own corrections and leave with status and approver comment |

- Deductions and payable days are labelled **Provisional** until the month is finalized.
- In an open month, days after today (and today before the first punch) show as **Upcoming** with that text, not as Absent, and are not deducted. The projected payable days assume Upcoming days are paid (section 11.8).
- Each deduction line links to the day, from which the employee can raise a correction or leave request when still inside the window.
- The employee **cannot** see any other employee's record. Managers see direct reports only, HR and Super Admin see all (section 5).

---

## 13. Data model (proposed)

New Prisma models. Names are indicative.

| Model | Purpose | Key fields |
|---|---|---|
| `AttendanceSettings` | Single settings row | **qrRequired**, late and early grace, unapproved absence cost, penalty rules, windows |
| `AttendanceLocation` | Office | name, lat, lng, radiusM, maxAccuracyM, allowedIps[], qrSecretVersion |
| Role `Attendance Display` (on `User`) | Dedicated QR display login | The account has no attendance employee record and one allowed page |
| `AttendanceEmployee` | Everyone tracked for attendance | id, **userId (nullable, unique)**, mode (SELF / MANUAL), name, employeeCode, mobile, designation, reportsToId, joinDate, exitDate, shiftStart, shiftEnd, weeklyOffDays[] (with effective-from history). Manual employees have no `userId` |
| `AttendanceHoliday` | Declared holidays | date (unique), name |
| `AttendancePunch` | Auto and manual logs | employeeId, type (IN/OUT), at, source (AUTO/MANUAL), locationId, lat, lng, accuracyM, ip, correctionId?, createdById, voidedAt?, voidReason? |
| `AttendanceAttempt` | Rejected punches | employeeId, at, ip, lat, lng, failedCheck, reason |
| `AttendanceCorrection` | Correction request | employeeId, date, type, proposedIn, proposedOut, reason, attachmentUrl, status, approverId, decidedAt, decisionComment |
| `AttendanceLeave` | Leave request | employeeId, fromDate, toDate, dayPart, category, reason, status, approverId, decidedAt, decisionComment |
| `AttendanceLeaveDay` | One row per leave date | leaveId, employeeId, date, dayPart (unique on employee+date for approved) |
| `AttendanceDayEntry` | Daily mark for Manual employees | employeeId, date, status (PRESENT / LEAVE / ABSENT), dayPart, inAt, outAt, reason, enteredById, voidedAt?. PRESENT entries also write MANUAL punches |
| `AttendanceMonth` | Month state | month, state (OPEN/FINALIZED), finalizedById, finalizedAt |
| `AttendanceMonthSnapshot` | Finalized figures | month, employeeId, all counts, deductions, payableDays, version |

Notes:
- All timestamps are stored UTC. Display and day boundaries use **Asia/Kolkata**.
- `AttendancePunch` rows are **append-only**. Voids set `voidedAt`. Nothing is deleted.
- A new notification type and the **Approvals** inbox cover correction and leave decisions.
- Migration follows the repo's timestamped-folder convention under `prisma/migrations`.

---

## 14. API (proposed)

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/attendance/punch` | Body: lat, lng, accuracy, and qrToken only when QR is required. Server decides IN or OUT and validates IP, GPS and (if required) QR |
| GET | `/api/attendance/me` | Today's state, flags, this month's summary |
| GET | `/api/attendance/qr` | Current QR token (QR display login or Super Admin only) |
| GET/POST | `/api/attendance/corrections` | List and raise |
| POST | `/api/attendance/corrections/[id]/decision` | Approve or reject |
| POST | `/api/attendance/corrections/[id]/withdraw` | Withdraw |
| POST | `/api/attendance/manual-entries` | Manual log for any employee (HR or Super Admin) |
| GET/POST/PUT | `/api/attendance/employees` | Add and manage attendance employees, including Manual employees (HR or Super Admin) |
| GET/PUT | `/api/attendance/daily-sheet` | Read and save a day's entries for Manual employees |
| POST | `/api/attendance/punches/[id]/void` | Void a manual log (HR or Super Admin) |
| GET/POST | `/api/attendance/leaves` | List and raise |
| POST | `/api/attendance/leaves/[id]/decision` | Approve or reject |
| POST | `/api/attendance/leaves/[id]/cancel` | Cancel |
| GET/POST/DELETE | `/api/attendance/holidays` | Holiday calendar |
| GET/PUT | `/api/attendance/settings` | Rules and location (Super Admin) |
| PUT | `/api/attendance/settings/qr-required` | QR on or off (HR or Super Admin) |
| POST | `/api/attendance/display-account` | Create, disable or reset the QR display login (Super Admin) |
| GET/PUT | `/api/attendance/employees/[id]` | Scope flag, reports-to, dates, shift, weekly off, link a login. HR may link a login; the other fields of a SELF employee are Super Admin only |
| GET | `/api/attendance/reports/monthly` | Monthly summary (`?month=YYYY-MM`) |
| GET | `/api/attendance/reports/daily` | Daily grid |
| GET | `/api/attendance/reports/export` | CSV or XLSX (`format`, `report`, `month`) |
| POST | `/api/attendance/months/[month]/finalize` | Lock |
| POST | `/api/attendance/months/[month]/reopen` | Reopen with reason |

All routes check session, in-scope flag and role rules in section 5. Responses follow `src/lib/api-response.ts`.

---

## 15. Screens

| Screen | Path | Users |
|---|---|---|
| Attendance home (punch, today, month, remarks, deductions) | `/attendance` | In-scope employees |
| My corrections and leave | `/attendance/requests` | In-scope employees |
| Team attendance | `/attendance/team` | Managers, HR, Super Admin |
| Daily sheet and month grid (Manual employees) | `/attendance/manual` | HR, Super Admin |
| Monthly report | `/attendance/reports` | Managers, HR, Super Admin |
| QR display | `/attendance/qr-display` | QR display login, Super Admin |
| Attendance admin: settings, location, holidays, in-scope users, per-employee shift and weekly off | `/admin/attendance` | Super Admin |
| Approvals | `/approvals` (new tabs) | Approvers |

Design notes:
- The punch screen is **mobile first**: one large button, scan step, clear success or failure result.
- Status colours: Present, Half Day, Leave, Holiday and Absent each get a consistent colour and a text label, so colour is never the only signal.
- Reuse the existing QR scanning libraries already in the project (`html5-qrcode`, `jsqr`).

---

## 16. Audit and notifications

- **Audited events** (who, when, before and after): scope flag change, reporting line change, settings change, holiday add or remove, manual entry, void, correction decision, leave decision, leave cancel, month finalize and reopen, QR requirement on or off, QR display login create, disable and reset.
- Rejected punch attempts are stored in `AttendanceAttempt`, not in the audit log.
- **Notifications:** request raised (to approver), request decided (to employee), month finalized (to in-scope users), unclosed day reminder (next morning, to the employee).

---

## 17. Security and privacy

- **IP source:** the IP is read only from the hosting platform's trusted forwarded header. Client-supplied headers are ignored. The number of trusted proxies in front of the app is set with `ATTENDANCE_TRUSTED_PROXY_HOPS` (default 1; use 2 behind a CDN plus the host), and the admin page shows the IP the server detects so setup can be verified.
- **Spoofing:** GPS can be faked on a rooted or developer-modified device. The IP and rotating QR checks are the backstop. The attempt log records distance and IP for review.
- **Time:** only server time is recorded. The device clock is never trusted.
- **Location privacy:** location is read only when the employee taps a punch. Coordinates are stored with the punch and shown only to the employee, their manager and Super Admin. A short notice appears on first use.
- **Legal:** this stores personal location data. A consent line on first use and a retention rule (default: keep for 3 years, then archive) are required. Confirm with the company's counsel under the DPDP Act, 2023.
- **QR secret** is held server-side and is rotatable. The QR display login has a hashed password, one allowed page, and can be disabled.
- Rate limit: 10 punch attempts per user per 10 minutes.

---

## 18. Edge cases

| Case | Behaviour |
|---|---|
| IP passes, GPS permission denied | Rejected: "Location permission required" |
| On office WiFi with a VPN or mobile data hotspot | IP mismatch, rejected |
| QR screen offline while QR is required | Employees cannot punch. HR or Super Admin can switch the QR requirement off so staff punch with IP and GPS only, or Super Admin enters manual logs, or corrections are approved afterwards |
| Office IP changes | Super Admin updates the allowed list. Until then punches fail |
| Employee forgets OUT | Day is Incomplete. Correction needed inside the window, else Absent at close |
| Employee punches IN twice, or punches after OUT | Rejected. Correction request if the first punch was wrong |
| Employee shift changes mid-month | Each date uses the shift in effect on that date |
| Leave requested on a day that already has presence | Blocked for full-day leave |
| Holiday declared after leave was approved | The day becomes a Holiday. Leave on it is voided and not counted |
| Employee moves out of scope mid-month | Days after the effective date are Not Applicable |
| Approver leaves or is deactivated | Pending requests move to Super Admin |
| Reporting manager is the applicant | Falls back to Super Admin |
| Daylight or timezone concerns | Fixed Asia/Kolkata. No DST in India |
| Manual employee day left blank | Shows Not entered. Finalize is blocked until HR or Super Admin marks it |
| Manual employee given an IvaanOps login | HR or Super Admin links it and switches to Self-punch from an effective date |
| Month finalized, then a late correction | Blocked until Super Admin reopens |

---

## 19. Acceptance criteria (summary)

1. A punch succeeds only when IP and GPS pass, and QR too when the QR requirement is on. It fails with a clear reason otherwise.
1a. HR can switch the QR requirement on or off. With it off, an employee punches with no scan step. Every change is audited.
1b. The QR display login can open the QR page only.
1c. A correction or leave request can be decided by the reporting manager or by HR, whichever acts first. Nobody approves their own request.
2. When QR is required, QR codes older than the accepted window are rejected. A token cannot be replayed by the same user.
3. Late and early flags follow the grace settings and update when a correction is approved.
4. An approved correction creates a manual log. The original auto log remains visible and unchanged.
5. A correction or leave request cannot be approved by its own applicant.
6. Approved leave, declared holidays and weekly offs never produce a deduction.
7. An Absent day with no approved leave deducts exactly the configured amount (**1.25 days** by default). Changing the setting to 1.5 or 2 changes new calculations, never a locked month.
7c. An IN more than 60 minutes after shift start makes the day a Half Day. It costs U ÷ 2 unless approved half-day leave covers it, and it is not also counted as a late mark.
7d. An unapproved half day always costs exactly half of the configured unapproved full-day amount.
7e. An employee sees their own daily record, late / early remarks and an itemised deduction list with reasons, and cannot open another employee's record.
7a. Late and early are judged against **each employee's own shift** with a 5-minute grace by default.
7b. A second IN, or a punch after OUT, on the same day is rejected.
8. The worked example in 11.7 reproduces **26.375 payable days**.
9. A finalized month rejects edits. Reopen requires a reason and keeps the prior snapshot.
10. The monthly export matches the on-screen report row for row, with the month state labelled.
11. Every state change appears in the audit trail with user and time.
12. HR and Super Admin can add a Manual employee, mark their day as Present with times, Leave or Absent, and see them in the monthly report and export tagged "Manual".
13. A Manual employee's late, early, very-late and payable days follow the same rules as a punched employee.
14. Finalizing a month is blocked while any Manual employee has a Not entered working day.
15. HR can enter a manual log for any employee, and it is audited with a reason.

---

## 20. Decisions and open questions

### 20.1 Decided (from review)
| # | Decision |
|---|---|
| D1 | Scope is a **per-user flag**, set by Super Admin |
| D2 | Approver is the **reporting manager**, Super Admin as fallback. A person never approves their own request |
| D3 | One office with a **static public IP**. IP and GPS are required on every punch. The **rotating QR is optional**, required only when HR or Super Admin turns it on |
| D4 | Unapproved absence costs **1.25 days by default**, **editable** (for example 1.5 or 2). Half-day cost is half of it (0.625) |
| D5 | **Shift start, shift end and weekly off are set per employee.** Late grace is **5 minutes** by default |
| D6 | Weekly off default is **Sunday** |
| D7 | Late and early: **every 3 marks = 0.5 day**, both numbers editable |
| D8 | **One IN and one OUT per day** |
| D9 | QR display is a **tablet** at reception, used with a **separate dedicated login**. Location data is kept for **3 years** |
| D10 | A new **HR role** (not Accounts) can view and export all in-scope staff, approve corrections and leave either-or with the manager, and turn the QR requirement on or off |
| D11 | Holidays and weekly offs are always paid. There is no sandwich rule |
| D12 | Each employee sees **their own** daily record, late / early remarks and itemised deductions at any time |
| D13 | An IN **more than 60 minutes** after shift start (limit editable) makes the day a **Half Day**. An unapproved half day always costs **half** of the unapproved full day |
| D14 | A manager is **not** notified when someone is late. Reports only |
| D15 | Super Admin attendance applies **only if the flag is set** on that user |
| D17 | Staff who do not use IvaanOps are **Manual employees**. HR and Super Admin enter their attendance and leave. No punch, checks or self-view |
| D18 | **HR can enter manual logs**, the same as Super Admin |
| D19 | The QR requirement is **organisation-wide only**, not per employee |
| D20 | A **very-late day is not part of the 3-mark count**. It costs only the half day |
| D21 | Location data: **consent line on first use, 3-year retention**. Accepted as is |
| D16 | Late and early marks use **one combined count**. A late arrival plus an early departure is 2 marks |

### 20.2 Still open
None. All earlier questions are decided in section 20.1.

---

## 21. Out of scope for v1 (future)

Multiple offices, field attendance with project-site geofences, selfie or biometric proof, shift rosters and night shifts, leave quotas and accrual, overtime credit, payroll file integration, a native mobile app, and WhatsApp or SMS reminders.

---

## 22. Delivery

Delivered in **one phase** in this build order, with no partial release:

1. Data model, settings, scope flags, Manual employees, per-employee shift and weekly off, HR role, holiday calendar.
2. Punch engine: IP, GPS, optional QR token, QR requirement switch, and the display login and screen.
3. Day-status engine and the monthly calculation, with unit tests for 11.7 and each rule in section 11.
4. Correction requests, manual logs and leave, with Approvals inbox integration.
5. Reports, export and month finalize / reopen.
6. UAT against section 19, plus a pilot with a few in-scope users before enabling for all.

Exit gate: all section 19 criteria pass, and the pilot month's payable days match a hand calculation for every pilot user.
