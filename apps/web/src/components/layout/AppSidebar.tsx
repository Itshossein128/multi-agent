"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bot,
  Boxes,
  Building2,
  CalendarClock,
  ChevronsLeft,
  ChevronsRight,
  Columns3,
  Database,
  FolderKanban,
  LayoutDashboard,
  Mail,
  Network,
  Play,
  Settings,
  Sparkles,
  Wallet,
  Webhook,
  Workflow,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { OrgSwitcher } from "@/components/organization/OrgSwitcher";
import { useOptionalOrg } from "@/components/organization/OrgProvider";
import { orgPath } from "@/lib/orgRoute";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  match?: "exact" | "prefix";
};

type NavGroup = {
  label: string;
  items: NavItem[];
};

const NAV_GROUPS: NavGroup[] = [
  {
    label: "Studio",
    items: [
      { href: "/org", label: "Workflows", icon: Workflow, match: "exact" },
      { href: "/org/agents", label: "Agents", icon: Bot },
      { href: "/org/tools", label: "Tools & MCP", icon: Wrench },
      { href: "/org/skills", label: "Skills", icon: Sparkles },
      { href: "/runs", label: "Runs", icon: Play },
      { href: "/org/memory", label: "Memory", icon: Database },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/", label: "Dashboard", icon: LayoutDashboard, match: "exact" },
      { href: "/tasks", label: "Tasks", icon: Columns3 },
      { href: "/projects", label: "Projects", icon: FolderKanban },
      { href: "/routines", label: "Routines", icon: CalendarClock },
      { href: "/budgets", label: "Budgets", icon: Wallet },
      { href: "/organization", label: "Goals & Org", icon: Network },
      { href: "/workspaces", label: "Workspaces", icon: Boxes },
      { href: "/webhooks", label: "Webhooks", icon: Webhook },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

function normalizePath(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

type AppSidebarProps = {
  open: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
  onCollapsedChange?: (collapsed: boolean) => void;
};

export function AppSidebar({
  open,
  collapsed,
  onNavigate,
  onCollapsedChange,
}: AppSidebarProps) {
  const pathname = usePathname();
  const org = useOptionalOrg();

  return (
    <>
      <button
        type="button"
        aria-label="Close navigation"
        className={cn(
          "fixed inset-0 z-40 bg-black/60 backdrop-blur-sm transition-opacity lg:hidden",
          open ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onClick={onNavigate}
      />

      <aside
        id="app-sidebar"
        aria-label="Primary"
        data-collapsed={collapsed || undefined}
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex flex-col border-r border-zinc-800/80 bg-zinc-950 transition-[transform,width] duration-200 ease-out lg:sticky lg:top-0 lg:z-auto lg:h-dvh lg:translate-x-0",
          open ? "translate-x-0" : "-translate-x-full",
          collapsed ? "w-60 lg:w-14" : "w-60 lg:w-56",
        )}
      >
        <div className="flex h-16 shrink-0 items-center justify-between border-b border-zinc-800/80 px-4 lg:hidden">
          <span className="text-sm font-semibold tracking-tight text-zinc-100">Navigation</span>
          <button
            type="button"
            onClick={onNavigate}
            aria-label="Close navigation drawer"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <nav aria-label="Main navigation" className="flex-1 overflow-y-auto px-2.5 py-3">
          {org ? (
            <>
              <div className={cn("mb-4", collapsed && "lg:hidden")}>
                <OrgSwitcher />
              </div>
              {collapsed ? (
                <div className="mb-3 hidden flex-col items-center gap-1 border-b border-zinc-800/80 pb-3 lg:flex">
                  <button
                    type="button"
                    onClick={() => onCollapsedChange?.(false)}
                    title={`Organization: ${org.org.name} (expand to switch)`}
                    aria-label={`Organization: ${org.org.name}, expand sidebar to switch`}
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-800/80 bg-zinc-900/50 text-indigo-400 transition-colors hover:border-zinc-700 hover:bg-zinc-900 hover:text-indigo-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
                  >
                    <Building2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <Link
                    href="/invitations"
                    onClick={onNavigate}
                    title="Organization invitations"
                    aria-label="Organization invitations"
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-900/80 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  >
                    <Mail className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                  </Link>
                </div>
              ) : null}
            </>
          ) : null}
          <div className={cn("space-y-4", collapsed && "lg:space-y-2")}>
            {NAV_GROUPS.map((group) => (
              <div key={group.label}>
                <p
                  className={cn(
                    "mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-500",
                    collapsed && "lg:sr-only",
                  )}
                >
                  {group.label}
                </p>
                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const relative = item.href === "/" ? "" : item.href;
                    const href = org ? orgPath(org.org.slug, relative) : item.href;
                    const normalizedPath = normalizePath(pathname || "/");
                    const normalizedHref = normalizePath(href);
                    const active =
                      item.match === "exact"
                        ? normalizedPath === normalizedHref
                        : normalizedPath === normalizedHref || normalizedPath.startsWith(`${normalizedHref}/`);
                    const Icon = item.icon;
                    return (
                      <li key={item.href}>
                        <Link
                          href={href}
                          onClick={onNavigate}
                          title={item.label}
                          aria-label={item.label}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex min-h-9 items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500",
                            collapsed && "lg:mx-auto lg:w-9 lg:justify-center lg:px-0",
                            active
                              ? "border-indigo-500/25 bg-indigo-500/10 font-medium text-zinc-100"
                              : "border-transparent text-zinc-400 hover:bg-zinc-900/80 hover:text-zinc-100",
                          )}
                        >
                          <Icon
                            className={cn(
                              "h-4 w-4 shrink-0",
                              active ? "text-indigo-400" : "text-zinc-500",
                            )}
                            aria-hidden
                          />
                          <span className={cn("truncate", collapsed && "lg:hidden")}>{item.label}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </nav>

        <div className="hidden shrink-0 border-t border-zinc-800/80 p-2 lg:block">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onCollapsedChange?.(!collapsed)}
            aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
            aria-expanded={!collapsed}
            aria-controls="app-sidebar"
            title={collapsed ? "Expand navigation" : "Collapse navigation"}
            className={cn(
              "h-9 w-full gap-2 px-2.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100",
              collapsed && "justify-center px-0",
            )}
          >
            {collapsed ? (
              <ChevronsRight className="h-4 w-4" aria-hidden />
            ) : (
              <>
                <ChevronsLeft className="h-4 w-4" aria-hidden />
                <span className="text-xs">Collapse</span>
              </>
            )}
          </Button>
        </div>
      </aside>
    </>
  );
}
