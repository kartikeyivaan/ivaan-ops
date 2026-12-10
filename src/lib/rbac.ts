export const ROLES = {
  SUPER_ADMIN: "Super Admin",
  SALES_MANAGER: "Sales Manager",
  SALES_EXECUTIVE: "Sales Executive",
  PROJECTS_MANAGER: "Projects Manager",
  PROJECTS_SALES_EXECUTIVE: "Projects Sales Executive",
  WAREHOUSE: "Warehouse",
  PURCHASE: "Purchase",
  ACCOUNTS: "Accounts",
  SERVICE_EXECUTIVE: "Service Executive",
  DOCUMENTATION_EXECUTIVE: "Documentation Executive",
  HR: "HR",
  ATTENDANCE_DISPLAY: "Attendance Display",
} as const;

export type RoleName = (typeof ROLES)[keyof typeof ROLES];

export const ALL_ROLES: RoleName[] = Object.values(ROLES);

/**
 * Every role except the dedicated QR display login. Use for any screen a normal
 * employee may open. "Attendance Display" may open the QR display page only
 * (enforced in src/middleware.ts).
 */
export const STAFF_ROLES: RoleName[] = ALL_ROLES.filter(
  (role) => role !== ROLES.ATTENDANCE_DISPLAY,
);

export const ATTENDANCE_DISPLAY_HOME = "/attendance/qr-display";

/** Path prefixes the Attendance Display role may reach (pages and APIs). */
export const ATTENDANCE_DISPLAY_ALLOWED_PATHS = [
  "/attendance/qr-display",
  "/api/attendance/qr",
  "/api/auth",
  "/change-password",
  "/api/users/me/password",
] as const;

/** True when the role list is the dedicated QR display login (and nothing else). */
export function isAttendanceDisplayOnly(userRoles: string[]): boolean {
  return (
    userRoles.includes(ROLES.ATTENDANCE_DISPLAY) &&
    !userRoles.some((role) => role !== ROLES.ATTENDANCE_DISPLAY)
  );
}

export function canAttendanceDisplayAccessPath(pathname: string): boolean {
  return ATTENDANCE_DISPLAY_ALLOWED_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}

export const NAV_GROUPS = [
  "Overview",
  "Sales",
  "Projects",
  "Inventory",
  "Purchase",
  "Reports",
  "Accounts",
  "Documents",
  "Attendance",
  "Admin",
] as const;

export type NavGroup = (typeof NAV_GROUPS)[number];

export type NavItem = {
  label: string;
  href: string;
  group: NavGroup;
  roles: RoleName[];
};

export const NAV_ITEMS: NavItem[] = [
  { label: "Dashboard", href: "/dashboard", group: "Overview", roles: STAFF_ROLES },
  { label: "Tasks", href: "/tasks", group: "Overview", roles: STAFF_ROLES },
  { label: "Help & Learning", href: "/help", group: "Overview", roles: STAFF_ROLES },
  {
    label: "Approvals",
    href: "/approvals",
    group: "Overview",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.PROJECTS_MANAGER,
      ROLES.PURCHASE,
      ROLES.ACCOUNTS,
      ROLES.HR,
    ],
  },
  {
    label: "Customers",
    href: "/sales/customers",
    group: "Sales",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.PURCHASE,
      ROLES.ACCOUNTS,
    ],
  },
  {
    label: "Quotations",
    href: "/sales/quotations",
    group: "Sales",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.ACCOUNTS,
    ],
  },
  {
    label: "Proforma Invoices",
    href: "/sales/proforma-invoices",
    group: "Sales",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.ACCOUNTS,
    ],
  },
  {
    label: "Pending Dispatch",
    href: "/sales/pending-dispatches",
    group: "Sales",
    roles: [ROLES.SUPER_ADMIN, ROLES.SALES_MANAGER, ROLES.SALES_EXECUTIVE],
  },
  {
    label: "Projects",
    href: "/projects/proposals",
    group: "Projects",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.PROJECTS_MANAGER,
      ROLES.PROJECTS_SALES_EXECUTIVE,
    ],
  },
  {
    label: "Project Dispatch",
    href: "/projects/dispatch",
    group: "Projects",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.PROJECTS_MANAGER,
      ROLES.WAREHOUSE,
    ],
  },
  {
    label: "Projects Quotation",
    href: "/projects/quotations",
    group: "Projects",
    roles: [ROLES.SUPER_ADMIN],
  },
  {
    label: "Project Enquiries",
    href: "/projects/enquiries",
    group: "Projects",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.PROJECTS_MANAGER,
      ROLES.PROJECTS_SALES_EXECUTIVE,
    ],
  },
  {
    label: "Service",
    href: "/service",
    group: "Projects",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.PROJECTS_MANAGER,
      ROLES.PROJECTS_SALES_EXECUTIVE,
      ROLES.SERVICE_EXECUTIVE,
    ],
  },
  {
    label: "Inventory",
    href: "/inventory",
    group: "Inventory",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.PURCHASE,
      ROLES.ACCOUNTS,
    ],
  },
  {
    label: "Manual Stock Entry",
    href: "/inventory/manual-stock",
    group: "Inventory",
    roles: [ROLES.SUPER_ADMIN],
  },
  {
    label: "Available Serials",
    href: "/inventory/available-serials",
    group: "Inventory",
    roles: [ROLES.SUPER_ADMIN],
  },
  {
    label: "Inventory Audit",
    href: "/inventory/audits",
    group: "Inventory",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.WAREHOUSE,
      ROLES.PURCHASE,
      ROLES.SALES_MANAGER,
    ],
  },
  {
    label: "QR History",
    href: "/inventory/qr-history",
    group: "Inventory",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.WAREHOUSE,
      ROLES.PURCHASE,
      ROLES.DOCUMENTATION_EXECUTIVE,
      ROLES.SALES_EXECUTIVE,
    ],
  },
  {
    label: "Inwarded Lots",
    href: "/accounts/inwarded-lots",
    group: "Inventory",
    roles: [ROLES.SUPER_ADMIN, ROLES.ACCOUNTS, ROLES.DOCUMENTATION_EXECUTIVE],
  },
  {
    label: "Product In / Out",
    href: "/inventory/product-movements",
    group: "Inventory",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.PURCHASE,
      ROLES.ACCOUNTS,
    ],
  },
  {
    label: "Stock Timeline",
    href: "/sales/inventory-timeline",
    group: "Inventory",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.PURCHASE,
    ],
  },
  {
    label: "Safety Stock",
    href: "/inventory/safety-stock",
    group: "Inventory",
    roles: [ROLES.SUPER_ADMIN, ROLES.PURCHASE, ROLES.SALES_MANAGER],
  },
  {
    label: "Dispatch",
    href: "/inventory/dispatches",
    group: "Inventory",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.ACCOUNTS,
    ],
  },
  {
    label: "Purchase",
    href: "/purchase",
    group: "Purchase",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.PURCHASE,
      ROLES.WAREHOUSE,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.PROJECTS_MANAGER,
      ROLES.PROJECTS_SALES_EXECUTIVE,
    ],
  },
  {
    label: "Reports",
    href: "/reports",
    group: "Reports",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.PURCHASE,
      ROLES.ACCOUNTS,
    ],
  },
  {
    label: "Products",
    href: "/masters/products",
    group: "Reports",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
      ROLES.WAREHOUSE,
      ROLES.PURCHASE,
      ROLES.ACCOUNTS,
    ],
  },
  {
    label: "Banking",
    href: "/banking",
    group: "Accounts",
    roles: [ROLES.SUPER_ADMIN, ROLES.ACCOUNTS],
  },
  {
    label: "Daily Receipts",
    href: "/sales/daily-receipts",
    group: "Accounts",
    roles: [ROLES.SUPER_ADMIN, ROLES.ACCOUNTS, ROLES.SALES_EXECUTIVE],
  },
  {
    label: "PI Payments",
    href: "/accounts/payments",
    group: "Accounts",
    roles: [ROLES.SUPER_ADMIN, ROLES.ACCOUNTS],
  },
  {
    label: "Invoice Queue",
    href: "/accounts/invoice-queue",
    group: "Accounts",
    roles: [ROLES.SUPER_ADMIN, ROLES.ACCOUNTS],
  },
  {
    label: "Refunds",
    href: "/accounts/refunds",
    group: "Accounts",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.ACCOUNTS,
      ROLES.SALES_MANAGER,
      ROLES.SALES_EXECUTIVE,
    ],
  },
  {
    label: "Stock Transfers",
    href: "/accounts/stock-transfers",
    group: "Accounts",
    roles: [ROLES.SUPER_ADMIN, ROLES.ACCOUNTS],
  },
  {
    label: "Documentation",
    href: "/documentation",
    group: "Accounts",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.ACCOUNTS,
      ROLES.DOCUMENTATION_EXECUTIVE,
    ],
  },
  {
    label: "DCR Automation",
    href: "/documentation/automation",
    group: "Accounts",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.ACCOUNTS,
      ROLES.DOCUMENTATION_EXECUTIVE,
    ],
  },
  {
    label: "Document Generator",
    href: "/documentation/document-generator",
    group: "Accounts",
    roles: [
      ROLES.SUPER_ADMIN,
      ROLES.ACCOUNTS,
      ROLES.DOCUMENTATION_EXECUTIVE,
    ],
  },
  {
    label: "Letterhead Generator",
    href: "/documents/letterhead",
    group: "Documents",
    roles: [ROLES.SUPER_ADMIN],
  },
  {
    label: "Letter History",
    href: "/documents/letters",
    group: "Documents",
    roles: [ROLES.SUPER_ADMIN],
  },
  {
    label: "Attendance",
    href: "/attendance",
    group: "Attendance",
    roles: STAFF_ROLES,
  },
  {
    label: "Attendance Team",
    href: "/attendance/team",
    group: "Attendance",
    // Managers are decided by reporting line, so every staff role may open it.
    roles: STAFF_ROLES,
  },
  {
    label: "Manual Attendance",
    href: "/attendance/manual",
    group: "Attendance",
    roles: [ROLES.SUPER_ADMIN, ROLES.HR],
  },
  {
    label: "Attendance Reports",
    href: "/attendance/reports",
    group: "Attendance",
    // Data is scoped in the API: own row plus direct reports for non-HR; everyone for HR and Super Admin.
    roles: STAFF_ROLES,
  },
  {
    label: "QR Display",
    href: "/attendance/qr-display",
    group: "Attendance",
    roles: [ROLES.SUPER_ADMIN, ROLES.ATTENDANCE_DISPLAY],
  },
  {
    label: "Attendance Admin",
    href: "/admin/attendance",
    group: "Admin",
    roles: [ROLES.SUPER_ADMIN, ROLES.HR],
  },
  {
    label: "Users",
    href: "/admin/users",
    group: "Admin",
    roles: [ROLES.SUPER_ADMIN],
  },
  {
    label: "Companies",
    href: "/admin/companies",
    group: "Admin",
    roles: [ROLES.SUPER_ADMIN],
  },
  {
    label: "Warehouses",
    href: "/admin/warehouses",
    group: "Admin",
    roles: [ROLES.SUPER_ADMIN, ROLES.SALES_MANAGER],
  },
  {
    label: "Sales Targets",
    href: "/admin/sales-targets",
    group: "Admin",
    roles: [ROLES.SUPER_ADMIN, ROLES.SALES_MANAGER],
  },
  {
    label: "Audit Logs",
    href: "/admin/audit",
    group: "Admin",
    roles: [ROLES.SUPER_ADMIN],
  },
];

export function hasRole(userRoles: string[], allowed: RoleName[]): boolean {
  return userRoles.some((role) => allowed.includes(role as RoleName));
}

export function canAccessNav(userRoles: string[], item: NavItem): boolean {
  return hasRole(userRoles, item.roles);
}

export function isSuperAdmin(userRoles: string[]): boolean {
  return userRoles.includes(ROLES.SUPER_ADMIN);
}
