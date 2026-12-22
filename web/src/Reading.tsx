import { Fragment } from "react";
import { editable, plainDocumentText, type Block } from "./workspace";

type Piece = { block: Block; gap: string };

// Rejoin fragments of the same paragraph without exposing Markdown delimiters.
export function readingParagraphs(blocks: Block[], scope: Block[], format: string) {
  const selected = new Set(scope.map((b) => b.id));
  const paragraphs: Piece[][] = [];
  let previous: Block | undefined;
  let gap = "";
  for (const block of blocks) {
    if (!editable(block)) {
      const text = block.target || block.source;
      if (block.meta?.kind === "code" && !/[\r\n]/.test(text)) gap += text.replace(/^`+|`+$/g, "");
      else gap += text;
      continue;
    }
    if (!selected.has(block.id)) {
      previous = undefined;
      gap = "";
      continue;
    }
    let join = false;
    let between = "";
    if (previous && !block.meta?.heading) {
      if (format === "docx") {
        join = !!block.meta?.path && previous.meta?.path === block.meta.path;
        if (join) {
          between =
            (/\s$/.test(previous.source) ? " " : "") +
            (gap.trim() ? "" : gap) +
            (block.meta?.before || "") +
            (/^\s/.test(block.source) ? " " : "");
        }
      } else if (format === "md" && gap.length > 0 && !/[\r\n|]/.test(gap)) {
        join = true;
        between = gap.replace(/\]\([^)]*\)|[[\]*_~]/g, "");
      } else if (
        /^(?:\r\n|\n|\r)$/.test(gap) &&
        !previous.meta?.heading &&
        !/^(?:[-*+•–—]|\d+[.)]|#{1,6}|>)\s/.test(block.source) &&
        !/^(?:[-*+•–—]|\d+[.)]|#{1,6}|>)\s/.test(previous.source) &&
        !/[.!?。！？:]["'»”’)]*$/.test(previous.source.trimEnd())
      ) {
        join = true;
        between = " ";
      }
    }
    if (!join) {
      paragraphs.push([]);
      between = block.meta?.before || "";
    }
    paragraphs[paragraphs.length - 1].push({ block, gap: between });
    gap = "";
    previous = block;
  }
  return paragraphs;
}

export function Reading({
  blocks,
  scope,
  format,
  language,
  size,
  target,
  numbers,
  open,
}: {
  blocks: Block[];
  scope: Block[];
  format: string;
  language: string;
  size: string;
  target: (block: Block) => string;
  numbers: Map<string, number>;
  open: (id: string) => void;
}) {
  return (
    <div className="continuous-reading" lang={language} data-size={size}>
      {readingParagraphs(blocks, scope, format).map((p) => {
        const first = p[0].block;
        const Tag = first.meta?.heading ? "h3" : "p";
        return (
          <Tag key={first.id} className={first.meta?.heading ? undefined : "prose"}>
            {p.map(({ block, gap }) => {
              const text = plainDocumentText(target(block), format === "docx").trim();
              return (
                <Fragment key={block.id}>
                  {gap}
                  <a
                    href={"#segment-" + block.id}
                    className={text ? undefined : "muted"}
                    title={"Voltar ao segmento " + numbers.get(block.id)}
                    onClick={(e) => {
                      e.preventDefault();
                      if (!window.getSelection()?.toString()) open(block.id);
                    }}
                  >
                    {text || "Por traduzir"}
                  </a>
                  {block.meta?.after}
                </Fragment>
              );
            })}
          </Tag>
        );
      })}
    </div>
  );
}
