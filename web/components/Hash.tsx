import { shortHash } from "../lib/format.ts";
import { fileHref } from "../lib/server.ts";
import { CopyButton } from "./CopyButton.tsx";

// A content hash. Short on screen, full in the title and on the clipboard. When the API stores the bytes that
// hash to it (`file`), a link opens them: the reader can fetch the file and hash it again.
export function Hash({ value, file = false, label }: { value: string; file?: boolean; label?: string }) {
  return (
    <span className="hash">
      <span className="hash__value" title={value}>
        {shortHash(value)}
      </span>
      <CopyButton text={value} label={`Copy ${label ?? "hash"} ${value}`} />
      {file ? (
        <a className="hash__open" href={fileHref(value)} target="_blank" rel="noreferrer">
          open file
        </a>
      ) : null}
    </span>
  );
}
