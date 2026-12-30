import type { AdminOverviewSnapshot } from "@modalplane/core/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Command,
  FolderOpen,
  ListChecks,
  LogOut,
  Menu,
  MoreHorizontal,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { Empty } from "@/components/common.tsx";
import { AnimatedSidebarTrigger, useAnimatedSidebar } from "@/components/motion/animated-sidebar";
import { Button } from "@/components/motion/button";
import { Card, CardContent } from "@/components/motion/card";
import { type CommandItem, CommandPalette } from "@/components/motion/command-palette";
import {
  MorphPopover,
  MorphPopoverContent,
  MorphPopoverTrigger,
} from "@/components/motion/popover-morph";
import { ThemeToggle } from "@/components/motion/theme-toggle";
import {
  WorkspaceSidebar,
  type WorkspaceSidebarGroup,
} from "@/components/workspace/workspace-sidebar";
import { WorkspaceSidebarShell } from "@/components/workspace/workspace-sidebar-shell";
import { formatBytes, request } from "@/lib/api.ts";
import { authClient } from "@/lib/auth.ts";
import { useTheme } from "@/lib/theme.tsx";
import { useToast } from "@/lib/toast.tsx";
import { useUser } from "@/lib/user.ts";

function AdminBadgeMark({ className = "size-7 rounded-lg" }: { className?: string }) {
  return (
    <span
      className={`grid shrink-0 place-items-center bg-accent text-accent-foreground shadow-sm ${className}`}
    >
      <Shield className="size-4" />
    </span>
  );
}

function AdminSidebarFooter({
  compact,
  overview,
  onNavigate,
  onOpenCommand,
  onLogout,
}: {
  compact: boolean;
  overview?: AdminOverviewSnapshot;
  onNavigate: (to: string) => void;
  onOpenCommand: () => void;
  onLogout: () => void;
}) {
  const user = useUser();
  const [open, setOpen] = useState(false);

  return (
    <div className="flex w-full flex-col gap-1">
      {!compact ? (
        <div className="hidden items-center gap-1.5 md:flex">
          <button
            type="button"
            onClick={onOpenCommand}
            className="flex h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Command className="size-3.5 shrink-0" />
              <span className="truncate">管理跳转</span>
            </span>
            <kbd className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
              ⌘K
            </kbd>
          </button>
          <ThemeToggle
            variant="circle-blur"
            start="bottom-left"
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-border/60 bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
            iconClassName="size-4"
          />
        </div>
      ) : (
        <div className="hidden flex-col items-center gap-1 md:flex">
          <button
            type="button"
            aria-label="管理跳转"
            title="管理跳转 (⌘K)"
            onClick={onOpenCommand}
            className="grid size-9 place-items-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Command className="size-[18px]" />
          </button>
          <ThemeToggle
            variant="circle-blur"
            start="bottom-left"
            className="grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
            iconClassName="size-[18px]"
          />
        </div>
      )}

      {!compact ? (
        <button
          type="button"
          onClick={() => onNavigate("/workspace")}
          className="flex h-9 w-full items-center gap-2 rounded-lg border border-border/70 bg-background/70 px-2.5 text-xs font-medium text-foreground outline-none transition-colors hover:bg-background focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">返回个人工作台</span>
        </button>
      ) : (
        <button
          type="button"
          aria-label="返回个人工作台"
          title="返回个人工作台"
          onClick={() => onNavigate("/workspace")}
          className="grid size-9 place-items-center self-center rounded-lg border border-border/70 bg-background/70 text-foreground outline-none transition-colors hover:bg-background focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-[18px]" />
        </button>
      )}

      {!compact && overview && (
        <div className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2 text-[10px] text-muted-foreground">
          <div className="flex items-center justify-between">
            <span>全站用户</span>
            <span className="font-medium text-foreground tabular-nums">{overview.userCount}</span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span>存储占用</span>
            <span className="font-medium text-foreground tabular-nums">
              {formatBytes(overview.storageBytes)}
            </span>
          </div>
        </div>
      )}

      <MorphPopover open={open} onOpenChange={setOpen} className="w-full">
        <MorphPopoverTrigger>
          <button
            type="button"
            aria-label="管理员账户菜单"
            className="flex h-9 w-full items-center gap-2 overflow-hidden rounded-lg px-1 py-1 text-left outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent/15 text-[11px] font-semibold text-accent">
              {user.name.slice(0, 1).toUpperCase()}
            </span>
            {!compact && (
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs leading-4 font-medium text-foreground">
                  {user.name}
                </span>
                <span className="block truncate text-[10px] leading-3 text-muted-foreground">
                  管理员 · {user.email}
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
          className="w-56 border-foreground/15 p-1.5 text-popover-foreground"
        >
          <p className="truncate px-2.5 pt-2 pb-1 text-xs font-medium text-foreground">
            {user.name}
          </p>
          <p className="truncate px-2.5 pb-1.5 text-[10px] text-muted-foreground">{user.email}</p>
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onNavigate("/workspace");
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60"
          >
            <ArrowLeft className="size-3.5 shrink-0 text-muted-foreground" />
            返回个人工作台
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-destructive outline-none transition-colors hover:bg-destructive/10 focus-visible:bg-destructive/10"
          >
            <LogOut className="size-3.5 shrink-0" />
            退出登录
          </button>
        </MorphPopoverContent>
      </MorphPopover>
    </div>
  );
}

function AdminSidebarBridge({
  groups,
  activeId,
  overview,
  onSelect,
  onOpenCommand,
  onLogout,
}: {
  groups: WorkspaceSidebarGroup[];
  activeId: string;
  overview?: AdminOverviewSnapshot;
  onSelect: (id: string) => void;
  onOpenCommand: () => void;
  onLogout: () => void;
}) {
  const { open, isMobile } = useAnimatedSidebar();
  return (
    <WorkspaceSidebar
      title="管理后台"
      logo={<AdminBadgeMark />}
      groups={groups}
      activeId={activeId}
      onSelect={onSelect}
      footer={
        <AdminSidebarFooter
          compact={!open && !isMobile}
          overview={overview}
          onNavigate={onSelect}
          onOpenCommand={onOpenCommand}
          onLogout={onLogout}
        />
      }
    />
  );
}

export function AdminLayout() {
  const user = useUser();
  const location = useLocation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const { theme, setTheme } = useTheme();
  const [commandOpen, setCommandOpen] = useState(false);

  const isAdmin = user.role === "admin";
  const overviewQuery = useQuery({
    queryKey: ["admin", "overview"],
    enabled: isAdmin,
    queryFn: ({ signal }) => request<AdminOverviewSnapshot>("/api/v1/admin/overview", { signal }),
    refetchInterval: (q) => ((q.state.data?.activeTasks ?? 0) > 0 ? 4000 : 15000),
  });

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
    const activeCount = overviewQuery.data?.activeTasks ?? 0;
    return [
      {
        id: "admin-navigation",
        title: "管理后台",
        items: [
          {
            id: "/admin/tasks",
            label: "全站任务",
            icon: <ListChecks />,
            badge: activeCount > 0 ? String(activeCount) : undefined,
          },
          { id: "/admin/assets", label: "全站资产", icon: <FolderOpen /> },
          { id: "/admin/users", label: "用户与配额", icon: <Users /> },
          { id: "/admin/models", label: "模型配置", icon: <SlidersHorizontal /> },
        ],
      },
    ];
  }, [overviewQuery.data?.activeTasks]);

  const commandItems: CommandItem[] = useMemo(
    () => [
      {
        id: "admin-tasks",
        label: "全站任务",
        group: "管理后台",
        icon: ListChecks,
        onSelect: () => navigate("/admin/tasks"),
      },
      {
        id: "admin-assets",
        label: "全站资产",
        group: "管理后台",
        icon: FolderOpen,
        onSelect: () => navigate("/admin/assets"),
      },
      {
        id: "admin-users",
        label: "用户与配额",
        group: "管理后台",
        icon: Users,
        onSelect: () => navigate("/admin/users"),
      },
      {
        id: "admin-models",
        label: "模型配置",
        group: "管理后台",
        icon: SlidersHorizontal,
        onSelect: () => navigate("/admin/models"),
      },
      {
        id: "back-workspace",
        label: "返回个人工作台",
        group: "快捷操作",
        icon: ArrowLeft,
        onSelect: () => navigate("/workspace"),
      },
      {
        id: "action-theme",
        label: theme === "dark" ? "切换到浅色主题" : "切换到深色主题",
        group: "快捷操作",
        icon: Command,
        onSelect: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
    ],
    [navigate, setTheme, theme],
  );

  const activeNavId = location.pathname.startsWith("/admin/tasks")
    ? "/admin/tasks"
    : location.pathname;

  if (!isAdmin) {
    return (
      <main id="main-content" className="mx-auto max-w-2xl p-6 sm:p-10">
        <Card className="mp-surface-elevated">
          <CardContent className="pt-6">
            <div className="mb-2 flex justify-center text-accent">
              <ShieldAlert className="size-7" />
            </div>
            <Empty
              title="需要管理员权限"
              detail="仅管理员账号可以访问全站任务、资产、用户与模型配置管理后台。"
              action
              actionLabel="返回个人工作台"
              actionTo="/workspace"
            />
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <>
      <WorkspaceSidebarShell
        className="h-dvh"
        defaultOpen
        sidebar={
          <AdminSidebarBridge
            groups={groups}
            activeId={activeNavId}
            overview={overviewQuery.data}
            onSelect={(dest) => navigate(dest)}
            onOpenCommand={() => setCommandOpen(true)}
            onLogout={() => {
              void logout();
            }}
          />
        }
        mobileHeader={
          <>
            <AnimatedSidebarTrigger aria-label="打开管理后台导航" className="size-8">
              <Menu className="size-4" />
            </AnimatedSidebarTrigger>
            <span className="flex items-center gap-2 text-xs font-semibold">
              <AdminBadgeMark className="size-5 rounded-md" />
              ModalPlane · 管理后台
            </span>
            <div className="ml-auto flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="返回个人工作台"
                title="返回个人工作台"
                onClick={() => navigate("/workspace")}
              >
                <ArrowLeft className="size-4" />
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
          <div className="flex h-8 items-center justify-between gap-2 border-t border-border/50 px-5 text-[11px] text-muted-foreground">
            <span>ModalPlane · 管理员控制台</span>
            <span className="hidden sm:inline">独立于个人工作台 · 仅限管理员会话</span>
          </div>
        }
      >
        <main id="main-content" className="mx-auto w-full max-w-[1380px] p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </WorkspaceSidebarShell>

      <CommandPalette
        items={commandItems}
        open={commandOpen}
        onOpenChange={setCommandOpen}
        placeholder="搜索管理页面或快捷操作…"
        emptyMessage="没有匹配的管理员操作。"
      />
    </>
  );
}
