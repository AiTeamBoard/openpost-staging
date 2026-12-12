import * as React from "react";
import { cn } from "@/lib/utils";
import { isExternal, parseMarkdown, type Block, type Inline } from "./markdown";

/**
 * Renders the assistant's answer from the tree markdown.ts builds. React elements only — no innerHTML — and
 * links are already limited to http(s), mailto and paths on this site. A link on this site is a plain anchor:
 * the app navigates with full page loads, so it also opens in a new tab and can be forwarded.
 */

function renderInline(nodes: Inline[], keyPrefix = ""): React.ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}${index}`;
    switch (node.t) {
      case "text":
        return <React.Fragment key={key}>{node.v}</React.Fragment>;
      case "code":
        return (
          <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
            {node.v}
          </code>
        );
      case "strong":
        return <strong key={key}>{renderInline(node.c, `${key}.`)}</strong>;
      case "em":
        return <em key={key}>{renderInline(node.c, `${key}.`)}</em>;
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            className="text-primary underline underline-offset-2 hover:no-underline"
            {...(isExternal(node.href) ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            {renderInline(node.c, `${key}.`)}
          </a>
        );
    }
  });
}

const HEADING_CLASS: Record<number, string> = {
  1: "text-lg font-semibold",
  2: "text-base font-semibold",
  3: "text-sm font-semibold",
  4: "text-sm font-semibold",
  5: "text-sm font-medium",
  6: "text-sm font-medium",
};

function renderBlock(block: Block, key: string): React.ReactNode {
  switch (block.t) {
    case "p":
      return (
        <p key={key} className="whitespace-pre-line break-words">
          {renderInline(block.c)}
        </p>
      );
    case "h": {
      const Tag = `h${Math.min(6, block.level + 2)}` as "h3";
      return (
        <Tag key={key} className={cn("pt-1", HEADING_CLASS[block.level])}>
          {renderInline(block.c)}
        </Tag>
      );
    }
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag key={key} className={cn("space-y-1 pl-5", block.ordered ? "list-decimal" : "list-disc")}>
          {block.items.map((item, index) => (
            <li key={index} className="break-words" style={item.depth ? { marginLeft: `${item.depth * 1.25}rem` } : undefined}>
              {renderInline(item.c)}
            </li>
          ))}
        </Tag>
      );
    }
    case "code":
      return (
        <pre key={key} className="overflow-x-auto rounded-lg border bg-muted/60 p-3 font-mono text-xs leading-relaxed">
          <code>{block.v}</code>
        </pre>
      );
    case "quote":
      return (
        <blockquote key={key} className="space-y-2 border-l-2 pl-3 text-muted-foreground">
          {block.c.map((child, index) => renderBlock(child, `${key}.${index}`))}
        </blockquote>
      );
    case "table":
      return (
        <div key={key} className="overflow-x-auto rounded-lg border">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="bg-muted/50">
              <tr>
                {block.head.map((cell, index) => (
                  <th key={index} className="border-b px-3 py-1.5 font-medium">
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b last:border-b-0">
                  {row.map((cell, index) => (
                    <td key={index} className="px-3 py-1.5 align-top">
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "hr":
      return <hr key={key} className="my-1 border-border" />;
  }
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = React.useMemo(() => parseMarkdown(text), [text]);
  return <div className={cn("space-y-2 text-sm leading-relaxed", className)}>{blocks.map((block, index) => renderBlock(block, String(index)))}</div>;
}
