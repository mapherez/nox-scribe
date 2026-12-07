import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import { readStored, routeHref, storeValue, type Navigate, type User } from "./workspace";
export type IconName =
  | "home"
  | "folder"
  | "book"
  | "file"
  | "search"
  | "arrow"
  | "back"
  | "check"
  | "menu"
  | "collapse"
  | "people"
  | "trash"
  | "settings"
  | "translate"
  | "undo"
  | "history"
  | "memory"
  | "warning"
  | "close"
  | "download"
  | "plus"
  | "edit"
  | "review"
  | "chevron";
const paths: Record<IconName, string> = {
  home: "M3 10 12 3l9 7v11h-7v-7h-4v7H3z",
  folder: "M2 6h7l2 2h11v12H2z",
  book: "M12 5C8 3 5 3 2 4v15c3-1 6-1 10 1 4-2 7-2 10-1V4c-3-1-6-1-10 1zm0 0v15",
  file: "M5 2h9l5 5v15H5z M14 2v6h5 M8 13h8 M8 17h6",
  search: "M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  arrow: "M3 12h17m-7-7 7 7-7 7",
  back: "M21 12H4m7-7-7 7 7 7",
  check: "m3 12 6 6L21 5",
  menu: "M3 6h18M3 12h18M3 18h18",
  collapse: "M3 4h18v16H3z M9 4v16m8-11-3 3 3 3",
  people:
    "M16 21v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M16 3a4 4 0 0 1 0 8 M17 14a5 5 0 0 1 4 5v2",
  trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  settings: "M4 6h6m4 0h6M4 12h10m4 0h2M4 18h2m4 0h10 M10 3v6m4 0v6M7 15v6",
  translate: "M2 5h12M8 2v3m4 0c-.6 5-4 9-9 12m2-9c1 3 4 5 7 7m1 6 4-11 5 11m-7-4h5",
  undo: "M9 5 3 11l6 6 M4 11h10a6 6 0 0 1 6 6v2",
  history: "M3 4v6h6 M4 10a9 9 0 1 1 0 6 M12 7v6l4 2",
  memory: "M3 6c0-5 18-5 18 0s-18 5-18 0zm0 0v12c0 5 18 5 18 0V6M3 12c0 5 18 5 18 0",
  warning: "M12 3 2 21h20z M12 9v5m0 3v1",
  close: "m5 5 14 14m0-14L5 19",
  download: "M12 3v12m-5-5 5 5 5-5 M3 16v5h18v-5",
  plus: "M12 3v18M3 12h18",
  edit: "m4 16 12-12 4 4L8 20l-5 1z",
  review: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  chevron: "m9 5 7 7-7 7",
};
export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Brand() {
  return (
    <>
      nox<span className="brand-dot">·</span>scribe
    </>
  );
}
const destinations = [
  ["home", "Início", "home"],
  ["projects", "Projetos", "folder"],
  ["translations", "Tradução", "translate"],
  ["reviews", "Revisão", "review"],
  ["glossaries", "Glossários", "book"],
  ["memories", "Memórias", "memory"],
  ["people", "Colaboradores", "people"],
  ["settings", "Definições", "settings"],
  ["trash", "Lixo", "trash"],
] as const;
export type Destination = (typeof destinations)[number][0];
export function currentDestination(
  project: string | null,
  doc: string | null,
  page: string | null,
): Destination {
  if (page === "suggestions" || page === "new-review") return "reviews";
  if (page === "new-translation") return "translations";
  if (page === "resources") return "glossaries";
  if (project && !doc) return "projects";
  return destinations.find(([id]) => id === page)?.[0] || (project ? "projects" : "home");
}
export function RouteLink({
  project,
  doc,
  page,
  navigate,
  children,
  className,
  current,
  title,
  label,
}: {
  project?: string;
  doc?: string;
  page?: string;
  navigate: Navigate;
  children: ReactNode;
  className?: string;
  current?: boolean;
  label?: string;
  title?: string;
}) {
  const follow = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    e.preventDefault();
    navigate(project, doc, page);
  };
  return (
    <a
      className={className}
      href={routeHref(project, doc, page)}
      aria-label={label}
      title={title}
      aria-current={current ? "page" : undefined}
      onClick={follow}
    >
      {children}
    </a>
  );
}
const narrowNavigation = "(max-width: 960px)";
function subscribeNavWidth(notify: () => void) {
  const match = window.matchMedia(narrowNavigation);
  match.addEventListener("change", notify);
  return () => match.removeEventListener("change", notify);
}
export function Shell({
  children,
  active,
  user,
  navigate,
  menuOpen,
  openMenu,
  closeMenu,
}: {
  children: ReactNode;
  active: Destination;
  user: User;
  navigate: Navigate;
  menuOpen: boolean;
  openMenu: () => void;
  closeMenu: () => void;
}) {
  const narrow = useSyncExternalStore(
    subscribeNavWidth,
    () => window.matchMedia(narrowNavigation).matches,
    () => false,
  );
  const preference = "scribe:compact-sidebar:" + encodeURIComponent(user.Subject);
  const [collapsed, setCollapsed] = useState(() => readStored<boolean>(preference) === true);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!menuOpen) return;
    if (!narrow) {
      closeMenu();
      return;
    }
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    const previous = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      el.close();
      document.documentElement.style.overflow = previous;
    };
  }, [menuOpen, narrow, closeMenu]);
  const brand = (
    <RouteLink className="brand" label="nox-scribe · Início" navigate={navigate}>
      <Brand />
    </RouteLink>
  );
  const items = (
    <nav id="primary-navigation" className="primary-nav" aria-label="Navegação principal">
      {destinations.map(([id, label, icon]) => (
        <RouteLink
          key={id}
          className="nav"
          current={id === active}
          navigate={navigate}
          page={id === "home" ? undefined : id}
          label={label}
          title={!narrow && collapsed ? label : undefined}
        >
          <Icon name={icon} />
          <span>{label}</span>
        </RouteLink>
      ))}
    </nav>
  );
  const account = (
    <div className="account">
      <span className="avatar" aria-hidden="true">
        {Array.from((user.Name || user.Email).trim())[0]?.toLocaleUpperCase()}
      </span>
      <div>
        <strong>{user.Name || user.Email}</strong>
        <small>{user.Owner ? "Proprietário" : "Colaborador"}</small>
      </div>
    </div>
  );
  return (
    <div className={"app" + (!narrow && collapsed ? " rail-compact" : "")}>
      <a className="skip" href="#content">
        Ir para o conteúdo
      </a>
      {narrow ? (
        <>
          <header className="mobile-bar">
            <button
              type="button"
              className="nav-toggle"
              aria-label="Abrir menu de navegação"
              aria-expanded={menuOpen}
              aria-controls="navigation-drawer"
              aria-haspopup="dialog"
              onClick={openMenu}
            >
              <Icon name="menu" />
            </button>
            {brand}
          </header>
          <dialog
            ref={dialog}
            id="navigation-drawer"
            className="navigation-drawer"
            aria-label="Menu de navegação"
            inert={!menuOpen}
            aria-hidden={menuOpen ? undefined : true}
            onCancel={(e) => {
              e.preventDefault();
              closeMenu();
            }}
            onClick={(e) => {
              if (
                e.target === e.currentTarget &&
                e.clientX >= e.currentTarget.getBoundingClientRect().right
              )
                closeMenu();
            }}
          >
            <div className="drawer-mast">
              {brand}
              <button
                type="button"
                className="nav-toggle"
                autoFocus
                aria-label="Fechar menu"
                onClick={closeMenu}
              >
                <Icon name="close" />
              </button>
            </div>
            {items}
            {account}
          </dialog>
        </>
      ) : (
        <aside className="sidebar">
          <div className="rail-mast">
            {!collapsed && brand}
            <button
              type="button"
              className="nav-toggle"
              aria-expanded={!collapsed}
              aria-controls="primary-navigation"
              aria-label={collapsed ? "Expandir barra lateral" : "Recolher barra lateral"}
              title={collapsed ? "Expandir barra lateral" : "Recolher barra lateral"}
              onClick={() => {
                setCollapsed(!collapsed);
                storeValue(preference, !collapsed);
              }}
            >
              <Icon name={collapsed ? "menu" : "collapse"} />
            </button>
          </div>
          {items}
          {account}
        </aside>
      )}
      <main id="content" className="main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    const focus = document.activeElement;
    el?.showModal();
    return () => {
      el?.close();
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target !== ref.current) return;
        const box = ref.current.getBoundingClientRect();
        if (
          e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom
        )
          onClose();
      }}
    >
      <header className="drawer-head">
        <h2>{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Fechar">
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function Meter({ value, total, label }: { value: number; total: number; label: string }) {
  return <progress aria-label={label} max={total || 1} value={value} />;
}
export function Search({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (s: string) => void;
  label: string;
}) {
  return (
    <label className="search">
      <Icon name="search" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
export function Notice({
  children,
  onClose,
  error = false,
}: {
  children: ReactNode;
  onClose?: () => void;
  error?: boolean;
}) {
  return (
    <div className={"notice" + (error ? " error" : "")} role={error ? "alert" : "status"}>
      <div>{children}</div>
      {onClose && (
        <button className="icon-btn" onClick={onClose} aria-label="Fechar mensagem">
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}
