import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Button } from "@asharca/ui/controls";
import { authClient } from "./lib/auth.ts";
import { UserContext } from "./lib/user.ts";
import { Layout } from "./components/Layout.tsx";
import { Loading, ErrorNotice } from "./components/common.tsx";
import { Login } from "./pages/Login.tsx";
import { Workspace } from "./pages/Workspace.tsx";
import { Models } from "./pages/Models.tsx";
import { Tasks } from "./pages/Tasks.tsx";
import { TaskDetail } from "./pages/TaskDetail.tsx";
import { Assets } from "./pages/Assets.tsx";
import { Settings } from "./pages/Settings.tsx";
function Authenticated() {
  const { data, isPending, error } = authClient.useSession();
  if (isPending) return <Loading />;
  if (error) return <div className="page-content"><ErrorNotice error={new Error("无法连接认证服务，请检查 API 是否启动。")} /><Button onClick={() => location.reload()}>重试</Button></div>;
  if (!data) return <Navigate to="/login" replace />;
  return <UserContext.Provider value={data.user}><Layout /></UserContext.Provider>;
}
export function App() {
  return <BrowserRouter><a href="#main-content" className="skip-link">跳到主要内容</a><Routes><Route path="/login" element={<Login />} /><Route element={<Authenticated />}><Route index element={<Navigate to="/workspace" replace />} /><Route path="/workspace" element={<Workspace />} /><Route path="/models" element={<Models />} /><Route path="/tasks" element={<Tasks />} /><Route path="/tasks/:id" element={<TaskDetail />} /><Route path="/assets" element={<Assets />} /><Route path="/settings" element={<Settings />} /><Route path="*" element={<Navigate to="/workspace" replace />} /></Route></Routes></BrowserRouter>;
}
