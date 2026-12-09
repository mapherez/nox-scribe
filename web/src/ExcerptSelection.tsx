import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "./ui";
import { plainDocumentText } from "./workspace";

export type ExcerptPick = { side: "source" | "target"; text: string };
type Pick = ExcerptPick & { block: string; rect: DOMRect; field: HTMLElement };

// A textarea exposes character offsets but no DOM Range. Measure its text with
// the same wrapping and scroll position, including selections made by keyboard.
function textareaRect(area: HTMLTextAreaElement, start: number, end: number) {
  const mirror = document.createElement("div");
  const style = getComputedStyle(area),
    box = area.getBoundingClientRect();
  for (const key of [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "line-height",
    "letter-spacing",
    "word-spacing",
    "tab-size",
    "text-indent",
    "text-align",
    "direction",
    "padding",
    "word-break",
    "overflow-wrap",
    "text-transform",
  ])
    mirror.style.setProperty(key, style.getPropertyValue(key));
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    whiteSpace: "pre-wrap",
    width: area.clientWidth + "px",
    left: box.left + area.clientLeft - area.scrollLeft + "px",
    top: box.top + area.clientTop - area.scrollTop + "px",
  });
  const node = document.createTextNode(area.value);
  mirror.append(node);
  document.body.append(mirror);
  try {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return Array.from(range.getClientRects()).find(
      (r) =>
        r.height && r.bottom > Math.max(0, box.top) && r.top < Math.min(innerHeight, box.bottom),
    );
  } finally {
    mirror.remove();
  }
}

function selectionIn(root: HTMLElement): Pick | null {
  const area = document.activeElement;
  let field: HTMLElement | null = null,
    text = "",
    rect: DOMRect | undefined;
  const selection = window.getSelection();
  if (selection?.rangeCount && !selection.isCollapsed) {
    const range = selection.getRangeAt(0);
    const start = range.startContainer;
    field =
      (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>(
        "[data-excerpt-side]",
      ) ?? null;
    if (
      field &&
      !(field instanceof HTMLTextAreaElement) &&
      root.contains(field) &&
      field.contains(range.endContainer)
    ) {
      text = range.toString().trim();
      rect = Array.from(range.getClientRects()).find(
        (r) => r.width && r.height && r.bottom > 0 && r.top < innerHeight,
      );
    } else field = null;
  }
  if (
    !rect &&
    area instanceof HTMLTextAreaElement &&
    root.contains(area) &&
    area.dataset.excerptSide &&
    area.selectionEnd > area.selectionStart
  ) {
    field = area;
    let { selectionStart: start, selectionEnd: end } = area;
    if (area.dataset.docx === "true") {
      // A selection may begin or end inside an editor formatting token.
      for (const token of area.value.matchAll(/<\/?[bi]>|&(lt|gt|amp);/g)) {
        const a = token.index,
          b = a + token[0].length;
        if (start > a && start < b) start = b;
        if (end > a && end < b) end = a;
      }
    }
    text = plainDocumentText(area.value.slice(start, end), area.dataset.docx === "true").trim();
    if (text) rect = textareaRect(area, start, end);
  }
  const block = field?.closest<HTMLElement>("[data-excerpt-block]")?.dataset.excerptBlock;
  const side = field?.dataset.excerptSide;
  if (!field || !text || !rect || !block || (side !== "source" && side !== "target")) return null;
  return { field, block, side, text, rect };
}

export function ExcerptSelection({
  root,
  choose,
}: {
  root: RefObject<HTMLDivElement | null>;
  choose: (id: string, pick: ExcerptPick) => void;
}) {
  const [pick, setPick] = useState<Pick | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const keyboardPick = useRef<Pick | null>(null);
  useEffect(() => {
    const editor = root.current;
    if (!editor) return;
    let frame = 0,
      dragging = false,
      dismissed = false;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (document.activeElement === button.current && button.current) return;
        setPick(!dragging && !dismissed ? selectionIn(editor) : null);
      });
    };
    const selectionChanged = () => {
      dismissed = false;
      update();
    };
    const down = (e: PointerEvent) => {
      if (button.current?.contains(e.target as Node)) return;
      dragging = true;
      dismissed = !editor.contains(e.target as Node);
      setPick(null);
    };
    const up = () => {
      dragging = false;
      update();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && button.current) {
        dismissed = true;
        setPick(null);
      } else if (
        e.key === "Tab" &&
        !e.shiftKey &&
        button.current &&
        (document.activeElement === document.body || editor.contains(document.activeElement))
      ) {
        const selected = selectionIn(editor);
        if (!selected) return;
        // The button may still show the previous selection until the next frame.
        // Capture the current text before moving focus away from the editor.
        keyboardPick.current = selected;
        e.preventDefault();
        button.current.focus({ preventScroll: true });
      }
    };
    document.addEventListener("selectionchange", selectionChanged);
    editor.addEventListener("select", selectionChanged, true);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", selectionChanged);
      editor.removeEventListener("select", selectionChanged, true);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [root]);
  useLayoutEffect(() => {
    const el = button.current;
    if (!pick || !el) return;
    const { rect } = pick,
      v = window.visualViewport;
    const x = v?.offsetLeft ?? 0,
      y = v?.offsetTop ?? 0,
      w = v?.width ?? innerWidth,
      h = v?.height ?? innerHeight;
    const above = rect.top - el.offsetHeight - 8;
    const below = rect.bottom + 8;
    const preferBelow =
      matchMedia("(pointer: coarse)").matches && below + el.offsetHeight <= y + h - 4;

    el.style.left =
      Math.max(
        x + 6,
        Math.min(x + w - el.offsetWidth - 6, rect.left + (rect.width - el.offsetWidth) / 2),
      ) + "px";
    el.style.top =
      Math.max(
        y + 4,
        Math.min(y + h - el.offsetHeight - 4, preferBelow || above < y + 4 ? below : above),
      ) + "px";
  }, [pick]);
  if (!pick) return null;
  return (
    <button
      ref={button}
      className="excerpt-bubble"
      type="button"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          const focus = pick.field.matches("button,textarea")
            ? pick.field
            : pick.field.closest<HTMLElement>(".segment");
          focus?.focus({ preventScroll: true });
        }
      }}
      onPointerDown={(e) => e.preventDefault()}
      onBlur={() => {
        keyboardPick.current = null;
      }}
      onClick={() => {
        const selected = keyboardPick.current ?? pick;
        keyboardPick.current = null;
        choose(selected.block, { side: selected.side, text: selected.text });
        setPick(null);
      }}
    >
      <Icon name="memory" />
      Adicionar à memória
    </button>
  );
}
