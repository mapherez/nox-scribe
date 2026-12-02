import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { request } from "./api";
import { Editor, type LeaveGuard } from "./Editor";
import { Resources } from "./Resources";
import { Home, ProjectView } from "./WorkspaceViews";
import { Brand, NavItem, Notice, Shell } from "./ui";
import type { Doc, Navigate, Project, User } from "./workspace";
import "./style.css";

function useLocation(guard: LeaveGuard) {
  const [route, setRoute] = useState(() => new URLSearchParams(location.search));
  const accepted = useRef(location.pathname + location.search);
  const navigate: Navigate = (p, d, page) => {
    void (async () => {
      if (guard.current && !(await guard.current())) return;
      const next = new URLSearchParams();
      if (p) next.set("project", p);
      if (d) next.set("document", d);
      if (page) next.set("page", page);
      const url = "/" + (next.size ? "?" + next.toString() : "");
      if (url !== accepted.current) history.pushState(null, "", url);
      accepted.current = url;
      setRoute(next);
      window.scrollTo(0, 0);
    })();
  };
  useEffect(() => {
    const back = async () => {
      const url = location.pathname + location.search;
      if (guard.current && !(await guard.current())) {
        history.pushState(null, "", accepted.current);
        return;
      }
      accepted.current = url;
      setRoute(new URLSearchParams(location.search));
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [guard]);
  return {
    projectId: route.get("project"),
    docId: route.get("document"),
    page: route.get("page"),
    navigate,
  };
}
function App() {
  const guard: LeaveGuard = useRef(null);
  const { projectId, docId, page, navigate } = useLocation(guard);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const refresh = useCallback(async () => {
    const p = await request<Project[]>("/api/projects");
    setProjects(p);
  }, []);
  useEffect(() => {
    let mounted = true;
    request<User>("/api/me")
      .then(async (u) => {
        if (!mounted) return;
        if (u.RenewLogin) {
          location.assign(
            "/auth/nox/start?return_to=" + encodeURIComponent(location.pathname + location.search),
          );
          return;
        }
        setUser(u);
        await refresh();
      })
      .catch((e) => {
        if (mounted) setError(e.message);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [refresh]);
  useEffect(() => {
    if (!user || docId || (page && page !== "projects")) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const d = await request<Doc[]>(
          projectId ? "/api/projects/" + projectId + "/documents" : "/api/documents",
        );
        if (alive) setDocs(d);
      } catch (e) {
        if (alive) setError((e as Error).message);
      } finally {
        if (alive)
          timer = setTimeout(() => {
            if (!document.hidden) void load();
            else timer = setTimeout(load, 8000);
          }, 8000);
      }
    };
    setDocs(null);
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [user, docId, projectId, page]);
  const logout = () => {
    void (async () => {
      try {
        if (guard.current && !(await guard.current())) return;
        await request("/api/logout", "POST");
        location.reload();
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  };
  if (loading || !user)
    return (
      <div className="login">
        <div className="brand">
          <Brand />
        </div>
        {loading ? (
          <p role="status">A abrir a área de trabalho…</p>
        ) : (
          <>
            <h1>Área de tradução e revisão</h1>
            <a className="button primary" href="/auth/nox/start">
              Entrar com NoX Login
            </a>
          </>
        )}
      </div>
    );
  const project = projects.find((p) => p.id === projectId);
  if (docId && project)
    return (
      <Editor
        key={user.Subject + ":" + docId}
        user={user}
        id={docId}
        project={project}
        initialPage={page}
        navigate={navigate}
        guard={guard}
        logout={logout}
      />
    );
  const sidebar = (
    <>
      <NavItem icon="home" active={!page && !projectId} onClick={() => navigate()}>
        Início
      </NavItem>
      <NavItem
        icon="folder"
        active={!!projectId || page === "projects"}
        onClick={() => navigate(undefined, undefined, "projects")}
      >
        Projetos
      </NavItem>
      <NavItem
        icon="book"
        active={page === "resources"}
        onClick={() => navigate(undefined, undefined, "resources")}
      >
        Recursos
      </NavItem>
    </>
  );
  return (
    <Shell sidebar={sidebar} user={user} home={() => navigate()} logout={logout}>
      {error && (
        <Notice error onClose={() => setError("")}>
          {error}
        </Notice>
      )}
      {page === "resources" ? (
        <Resources setError={setError} projects={projects} />
      ) : project ? (
        <ProjectView
          key={project.id}
          project={project}
          docs={docs}
          user={user}
          navigate={navigate}
          page={page}
          refresh={refresh}
          setError={setError}
        />
      ) : projectId ? (
        <div className="empty">
          <p>Este projeto não está disponível.</p>
          <button className="button" onClick={() => navigate()}>
            Voltar ao início
          </button>
        </div>
      ) : (
        <Home
          user={user}
          projects={projects}
          docs={docs}
          navigate={navigate}
          refresh={refresh}
          setError={setError}
          projectsOnly={page === "projects"}
        />
      )}
    </Shell>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
