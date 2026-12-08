import { useState } from "react";
import { useLocation, useNavigate, Outlet } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { WorkspaceSidebar } from "@asharca/ui/workspace-sidebar";
import { Button, IconButton } from "@asharca/ui/controls";
import { Layers3, Sparkles, Boxes, ListChecks, FolderOpen, Settings2, LogOut, Moon, Sun, ArrowUpRight } from "lucide-react";
import { authClient } from "../lib/auth.ts";
import { useUser } from "../lib/user.ts";
const nav = [
  { id: "/workspace", label: "工作台", icon: <Sparkles size={18} /> },
  { id: "/models", label: "模型目录", icon: <Boxes size={18} /> },
  { id: "/tasks", label: "任务中心", icon: <ListChecks size={18} /> },
  { id: "/assets", label: "文件资产", icon: <FolderOpen size={18} /> },
  { id: "/settings", label: "部署说明", icon: <Settings2 size={18} /> },
];
export function Layout() {
  const [collapsed, setCollapsed] = useState(false);
  const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
  const [logoutError, setLogoutError] = useState("");
  const location = useLocation(); const navigate = useNavigate();
  const client = useQueryClient(); const user = useUser();
  const active = nav.find((item) => location.pathname.startsWith(item.id))?.id ?? "/workspace";
  const changeTheme = () => {
    document.documentElement.classList.toggle("dark", !dark);
    localStorage.setItem("modalplane-theme", dark ? "light" : "dark"); setDark(!dark);
  };
  const logout = async () => {
    const result = await authClient.signOut();
    if (result.error) { setLogoutError("退出失败，请重试。"); return; }
    client.clear(); navigate("/login", { replace: true });
  };
  return <div className="app-shell">
    <div className="desktop-sidebar"><WorkspaceSidebar
      brand={<strong>ModalPlane<span className="brand-dot">.</span></strong>} brandIcon={<Layers3 size={23} />}
      brandLabel="ModalPlane 工作台" onBrandClick={() => navigate("/workspace")}
      items={nav} activeId={active} onSelect={navigate} collapsed={collapsed} onCollapsedChange={setCollapsed}
      sectionLabel="WORKSPACE" navigationLabel="主导航" labels={{ collapse: "收起侧栏", expand: "展开侧栏" }}
      workspace={{ icon: <span className="user-avatar">{user.name.slice(0, 1).toUpperCase()}</span>, name: user.name, description: "个人工作空间" }}
      footer={<div className="sidebar-foot"><span>v0.1 · Foundation</span><IconButton icon={<LogOut size={16} />} label="退出登录" onClick={() => { void logout(); }} /></div>}
    /></div>
    <div className="main-column">
      <header className="topbar"><div className="topbar-breadcrumb"><Layers3 className="mobile-brand" size={20} /><span>个人工作空间</span><span className="slash">/</span><strong>{nav.find((item) => item.id === active)?.label}</strong></div><div className="topbar-actions"><span className="alpha-label">EARLY ACCESS</span><IconButton icon={dark ? <Sun size={17} /> : <Moon size={17} />} label={dark ? "切换浅色主题" : "切换深色主题"} onClick={changeTheme} /><Button variant="ghost" size="sm" asChild><a href="https://github.com/asharca/ui" target="_blank" rel="noreferrer">UI 组件 <ArrowUpRight size={14} /></a></Button></div></header>
      <nav className="mobile-nav" aria-label="移动导航">{nav.map((item) => <Button key={item.id} variant={active === item.id ? "secondary" : "ghost"} size="sm" aria-current={active === item.id ? "page" : undefined} onClick={() => navigate(item.id)}>{item.icon}{item.label}</Button>)}<IconButton icon={<LogOut size={16} />} label="退出登录" onClick={() => { void logout(); }} /></nav>
      <main id="main-content" className="page-content">{logoutError && <p role="alert">{logoutError}</p>}<Outlet /></main>
      <footer className="page-footer"><span>ModalPlane · 内容理解与生成</span><span>由 @asharca/ui 构建</span></footer>
    </div>
  </div>;
}
