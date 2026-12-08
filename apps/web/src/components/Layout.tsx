import { isTerminal } from "@modalplane/core/policy";
import type { PublicDeployment, TaskSnapshot } from "@modalplane/core/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Boxes,
  Command,
  FolderOpen,
  KeyRound,
  Layers3,
  ListChecks,
  LogOut,
  Menu,
  MoreHorizontal,
  Settings2,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { AnimatedSidebarTrigger, useAnimatedSidebar } from "@/components/motion/animated-sidebar";
import { Button } from "@/components/motion/button";
import { type CommandItem, CommandPalette } from "@/components/motion/command-palette";
import {
  MorphPopover,
  MorphPopoverContent,
  MorphPopoverTrigger,
} from "@/components/motion/popover-morph";
import { ThemeToggle } from "@/components/motion/theme-toggle";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import {
  WorkspaceSidebar,
  type WorkspaceSidebarGroup,
} from "@/components/workspace/workspace-sidebar";
import { type WorkspaceTab, WorkspaceTabBar } from "@/components/workspace/workspace-tab-bar";
import { formatBytes, request } from "@/lib/api.ts";
import { authClient } from "@/lib/auth.ts";
import { operationCatalog } from "@/lib/operations.ts";
import { useTheme } from "@/lib/theme.tsx";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

type RouteMeta = {
  id: string;
  title: string;
  icon: ReactNode;
  pinned?: boolean;
};

const STATIC_ROUTES: RouteMeta[] = [
  {
    id: "/workspace",
    title: "多模态工作台",
    icon: <Sparkles className="size-3.5" />,
    pinned: true,
  },
  { id: "/tasks", title: "任务中心", icon: <ListChecks className="size-3.5" /> },
  { id: "/assets", title: "媒体资产库", icon: <FolderOpen className="size-3.5" /> },
  { id: "/models", title: "模型目录", icon: <Boxes className="size-3.5" /> },
  { id: "/keys", title: "API 密钥", icon: <KeyRound className="size-3.5" /> },
  { id: "/admin/models", title: "模型配置管理", icon: <SlidersHorizontal className="size-3.5" /> },
  { id: "/settings", title: "部署与配额", icon: <Settings2 className="size-3.5" /> },
];

function routeMetaFor(pathname: string): RouteMeta {
  const exact = STATIC_ROUTES.find((r) => pathname === r.id);
  if (exact) return exact;
  if (pathname.startsWith("/tasks/")) {
    const shortId = pathname.slice("/tasks/".length, "/tasks/".length + 8);
    return {
      id: pathname,
      title: `任务 ${shortId}`,
      icon: <ListChecks className="size-3.5" />,
    };
  }
  return STATIC_ROUTES[0];
}

function SidebarFooterContent({
  compact,
  onNavigate,
  onLogout,
}: {
  compact: boolean;
  onNavigate: (to: string) => void;
  onLogout: () => void;
}) {
  const user = useUser();
  const [open, setOpen] = useState(false);
  const ratio = Math.min(
    100,
    Math.round((user.quotas.storageBytes / Math.max(1, user.quotas.maxStorageBytes)) * 100),
  );

  return (
    <div className="flex w-full flex-col gap-2">
      {!compact && (
        <div className="rounded-lg border border-border bg-background/60 px-2.5 py-2">
          <div className="flex items-center justify-between text-[10px] text-muted-foreground">
            <span>存储空间</span>
            <span className="tabular-nums">
              {formatBytes(user.quotas.storageBytes)} / {formatBytes(user.quotas.maxStorageBytes)}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-accent transition-[width]"
              style={{ width: `${Math.max(2, ratio)}%` }}
            />
          </div>
        </div>
      )}
      <MorphPopover open={open} onOpenChange={setOpen} className="w-full">
        <MorphPopoverTrigger>
          <button
            type="button"
            aria-label="账户与空间菜单"
            className="flex h-9 w-full items-center gap-2 overflow-hidden rounded-lg px-1 py-1 text-left outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-accent/15 text-xs font-semibold text-accent">
              {user.name.slice(0, 1).toUpperCase()}
            </span>
            {!compact && (
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-foreground">
                  {user.name}
                </span>
                <span className="block truncate text-[10px] text-muted-foreground">
                  {user.role === "admin" ? "管理员" : "成员"} · {user.email}
                </span>
              </span>
            )}
            {!compact && (
              <MoreHorizontal
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            )}
          </button>
        </MorphPopoverTrigger>
        <MorphPopoverContent
          side="top"
          align="start"
          sideOffset={10}
          className="w-56 border border-border-strong p-1.5"
        >
          <div className="px-2.5 py-1.5">
            <p className="truncate text-xs font-medium text-foreground">{user.name}</p>
            <p className="truncate text-[10px] text-muted-foreground">{user.email}</p>
          </div>
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onNavigate("/keys");
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted/60"
          >
            <KeyRound className="size-3.5 text-muted-foreground" />
            API 密钥与文档
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onNavigate("/docs");
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted/60"
          >
            <BookOpen className="size-3.5 text-muted-foreground" />
            交互式 API 文档
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onNavigate("/settings");
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted/60"
          >
            <Settings2 className="size-3.5 text-muted-foreground" />
            部署与账户配额
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-destructive transition-colors hover:bg-destructive/10"
          >
            <LogOut className="size-3.5" />
            退出登录
          </button>
        </MorphPopoverContent>
      </MorphPopover>
    </div>
  );
}

function SidebarBridge({
  groups,
  activeId,
  onSelect,
  onLogout,
}: {
  groups: WorkspaceSidebarGroup[];
  activeId: string;
  onSelect: (id: string) => void;
  onLogout: () => void;
}) {
  const { open, isMobile } = useAnimatedSidebar();
  return (
    <WorkspaceSidebar
      title="ModalPlane"
      logo={
        <span className="grid size-7 place-items-center rounded-lg bg-primary/15 text-primary">
          <Layers3 className="size-4" />
        </span>
      }
      groups={groups}
      activeId={activeId}
      onSelect={onSelect}
      footer={
        <SidebarFooterContent
          compact={!open && !isMobile}
          onNavigate={onSelect}
          onLogout={onLogout}
        />
      }
    />
  );
}

export function Layout() {
  const user = useUser();
  const location = useLocation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const { theme, setTheme } = useTheme();
  const [commandOpen, setCommandOpen] = useState(false);

  const modelsQuery = useQuery({
    queryKey: ["models", user.id],
    queryFn: ({ signal }) => request<{ items: PublicDeployment[] }>("/api/v1/models", { signal }),
  });

  const activeTasksQuery = useQuery({
    queryKey: ["tasks", user.id, "active-badge"],
    queryFn: ({ signal }) =>
      request<{ items: TaskSnapshot[]; total: number }>("/api/v1/tasks?limit=15&offset=0", {
        signal,
      }),
    refetchInterval: (q) =>
      q.state.data?.items.some((task) => !isTerminal(task.status)) ? 4000 : 15000,
  });

  const activeTaskCount = useMemo(
    () => activeTasksQuery.data?.items.filter((task) => !isTerminal(task.status)).length ?? 0,
    [activeTasksQuery.data],
  );

  const [tabs, setTabs] = useState<WorkspaceTab[]>(() => [
    STATIC_ROUTES[0],
    STATIC_ROUTES[1],
    STATIC_ROUTES[2],
  ]);

  const currentTabId = useMemo(() => {
    if (location.pathname === "/workspace" || location.pathname === "/") return "/workspace";
    return location.pathname;
  }, [location.pathname]);

  useEffect(() => {
    const meta = routeMetaFor(currentTabId);
    setTabs((prev) => {
      if (prev.some((t) => t.id === meta.id)) return prev;
      return [...prev, meta];
    });
  }, [currentTabId]);

  const selectDestination = (dest: string) => {
    if (dest === "/docs") {
      window.open("/docs?lang=zh", "_blank", "noopener,noreferrer");
      return;
    }
    navigate(dest);
  };

  const closeTab = (id: string) => {
    const idx = tabs.findIndex((t) => t.id === id);
    const target = tabs[idx];
    if (!target || target.pinned || tabs.length <= 1) return;
    const remaining = tabs.filter((t) => t.id !== id);
    setTabs(remaining);
    if (currentTabId === id) {
      const next = remaining[Math.min(idx, remaining.length - 1)];
      if (next) navigate(next.id);
    }
  };

  const reorderTabs = (sourceId: string, targetId: string) => {
    setTabs((prev) => {
      const next = [...prev];
      const a = next.findIndex((t) => t.id === sourceId);
      const b = next.findIndex((t) => t.id === targetId);
      if (a < 0 || b < 0 || Boolean(next[a].pinned) !== Boolean(next[b].pinned)) return prev;
      const [moved] = next.splice(a, 1);
      next.splice(b, 0, moved);
      return next;
    });
  };

  const pinTab = (id: string, pinned: boolean) => {
    setTabs((prev) =>
      prev
        .map((t) => (t.id === id ? { ...t, pinned } : t))
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
    );
  };

  const logout = async () => {
    const result = await authClient.signOut();
    if (result.error) {
      toast.error("退出失败", "请稍后再试。");
      return;
    }
    client.clear();
    navigate("/login", { replace: true });
  };

  const groups: WorkspaceSidebarGroup[] = useMemo(() => {
    const base: WorkspaceSidebarGroup[] = [
      {
        id: "studio",
        title: "创作与执行",
        items: [
          { id: "/workspace", label: "多模态工作台", icon: <Sparkles className="size-4" /> },
          {
            id: "/tasks",
            label: "任务中心",
            icon: <ListChecks className="size-4" />,
            badge: activeTaskCount > 0 ? String(activeTaskCount) : undefined,
          },
          { id: "/assets", label: "媒体资产库", icon: <FolderOpen className="size-4" /> },
        ],
      },
      {
        id: "platform",
        title: "模型与系统",
        items: [
          { id: "/models", label: "模型目录", icon: <Boxes className="size-4" /> },
          { id: "/keys", label: "API 密钥", icon: <KeyRound className="size-4" /> },
          { id: "/docs", label: "API 文档", icon: <BookOpen className="size-4" /> },
          ...(user.role === "admin"
            ? [
                {
                  id: "/admin/models",
                  label: "模型配置管理",
                  icon: <SlidersHorizontal className="size-4" />,
                },
              ]
            : []),
          { id: "/settings", label: "部署与配额", icon: <Settings2 className="size-4" /> },
        ],
      },
    ];
    return base;
  }, [activeTaskCount, user.role]);

  const commandItems: CommandItem[] = useMemo(() => {
    const navItems: CommandItem[] = [
      {
        id: "nav-workspace",
        label: "打开多模态工作台",
        group: "页面导航",
        icon: Sparkles,
        onSelect: () => navigate("/workspace"),
      },
      {
        id: "nav-tasks",
        label: "查看任务中心",
        group: "页面导航",
        icon: ListChecks,
        onSelect: () => navigate("/tasks"),
      },
      {
        id: "nav-assets",
        label: "浏览媒体资产库",
        group: "页面导航",
        icon: FolderOpen,
        onSelect: () => navigate("/assets"),
      },
      {
        id: "nav-models",
        label: "查看模型目录",
        group: "页面导航",
        icon: Boxes,
        onSelect: () => navigate("/models"),
      },
      {
        id: "nav-keys",
        label: "管理 API 密钥",
        group: "页面导航",
        icon: KeyRound,
        onSelect: () => navigate("/keys"),
      },
      {
        id: "nav-docs",
        label: "打开交互式 API 文档 (/docs)",
        group: "页面导航",
        icon: BookOpen,
        onSelect: () => window.open("/docs?lang=zh", "_blank", "noopener,noreferrer"),
      },
      ...(user.role === "admin"
        ? [
            {
              id: "nav-admin-models",
              label: "管理模型连接与部署",
              group: "管理员",
              icon: SlidersHorizontal,
              onSelect: () => navigate("/admin/models"),
            },
          ]
        : []),
      {
        id: "nav-settings",
        label: "账户配额与部署说明",
        group: "页面导航",
        icon: Settings2,
        onSelect: () => navigate("/settings"),
      },
      {
        id: "action-theme",
        label: theme === "dark" ? "切换到浅色主题" : "切换到深色主题",
        group: "快捷操作",
        icon: Command,
        onSelect: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
    ];

    const deployments = modelsQuery.data?.items ?? [];
    const ops = operationCatalog(deployments)
      .filter((meta) => deployments.some((d) => d.operation === meta.operation))
      .map(
        (meta): CommandItem => ({
          id: `op-${meta.operation}`,
          label: `新建 ${meta.label}`,
          hint: meta.detail,
          group: "多模态能力",
          icon: meta.icon,
          onSelect: () => navigate(`/workspace?operation=${encodeURIComponent(meta.operation)}`),
        }),
      );

    return [...ops, ...navItems];
  }, [modelsQuery.data?.items, navigate, setTheme, theme, user.role]);

  const activeNavId = currentTabId.startsWith("/tasks/") ? "/tasks" : currentTabId;

  return (
    <>
      <WorkspaceShell
        className="h-dvh"
        defaultOpen
        sidebar={
          <SidebarBridge
            groups={groups}
            activeId={activeNavId}
            onSelect={selectDestination}
            onLogout={() => {
              void logout();
            }}
          />
        }
        mobileHeader={
          <>
            <AnimatedSidebarTrigger aria-label="打开工作区导航" className="size-8">
              <Menu className="size-4" />
            </AnimatedSidebarTrigger>
            <span className="flex items-center gap-1.5 text-xs font-semibold">
              <Layers3 className="size-4 text-primary" />
              ModalPlane
            </span>
            <div className="ml-auto flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="快捷命令搜索"
                onClick={() => setCommandOpen(true)}
              >
                <Command className="size-4" />
              </Button>
              <ThemeToggle
                variant="circle-blur"
                start="top-right"
                className="size-8 rounded-lg text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                iconClassName="size-4"
              />
            </div>
          </>
        }
        tabBar={
          <WorkspaceTabBar
            tabs={tabs}
            activeTabId={currentTabId}
            onSelect={(id) => navigate(id)}
            onClose={closeTab}
            onReorder={reorderTabs}
            onPinnedChange={pinTab}
            onNewTab={() => navigate("/workspace")}
            actions={
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="hidden h-7 gap-1.5 rounded-lg border border-border px-2.5 text-[11px] text-muted-foreground sm:inline-flex"
                  onClick={() => setCommandOpen(true)}
                >
                  <Command className="size-3" />
                  <span>快捷跳转</span>
                  <kbd className="rounded bg-muted px-1 text-[10px]">⌘K</kbd>
                </Button>
                <ThemeToggle
                  variant="circle-blur"
                  start="top-right"
                  className="hidden size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground md:grid"
                  iconClassName="size-4"
                />
              </div>
            }
          />
        }
        footer={
          <div className="flex h-8 items-center justify-between gap-2 border-t border-border/60 px-5 text-[11px] text-muted-foreground">
            <span>ModalPlane · 统一多模态任务平台</span>
            <span className="hidden sm:inline">能力即数据 · 私有资产隔离</span>
          </div>
        }
      >
        <main id="main-content" className="mx-auto w-full max-w-[1380px] p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </WorkspaceShell>

      <CommandPalette
        items={commandItems}
        open={commandOpen}
        onOpenChange={setCommandOpen}
        placeholder="搜索页面、能力或操作…"
        emptyMessage="没有匹配的指令或能力。"
      />
    </>
  );
}
