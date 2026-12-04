import { CopyButton } from "./CopyButton.tsx";

// A command or config the reader pastes somewhere. The scroll area is focusable so a keyboard can reach long lines.
export function CodeBlock({ code, title, copyLabel, wrap = false }: { code: string; title?: string; copyLabel?: string; wrap?: boolean }) {
  return (
    <div className="codeblock">
      <div className="codeblock__bar">
        <span>{title ?? ""}</span>
        <CopyButton text={code} label={copyLabel ?? (title ? `Copy ${title}` : "Copy")} />
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <pre className={wrap ? "codeblock__pre codeblock__pre--wrap" : "codeblock__pre"} tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
