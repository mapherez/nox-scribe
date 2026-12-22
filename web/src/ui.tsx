import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  Database,
  Download,
  Eye,
  FileText,
  Folder,
  History,
  House,
  Languages,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RotateCcw,
  Search as SearchIcon,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  Undo2,
  UsersRound,
  X,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  language,
  languagePattern,
  readStored,
  routeHref,
  storeValue,
  type Navigate,
  type User,
} from "./workspace";
const icons = {
  home: House,
  folder: Folder,
  book: BookOpen,
  file: FileText,
  search: SearchIcon,
  arrow: ArrowRight,
  back: ArrowLeft,
  check: Check,
  menu: Menu,
  collapse: PanelLeftClose,
  expand: PanelLeftOpen,
  people: UsersRound,
  trash: Trash2,
  settings: SlidersHorizontal,
  translate: Languages,
  undo: Undo2,
  history: History,
  memory: Database,
  warning: TriangleAlert,
  close: X,
  download: Download,
  plus: Plus,
  edit: Pencil,
  review: Eye,
  suggestion: MessageSquare,
  retry: RotateCcw,
  chevron: ChevronRight,
};
type IconName = keyof typeof icons;

export function Icon({ name }: { name: IconName }) {
  const LucideIcon = icons[name];
  return <LucideIcon aria-hidden="true" focusable="false" size={19} strokeWidth={1.55} />;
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
type Destination = (typeof destinations)[number][0];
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
              <Icon name={collapsed ? "expand" : "collapse"} />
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
export type EntriesPage<T> = { entries: T[]; page: number; page_size: number; total: number };
export function MemoryPagination({
  result,
  change,
  busy = false,
}: {
  result: EntriesPage<unknown>;
  change: (page: number) => void;
  busy?: boolean;
}) {
  const { page, page_size: size, total } = result;
  if (!total) return null;
  return (
    <nav className="memory-pagination" aria-label="Páginas da memória">
      {total > size && (
        <button
          type="button"
          className="icon-btn"
          aria-label="Página anterior"
          title="Página anterior"
          disabled={busy || page <= 1}
          onClick={() => change(page - 1)}
        >
          <Icon name="back" />
        </button>
      )}
      <span role="status">
        {(page - 1) * size + 1}–{Math.min(page * size, total)} de {total}{" "}
        {total === 1 ? "entrada" : "entradas"}
      </span>
      {total > size && (
        <button
          type="button"
          className="icon-btn"
          aria-label="Página seguinte"
          title="Página seguinte"
          disabled={busy || page * size >= total}
          onClick={() => change(page + 1)}
        >
          <Icon name="arrow" />
        </button>
      )}
    </nav>
  );
}
const languages = [
  "pt-PT",
  "pt-BR",
  "en",
  "en-GB",
  "en-US",
  "es",
  "es-MX",
  "fr",
  "de",
  "it",
  "nl",
  "pl",
  "ro",
  "el",
  "sv",
  "da",
  "fi",
  "no",
  "cs",
  "hu",
  "uk",
  "ru",
  "tr",
  "ar",
  "he",
  "hi",
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ko",
  "ca",
  "gl",
].sort((a, b) => language(a).localeCompare(language(b), "pt-PT"));

export function LanguageField({
  label,
  name,
  initial = "",
  disabled,
  onChange,
}: {
  label: string;
  name: "source_lang" | "target_lang";
  initial?: string;
  disabled?: boolean;
  onChange?: (code: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [other, setOther] = useState(!!initial && !languages.includes(initial));
  function update(code: string) {
    setValue(code);
    onChange?.(code);
  }
  return (
    <div className="stack-label">
      <label>
        {label}
        <select
          required
          disabled={disabled}
          name={other ? undefined : name}
          value={other ? "custom" : value}
          onChange={(e) => {
            const custom = e.target.value === "custom";
            setOther(custom);
            update(custom ? "" : e.target.value);
          }}
        >
          <option value="" disabled>
            Escolher língua
          </option>
          {languages.map((code) => (
            <option key={code} value={code}>
              {language(code)}
            </option>
          ))}
          <option value="custom">Outra língua…</option>
        </select>
      </label>
      {other && (
        <label>
          Código da língua
          <input
            required
            disabled={disabled}
            name={name}
            pattern={languagePattern}
            placeholder="Ex. fr-CA"
            title="Indica um código de língua, por exemplo fr-CA."
            value={value}
            onChange={(e) => update(e.target.value)}
          />
          {value && <small>{language(value)}</small>}
        </label>
      )}
    </div>
  );
}

export function useUnsavedChanges(
  guard: { current: (() => Promise<boolean>) | null },
  dirty: boolean,
  saving = false,
) {
  useEffect(() => {
    if (!dirty && !saving) return;
    const leave = async () =>
      !saving && window.confirm("Tens alterações por guardar. Queres sair e perdê-las?");
    guard.current = leave;
    const before = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", before);
    return () => {
      window.removeEventListener("beforeunload", before);
      if (guard.current === leave) guard.current = null;
    };
  }, [guard, dirty, saving]);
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
