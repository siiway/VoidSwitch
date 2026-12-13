// Client-side mirror of the backend's model allow-list glob grammar, so the
// token editor can preview which catalog models a pattern covers right now.
//
// The grammar is shell wildcards, not path globs: `*` spans "/" (so
// `openrouter/*` covers `openrouter/stealth/x`), `?` is one character, and
// `[abc]` / `[a-z]` / `[!abc]` are sets. This matches
// backend/internal/handlers/model_patterns.go:globMatch; keep the two in step.

function escapeLiteral(ch: string): string {
  return /[\\^$.*+?()[\]{}|/]/.test(ch) ? `\\${ch}` : ch;
}

/** Compiles one pattern to an anchored RegExp, or null if never matchable. */
export function globToRegExp(pattern: string): RegExp | null {
  const p = Array.from(pattern);
  let out = "^";
  let i = 0;
  while (i < p.length) {
    const ch = p[i];
    if (ch === "*") {
      while (i + 1 < p.length && p[i + 1] === "*") i++;
      out += ".*";
      i++;
      continue;
    }
    if (ch === "?") {
      out += ".";
      i++;
      continue;
    }
    if (ch === "[") {
      let j = i + 1;
      let negate = false;
      if (j < p.length && (p[j] === "!" || p[j] === "^")) {
        negate = true;
        j++;
      }
      let body = "";
      let closed = false;
      let first = true;
      while (j < p.length) {
        if (p[j] === "]" && !first) {
          closed = true;
          break;
        }
        first = false;
        if (j + 2 < p.length && p[j + 1] === "-" && p[j + 2] !== "]") {
          const lo = p[j].replace(/[\\\]^]/g, "\\$&");
          const hi = p[j + 2].replace(/[\\\]^]/g, "\\$&");
          body += `${lo}-${hi}`;
          j += 3;
          continue;
        }
        body += p[j].replace(/[\\\]^]/g, "\\$&");
        j++;
      }
      if (!closed) {
        out += escapeLiteral("[");
        i++;
        continue;
      }
      out += negate ? `[^${body}]` : `[${body}]`;
      i = j + 1;
      continue;
    }
    out += escapeLiteral(ch);
    i++;
  }
  out += "$";
  try {
    return new RegExp(out, "u");
  } catch {
    return null;
  }
}

/** Whether name matches an fnmatch-style pattern (see globToRegExp). */
export function globMatch(pattern: string, name: string): boolean {
  const re = globToRegExp(pattern);
  return re ? re.test(name) : false;
}
