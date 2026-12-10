"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import * as Dialog from "@radix-ui/react-dialog";
import { Menu, X } from "lucide-react";
import { getActiveSessionCompany, isIseCompany, isProjectsCompany } from "@/lib/company-scope";
import { canViewMonthlyAudit } from "@/lib/monthly-serial-audit-permissions";
import { canAccessNav, isAttendanceDisplayOnly, NAV_GROUPS, NAV_ITEMS } from "@/lib/rbac";
import { cn } from "@/lib/utils";
import { CompanySwitcher } from "@/components/layout/company-switcher";
import { IvaanLogo } from "@/components/layout/ivaan-logo";
import { NotificationBell } from "@/components/layout/notification-bell";
import { SignOutButton } from "@/components/layout/sign-out-button";
import { DemoBanner } from "@/components/demo/demo-banner";
import { LearningBanner } from "@/components/learning/learning-banner";
import { LearningFirstLoginPrompt } from "@/components/learning/learning-first-login-prompt";
import { LearningTourOverlay } from "@/components/learning/learning-tour-overlay";

type NavItem = (typeof NAV_ITEMS)[number];

function NavLinks({
  items,
  pathname,
  onNavigate,
}: {
  items: NavItem[];
  pathname: string;
  onNavigate?: () => void;
}) {
  const grouped = NAV_GROUPS.map((group) => ({
    group,
    items: items.filter((item) => item.group === group),
  })).filter((section) => section.items.length > 0);

  return (
    <nav className="space-y-4">
      {grouped.map((section) => (
        <div key={section.group}>
          <p className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {section.group}
          </p>
          <div className="space-y-0.5">
            {section.items.map((item) => {
              const active =
                pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={`${item.group}:${item.href}`}
                  href={item.href}
                  prefetch={false}
                  onClick={onNavigate}
                  className={cn(
                    "block rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                    active
                      ? "bg-emerald-50 text-emerald-800"
                      : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}

function BrandBlock({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2 sm:gap-3">
      <IvaanLogo />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-slate-900">IvaanOps</p>
        {!compact ? (
          <p className="hidden text-xs text-slate-500 sm:block">Operational source of truth</p>
        ) : null}
      </div>
    </div>
  );
}

function NavMenuButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Open navigation menu"
      onClick={onClick}
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 lg:hidden"
    >
      <Menu className="h-5 w-5" />
    </button>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const roles = session?.user?.roles ?? [];
  const isDemoUser = Boolean(session?.user?.isDemo);
  // The QR display login has no company and may not call the notifications API (middleware blocks it).
  const hideNotifications = isDemoUser || isAttendanceDisplayOnly(roles);
  const activeCompany = getActiveSessionCompany(session ?? null);
  const showProjectsNav = !activeCompany || isProjectsCompany(activeCompany);
  const showDocGenNav = !activeCompany || isIseCompany(activeCompany);
  const canViewMonthly = canViewMonthlyAudit(roles);
  const [activeMonthly, setActiveMonthly] = useState<{ auditNumber: string } | null>(null);

  // Only shown while a monthly serial audit is open or awaiting approval.
  useEffect(() => {
    if (!canViewMonthly) return;
    let cancelled = false;
    fetch("/api/inventory/monthly-audits/active", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { active: { auditNumber: string } | null } | null) => {
        if (!cancelled) setActiveMonthly(data?.active ?? null);
      })
      .catch(() => {
        if (!cancelled) setActiveMonthly(null);
      });
    return () => {
      cancelled = true;
    };
  }, [canViewMonthly, pathname]);

  const baseNavItems = NAV_ITEMS.filter((item) => canAccessNav(roles, item)).filter((item) => {
    if (
      isDemoUser &&
      (item.href === "/help" ||
        item.href.startsWith("/learn") ||
        item.href.startsWith("/documentation/automation") ||
        item.href.startsWith("/inventory/transfers"))
    ) {
      return false;
    }
    if (!showProjectsNav && item.href.startsWith("/projects")) return false;
    if (!showDocGenNav && item.href.startsWith("/documentation/document-generator")) return false;
    return true;
  });
  const liveNavItems: NavItem[] =
    canViewMonthly && activeMonthly
      ? [
          {
            label: `Monthly audit ${activeMonthly.auditNumber}`,
            href: "/inventory/monthly-audits",
            group: "Inventory",
            roles: [],
          },
        ]
      : [];
  const navItems = [...baseNavItems, ...liveNavItems];
  const showCompanySwitcher = !pathname.startsWith("/sales/quotations/new");

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-slate-50">
      <header className="z-30 shrink-0 border-b border-slate-200 bg-white">
        <div className="mx-auto w-full max-w-7xl px-4 py-3 sm:hidden">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <NavMenuButton onClick={() => setDrawerOpen(true)} />
              <BrandBlock compact />
            </div>
            <div className="flex items-center gap-2">
              {!hideNotifications ? <NotificationBell /> : null}
              <SignOutButton compact />
            </div>
          </div>
          {showCompanySwitcher ? (
            <div className="mt-2">
              <CompanySwitcher />
            </div>
          ) : null}
        </div>

        <div className="mx-auto hidden w-full max-w-7xl items-center justify-between gap-4 px-4 py-4 sm:flex sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <NavMenuButton onClick={() => setDrawerOpen(true)} />
            <BrandBlock />
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {showCompanySwitcher ? <CompanySwitcher /> : null}
            {!hideNotifications ? <NotificationBell /> : null}
            <div className="hidden text-right md:block">
              <p className="text-sm font-medium text-slate-900">{session?.user?.name}</p>
              <p className="text-xs text-slate-500">{roles.join(", ")}</p>
            </div>
            <SignOutButton />
          </div>
        </div>
      </header>

      <div className="shrink-0">
        <DemoBanner />
        <LearningBanner />
      </div>
      <LearningFirstLoginPrompt />
      <LearningTourOverlay />

      <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay
            data-drawer-overlay
            className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          />
          <Dialog.Content
            data-drawer-content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[80vw] flex-col border-r border-slate-200 bg-white shadow-xl lg:hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-4">
              <Dialog.Title className="flex items-center gap-3">
                <IvaanLogo />
                <div>
                  <p className="text-sm font-semibold text-slate-900">IvaanOps</p>
                  <p className="text-xs text-slate-500">Operational source of truth</p>
                </div>
              </Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close navigation menu"
                  className="flex h-9 w-9 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <X className="h-5 w-5" />
                </button>
              </Dialog.Close>
            </div>
            <div className="flex-1 overflow-y-auto p-3" data-tour="app-nav">
              <NavLinks
                items={navItems}
                pathname={pathname}
                onNavigate={() => setDrawerOpen(false)}
              />
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <div className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col gap-6 overflow-hidden px-4 py-4 sm:px-6 sm:py-6 lg:flex-row">
        <aside
          data-tour="app-nav"
          className="hidden w-full shrink-0 self-stretch overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 lg:block lg:w-[220px]"
        >
          <NavLinks items={navItems} pathname={pathname} />
        </aside>
        <main
          data-tour="page-main"
          className="flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-y-auto"
        >
          {pathname === "/dashboard" && canViewMonthly && activeMonthly ? (
            <Link
              href="/inventory/monthly-audits"
              className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 hover:bg-amber-100"
            >
              <span>
                <strong>Monthly serial audit {activeMonthly.auditNumber} is in progress.</strong>
              </span>
              <span className="shrink-0 font-medium underline">Open</span>
            </Link>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}
