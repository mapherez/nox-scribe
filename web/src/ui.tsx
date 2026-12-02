import { useEffect, useRef, useState, type ReactNode } from "react";
import type { User } from "./workspace";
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
  menu: "M3 5h18M3 12h18M3 19h18",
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
export function NavItem({
  children,
  icon,
  active,
  onClick,
}: {
  children: ReactNode;
  icon?: IconName;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={"nav" + (active ? " active" : "")}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
    >
      {icon && <Icon name={icon} />}
      <span>{children}</span>
    </button>
  );
}
export function Shell({
  children,
  sidebar,
  user,
  home,
  logout,
}: {
  children: ReactNode;
  sidebar: ReactNode;
  user: User;
  home: () => void;
  logout: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="app">
      <a className="skip" href="#content">
        Ir para o conteúdo
      </a>
      <aside className={"sidebar" + (open ? " open" : "")}>
        <div className="brand-bar">
          <button className="brand" aria-label="nox-scribe · Início" onClick={home}>
            <Brand />
          </button>
          <button
            className="menu-toggle"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls="app-navigation"
          >
            <Icon name={open ? "close" : "menu"} />
            Menu
          </button>
        </div>
        <div className="side-content" id="app-navigation">
          <nav
            aria-label="Navegação"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest("button")) setOpen(false);
            }}
          >
            {sidebar}
          </nav>
          <div className="account">
            <span title={user.Email}>{user.Name || user.Email}</span>
            <button onClick={logout}>Sair</button>
          </div>
        </div>
      </aside>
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
        if (e.target === ref.current && e.clientX < ref.current.getBoundingClientRect().left)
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
