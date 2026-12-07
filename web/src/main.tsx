import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { HttpError, request } from "./api";
import { Editor, type LeaveGuard } from "./Editor";
import { Resources } from "./Resources";
import { Home, NewWork, ProjectView, WorkQueue } from "./WorkspaceViews";
import { Brand, currentDestination, Notice, Shell } from "./ui";
import { People, Settings } from "./Administration";
import { routeHref, type Doc, type Navigate, type Project, type User } from "./workspace";
import { Trash, TrashFeedback } from "./Trash";
import "./style.css";

function useLocation(guard: LeaveGuard) {
  const [route, setRoute] = useState(() => new URLSearchParams(location.search));
  const accepted = useRef(location.pathname + location.search);
  const [menuOpen, setMenuOpen] = useState(() => history.state?.scribeMenu === true);
  const openMenu = useCallback(() => {
    if (!history.state?.scribeMenu) history.pushState({ scribeMenu: true }, "", location.href);
    setMenuOpen(true);
  }, []);
  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    if (history.state?.scribeMenu) history.back();
  }, []);
  const navigate: Navigate = (p, d, page) => {
    void (async () => {
      const url = routeHref(p, d, page);
      if (url === accepted.current || (guard.current && !(await guard.current()))) {
        if (history.state?.scribeMenu) closeMenu();
        return;
      }
      if (history.state?.scribeMenu) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
      setMenuOpen(false);
      accepted.current = url;
      setRoute(new URLSearchParams(location.search));
      window.scrollTo(0, 0);
    })();
  };
  useEffect(() => {
    const back = async () => {
      const url = location.pathname + location.search;
      setMenuOpen(history.state?.scribeMenu === true);
      if (url === accepted.current) return;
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
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    document.getElementById("content")?.focus({ preventScroll: true });
  }, [route]);
  return {
    menuOpen,
    openMenu,
    closeMenu,
    projectId: route.get("project"),
    docId: route.get("document"),
    page: route.get("page"),
    navigate,
  };
}
export function App() {
  const guard: LeaveGuard = useRef(null);
  const { projectId, docId, page, navigate, menuOpen, openMenu, closeMenu } = useLocation(guard);
  const [user, setUser] = useState<User | null>(null);
  const [trashRevision, setTrashRevision] = useState(0);
  const [trashMessage, setTrashMessage] = useState("");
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
        if (mounted && !(e instanceof HttpError && e.status === 401)) setError(e.message);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [refresh]);
  useEffect(() => {
    if (!user || docId || (page && !["projects", "translations", "reviews"].includes(page))) return;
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
  }, [user, docId, projectId, page, trashRevision]);
  const logout = (choose = false) => {
    void (async () => {
      try {
        if (guard.current && !(await guard.current())) return;
        await request("/api/logout", "POST");
        location.assign(choose ? "/auth/nox/start?account=choose" : "/");
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  };
  const active = currentDestination(projectId, docId, page);
  const project = projects.find((p) => p.id === projectId);
  useEffect(() => {
    const labels = {
      home: "Início",
      projects: "Projetos",
      translations: "Tradução",
      reviews: "Revisão",
      glossaries: "Glossários",
      memories: "Memórias de tradução",
      people: "Colaboradores",
      settings: "Definições",
      trash: "Lixo",
    };
    document.title = (project?.name || labels[active]) + " · nox-scribe";
  }, [active, project?.name, docId]);
  if (loading || !user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return (
      <main className="login">
        <div className="brand">
          <Brand />
        </div>
        {loading ? (
          <p role="status">A abrir a área de trabalho…</p>
        ) : (
          <>
            <h1>Área de tradução e revisão</h1>
            {error && <Notice error>{error}</Notice>}
            <a className="button primary" href={"/auth/nox/start?return_to=" + next}>
              Entrar com NoX Login
            </a>
            <a className="text-action" href={"/auth/nox/start?account=choose&return_to=" + next}>
              Escolher outra conta Google
            </a>
          </>
        )}
      </main>
    );
  }
  return (
    <TrashFeedback.Provider
      value={(message) => {
        setTrashMessage(message);
        setTrashRevision((n) => n + 1);
      }}
    >
      <Shell
        active={active}
        user={user}
        navigate={navigate}
        menuOpen={menuOpen}
        openMenu={openMenu}
        closeMenu={closeMenu}
      >
        {error && (
          <Notice error onClose={() => setError("")}>
            {error}
          </Notice>
        )}
        {trashMessage && (
          <div className="trash-feedback">
            <Notice onClose={() => setTrashMessage("")}>
              <span role="status">{trashMessage}</span>{" "}
              {active !== "trash" && (
                <button
                  className="text-action"
                  onClick={() => {
                    setTrashMessage("");
                    navigate(undefined, undefined, "trash");
                  }}
                >
                  Abrir Lixo
                </button>
              )}
            </Notice>
          </div>
        )}
        {project && docId ? (
          <Editor
            key={user.Subject + ":" + docId}
            user={user}
            id={docId}
            project={project}
            initialPage={page}
            navigate={navigate}
            guard={guard}
          />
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
        ) : projectId || docId ? (
          <div className="empty">
            <p>Este projeto não está disponível.</p>
            <button className="button" onClick={() => navigate(undefined, undefined, "projects")}>
              Ver projetos
            </button>
          </div>
        ) : page === "new-translation" || page === "new-review" ? (
          <NewWork
            key={page}
            mode={page === "new-review" ? "review" : "translation"}
            projects={projects}
            navigate={navigate}
            setError={setError}
          />
        ) : active === "translations" || active === "reviews" ? (
          <WorkQueue
            key={active}
            mode={active === "reviews" ? "review" : "translation"}
            projects={projects}
            docs={docs}
            navigate={navigate}
            user={user}
          />
        ) : active === "trash" ? (
          <Trash refresh={refresh} />
        ) : active === "people" ? (
          <People user={user} projects={projects} />
        ) : active === "settings" ? (
          <Settings user={user} logout={logout} />
        ) : active === "glossaries" || active === "memories" ? (
          <Resources key={active} kind={active} setError={setError} projects={projects} />
        ) : (
          <Home
            user={user}
            projects={projects}
            docs={docs}
            navigate={navigate}
            refresh={refresh}
            setError={setError}
            projectsOnly={active === "projects"}
          />
        )}
      </Shell>
    </TrashFeedback.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
