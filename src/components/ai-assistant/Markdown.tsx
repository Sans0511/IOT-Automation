"use client";

import type { ReactNode } from "react";

type Alignment = "left" | "center" | "right";

const ALIGNMENT_CLASS: Record<Alignment, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();

  if (trimmed.startsWith("|")) {
    trimmed = trimmed.slice(1);
  }

  if (trimmed.endsWith("|")) {
    trimmed = trimmed.slice(0, -1);
  }

  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  if (!line.includes("|")) {
    return false;
  }

  const cells = splitTableRow(line);
  return (
    cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
  );
}

function alignmentFor(cell: string): Alignment {
  const trimmed = cell.trim();

  if (trimmed.startsWith(":") && trimmed.endsWith(":")) {
    return "center";
  }

  if (trimmed.endsWith(":")) {
    return "right";
  }

  return "left";
}

function isHr(line: string): boolean {
  return /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line);
}

function isUnorderedItem(line: string): boolean {
  return /^\s{0,3}[-*+]\s+/.test(line);
}

function isOrderedItem(line: string): boolean {
  return /^\s{0,3}\d+[.)]\s+/.test(line);
}

function isBlockStart(line: string, next?: string): boolean {
  if (!line.trim()) {
    return true;
  }

  if (
    /^\s{0,3}```/.test(line) ||
    /^\s{0,3}#{1,6}\s+/.test(line) ||
    /^\s{0,3}>/.test(line) ||
    isHr(line) ||
    isUnorderedItem(line) ||
    isOrderedItem(line)
  ) {
    return true;
  }

  return (
    line.includes("|") &&
    next !== undefined &&
    isTableSeparator(next)
  );
}

/**
 * Renders a deliberately small Markdown subset as React nodes.
 *
 * Raw HTML is never parsed or injected; unsupported syntax stays literal text.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${index}`;

    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800 dark:bg-slate-800 dark:text-slate-100"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(
        <strong
          key={key}
          className="font-semibold text-slate-900 dark:text-white"
        >
          {renderInline(token.slice(2, -2), key)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), key)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);

      if (link) {
        nodes.push(
          <a
            key={key}
            href={link[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-emerald-700 underline decoration-emerald-300 underline-offset-2 hover:text-emerald-800 dark:text-emerald-300 dark:decoration-emerald-700 dark:hover:text-emerald-200"
          >
            {link[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }

    lastIndex = match.index + token.length;
    index += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();

  return (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  );
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  let display = code;

  if (
    language === "json" ||
    language === "jsonc" ||
    (!language && looksLikeJson(code))
  ) {
    try {
      display = JSON.stringify(JSON.parse(code), null, 2);
    } catch {
      // Streaming JSON is incomplete until the final chunk arrives.
    }
  }

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-950 dark:border-slate-700">
      {language ? (
        <div className="border-b border-slate-800 px-3 py-1 font-mono text-[10px] uppercase tracking-wide text-slate-400">
          {language}
        </div>
      ) : null}
      <pre className="overflow-x-auto p-3 text-xs leading-relaxed text-slate-100">
        <code>{display}</code>
      </pre>
    </div>
  );
}

function Heading({
  level,
  content,
  keyPrefix,
}: {
  level: number;
  content: string;
  keyPrefix: string;
}) {
  const children = renderInline(content, keyPrefix);
  const className =
    level <= 2
      ? "mt-1 text-base font-semibold text-slate-900 dark:text-white"
      : "mt-1 text-sm font-semibold text-slate-900 dark:text-white";

  if (level === 1) {
    return <h1 className={className}>{children}</h1>;
  }

  if (level === 2) {
    return <h2 className={className}>{children}</h2>;
  }

  if (level === 3) {
    return <h3 className={className}>{children}</h3>;
  }

  if (level === 4) {
    return <h4 className={className}>{children}</h4>;
  }

  if (level === 5) {
    return <h5 className={className}>{children}</h5>;
  }

  return <h6 className={className}>{children}</h6>;
}

function TableView({
  header,
  alignments,
  rows,
  keyPrefix,
}: {
  header: string[];
  alignments: Alignment[];
  rows: string[][];
  keyPrefix: string;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="bg-slate-50 dark:bg-slate-950">
          <tr>
            {header.map((cell, cellIndex) => (
              <th
                key={`${keyPrefix}-h-${cellIndex}`}
                className={`whitespace-nowrap border-b border-slate-200 px-3 py-2 font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200 ${
                  ALIGNMENT_CLASS[alignments[cellIndex] ?? "left"]
                }`}
              >
                {renderInline(cell, `${keyPrefix}-h-${cellIndex}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map((row, rowIndex) => (
            <tr key={`${keyPrefix}-r-${rowIndex}`}>
              {header.map((_, cellIndex) => (
                <td
                  key={`${keyPrefix}-r-${rowIndex}-${cellIndex}`}
                  className={`px-3 py-2 align-top text-slate-600 dark:text-slate-300 ${
                    ALIGNMENT_CLASS[alignments[cellIndex] ?? "left"]
                  }`}
                >
                  {renderInline(
                    row[cellIndex] ?? "",
                    `${keyPrefix}-r-${rowIndex}-${cellIndex}`,
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function parseBlocks(text: string): ReactNode[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const key = `block-${index}`;
    const fence = /^\s{0,3}```([\w.+-]*)\s*$/.exec(line);

    if (fence) {
      const language = fence[1] ?? "";
      const code: string[] = [];
      index += 1;

      while (index < lines.length && !/^\s{0,3}```+\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }

      if (index < lines.length) {
        index += 1;
      }

      blocks.push(
        <CodeBlock key={key} code={code.join("\n")} language={language} />,
      );
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);

    if (heading) {
      blocks.push(
        <Heading
          key={key}
          level={heading[1].length}
          content={heading[2]}
          keyPrefix={key}
        />,
      );
      index += 1;
      continue;
    }

    if (isHr(line)) {
      blocks.push(
        <hr
          key={key}
          className="border-slate-200 dark:border-slate-700"
        />,
      );
      index += 1;
      continue;
    }

    if (line.trimStart().startsWith(">")) {
      const quote: string[] = [];

      while (
        index < lines.length &&
        lines[index].trimStart().startsWith(">")
      ) {
        quote.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }

      blocks.push(
        <blockquote
          key={key}
          className="space-y-1 border-l-2 border-emerald-300 pl-3 text-slate-600 dark:border-emerald-700 dark:text-slate-300"
        >
          {quote.map((quoteLine, quoteIndex) => (
            <p key={`${key}-q-${quoteIndex}`}>
              {renderInline(quoteLine, `${key}-q-${quoteIndex}`)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    const nextLine = lines[index + 1];

    if (line.includes("|") && nextLine && isTableSeparator(nextLine)) {
      const header = splitTableRow(line);
      const alignments = splitTableRow(nextLine).map(alignmentFor);
      const rows: string[][] = [];
      index += 2;

      while (
        index < lines.length &&
        lines[index].trim() &&
        lines[index].includes("|")
      ) {
        rows.push(splitTableRow(lines[index]));
        index += 1;
      }

      blocks.push(
        <TableView
          key={key}
          header={header}
          alignments={alignments}
          rows={rows}
          keyPrefix={key}
        />,
      );
      continue;
    }

    if (isUnorderedItem(line) || isOrderedItem(line)) {
      const ordered = isOrderedItem(line);
      const items: string[] = [];

      while (index < lines.length) {
        const current = lines[index];
        const match = ordered
          ? /^\s{0,3}\d+[.)]\s+(.*)$/.exec(current)
          : /^\s{0,3}[-*+]\s+(.*)$/.exec(current);

        if (!match) {
          break;
        }

        items.push(match[1]);
        index += 1;
      }

      const itemNodes = items.map((item, itemIndex) => (
        <li key={`${key}-i-${itemIndex}`}>
          {renderInline(item, `${key}-i-${itemIndex}`)}
        </li>
      ));

      blocks.push(
        ordered ? (
          <ol key={key} className="list-decimal space-y-1 pl-5">
            {itemNodes}
          </ol>
        ) : (
          <ul key={key} className="list-disc space-y-1 pl-5">
            {itemNodes}
          </ul>
        ),
      );
      continue;
    }

    const paragraph: string[] = [line.trim()];
    index += 1;

    while (index < lines.length) {
      const current = lines[index];

      if (!current.trim() || isBlockStart(current, lines[index + 1])) {
        break;
      }

      paragraph.push(current.trim());
      index += 1;
    }

    blocks.push(
      <p key={key}>{renderInline(paragraph.join(" "), key)}</p>,
    );
  }

  return blocks;
}

export function Markdown({ text }: { text: string }) {
  const trimmed = text.trim();
  let prettyJson: string | null = null;

  if (looksLikeJson(trimmed)) {
    try {
      prettyJson = JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      // Incomplete JSON while streaming falls through to the Markdown parser.
    }
  }

  if (prettyJson) {
    return (
      <div className="space-y-2 text-sm leading-relaxed">
        <CodeBlock code={prettyJson} language="json" />
      </div>
    );
  }

  return (
    <div className="space-y-2 break-words text-sm leading-relaxed">
      {parseBlocks(text)}
    </div>
  );
}
