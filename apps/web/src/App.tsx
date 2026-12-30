import type { CurrentUserSnapshot } from "@modalplane/core/types";
import { useQuery } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router-dom";
import { AdminLayout } from "@/components/AdminLayout.tsx";
import { ErrorNotice, Loading } from "@/components/common.tsx";
import { Layout } from "@/components/Layout.tsx";
import { Button } from "@/components/motion/button";
import { request } from "@/lib/api.ts";
import { authClient } from "@/lib/auth.ts";
import { UserContext } from "@/lib/user.ts";
import { AdminAssets } from "@/pages/AdminAssets.tsx";
import { AdminModels } from "@/pages/AdminModels.tsx";
import { AdminTaskDetail } from "@/pages/AdminTaskDetail.tsx";
import { AdminTasks } from "@/pages/AdminTasks.tsx";
import { AdminUsers } from "@/pages/AdminUsers.tsx";
import { Assets } from "@/pages/Assets.tsx";
import { Home } from "@/pages/Home.tsx";
import { Keys } from "@/pages/Keys.tsx";
import { Login } from "@/pages/Login.tsx";
import { Models } from "@/pages/Models.tsx";
import { Pricing } from "@/pages/Pricing.tsx";
import { Settings } from "@/pages/Settings.tsx";
import { TaskDetail } from "@/pages/TaskDetail.tsx";
import { Tasks } from "@/pages/Tasks.tsx";
import { Workspace } from "@/pages/Workspace.tsx";

function Authenticated() {
  const { data: session, isPending, error } = authClient.useSession();
  const meQuery = useQuery({
    queryKey: ["me", session?.user.id],
    enabled: Boolean(session?.user.id),
    queryFn: ({ signal }) => request<CurrentUserSnapshot>("/api/v1/me", { signal }),
  });

  if (isPending || (session && meQuery.isPending)) return <Loading />;
  if (error || meQuery.error) {
    return (
      <div className="mx-auto max-w-md space-y-4 p-8">
        <ErrorNotice error={new Error("无法连接认证或账户服务，请检查 API 是否正常运行。")} />
        <Button onClick={() => location.reload()}>重试连接</Button>
      </div>
    );
  }
  if (!session || !meQuery.data) return <Navigate to="/login" replace />;

  return (
    <UserContext.Provider value={meQuery.data}>
      <Outlet />
    </UserContext.Provider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <a href="#main-content" className="skip-link">
        跳到主要内容
      </a>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/pricing" element={<Pricing />} />
        <Route path="/login" element={<Login />} />
        <Route element={<Authenticated />}>
          <Route element={<Layout />}>
            <Route path="/workspace" element={<Workspace />} />
            <Route path="/models" element={<Models />} />
            <Route path="/tasks" element={<Tasks />} />
            <Route path="/tasks/:id" element={<TaskDetail />} />
            <Route path="/assets" element={<Assets />} />
            <Route path="/keys" element={<Keys />} />
            <Route path="/settings" element={<Settings />} />
          </Route>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<Navigate to="/admin/tasks" replace />} />
            <Route path="tasks" element={<AdminTasks />} />
            <Route path="tasks/:id" element={<AdminTaskDetail />} />
            <Route path="assets" element={<AdminAssets />} />
            <Route path="users" element={<AdminUsers />} />
            <Route path="models" element={<AdminModels />} />
            <Route path="*" element={<Navigate to="/admin/tasks" replace />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
