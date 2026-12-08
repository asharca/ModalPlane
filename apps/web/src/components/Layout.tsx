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
import { useMemo, useState } from "react";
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
import { formatBytes, request } from "@/lib/api.ts";
import { authClient } from "@/lib/auth.ts";
import { operationCatalog } from "@/lib/operations.ts";
import { useTheme } from "@/lib/theme.tsx";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

function SidebarFooterContent({
  compact,
  onNavigate,
  onOpenCommand,
  onLogout,
}: {
  compact: boolean;
  onNavigate: (to: string) => void;
  onOpenCommand: () => void;
  onLogout: () => void;
}) {
  const user = useUser();
  const [open, setOpen] = useState(false);
  const ratio = Math.min(
    100,
    Math.round((user.quotas.storageBytes / Math.max(1, user.quotas.maxStorageBytes)) * 100),
  );

  return (
    <div className="flex w-full flex-col gap-1.5">
      {!compact ? (
        <div className="hidden items-center gap-1.5 md:flex">
          <button
            type="button"
            onClick={onOpenCommand}
            className="flex h-7 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg border border-border bg-background/60 px-2 text-[11px] text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Command className="size-3 shrink-0" />
              <span className="truncate">快捷跳转</span>
            </span>
            <kbd className="shrink-0 rounded bg-muted px-1 text-[10px]">⌘K</kbd>
          </button>
          <ThemeToggle
            variant="circle-blur"
            start="bottom-left"
            className="grid size-7 shrink-0 place-items-center rounded-lg border border-border bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
            iconClassName="size-3.5"
          />
        </div>
      ) : (
        <div className="hidden flex-col items-center gap-0.5 md:flex">
          <button
            type="button"
            aria-label="快捷跳转"
            title="快捷跳转 (⌘K)"
            onClick={onOpenCommand}
            className="grid h-8 w-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Command className="size-4" />
          </button>
          <ThemeToggle
            variant="circle-blur"
            start="bottom-left"
            className="grid h-8 w-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
            iconClassName="size-4"
          />
        </div>
      )}
      {!compact && (
        <div className="rounded-lg border border-border bg-background/60 px-2 py-1.5">
          <div className="flex items-center justify-between text-[10px] text-muted-foreground">
            <span>存储空间</span>
            <span className="tabular-nums">
              {formatBytes(user.quotas.storageBytes)} / {formatBytes(user.quotas.maxStorageBytes)}
            </span>
          </div>
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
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
            className={`flex h-8 w-full items-center overflow-hidden rounded-lg px-1 py-1 text-left outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring ${
              compact ? "justify-center" : "gap-2"
            }`}
          >
            <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-accent/15 text-[11px] font-semibold text-accent">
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
  onOpenCommand,
  onLogout,
}: {
  groups: WorkspaceSidebarGroup[];
  activeId: string;
  onSelect: (id: string) => void;
  onOpenCommand: () => void;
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
          onOpenCommand={onOpenCommand}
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

  const currentPath = useMemo(() => {
    if (location.pathname === "/workspace" || location.pathname === "/") return "/workspace";
    return location.pathname;
  }, [location.pathname]);

  const selectDestination = (dest: string) => {
    if (dest === "/docs") {
      window.open("/docs?lang=zh", "_blank", "noopener,noreferrer");
      return;
    }
    navigate(dest);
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
        id: "navigation",
        title: "主导航",
        items: [
          { id: "/workspace", label: "多模态工作台", icon: <Sparkles className="size-4" /> },
          {
            id: "/tasks",
            label: "任务中心",
            icon: <ListChecks className="size-4" />,
            badge: activeTaskCount > 0 ? String(activeTaskCount) : undefined,
          },
          { id: "/assets", label: "媒体资产库", icon: <FolderOpen className="size-4" /> },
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

  const activeNavId = currentPath.startsWith("/tasks/") ? "/tasks" : currentPath;

  return (
    <>
      <WorkspaceShell
        className="h-dvh"
        defaultOpen
        style={{ "--sidebar-width": "12.5rem", "--sidebar-width-icon": "3.5rem" }}
        sidebar={
          <SidebarBridge
            groups={groups}
            activeId={activeNavId}
            onSelect={selectDestination}
            onOpenCommand={() => setCommandOpen(true)}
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
