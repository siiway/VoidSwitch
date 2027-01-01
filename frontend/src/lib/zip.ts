// Minimal ZIP reader for the skill uploader. Uses the browser's native
// DecompressionStream("deflate-raw") instead of a zip dependency: only stored
// and deflated entries are read, which is what every zip tool writes by default.

interface ZipEntry {
  name: string;
  compression: number;
  compressedSize: number;
  offset: number;
}

function findEOCD(view: DataView): number {
  const min = Math.max(0, view.byteLength - 0xffff - 22);
  for (let i = view.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) return i;
  }
  return -1;
}

function decodeName(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream unavailable");
  }
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const stream = new Blob([ab]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/** Read every file of a zip archive into a path → text map. */
export async function readZipTextFiles(file: Blob): Promise<Record<string, string>> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEOCD(view);
  if (eocd < 0) throw new Error("not a zip file");
  const count = view.getUint16(eocd + 10, true);
  let ptr = view.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) throw new Error("corrupt zip directory");
    const compression = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const offset = view.getUint32(ptr + 42, true);
    const name = decodeName(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    if (!name.endsWith("/")) {
      entries.push({ name, compression, compressedSize, offset });
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  const out: Record<string, string> = {};
  for (const entry of entries) {
    if (view.getUint32(entry.offset, true) !== 0x04034b50) throw new Error("corrupt zip entry");
    const nameLen = view.getUint16(entry.offset + 26, true);
    const extraLen = view.getUint16(entry.offset + 28, true);
    const start = entry.offset + 30 + nameLen + extraLen;
    const raw = bytes.subarray(start, start + entry.compressedSize);
    let data: Uint8Array;
    if (entry.compression === 0) {
      data = raw;
    } else if (entry.compression === 8) {
      data = await inflateRaw(raw);
    } else {
      throw new Error(`unsupported zip compression (${entry.compression})`);
    }
    out[entry.name] = decodeName(data);
  }
  return out;
}

/**
 * Normalise an uploaded skill's files into the flat "SKILL.md" + "references/…"
 * layout: strip the single top-level folder (a zip/folder extracted from a
 * `skills/<name>/` directory) and drop OS junk files.
 */
export function normalizeSkillFiles(files: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [rawPath, body] of Object.entries(files)) {
    const path = rawPath.replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!path || path.endsWith("/")) continue;
    if (path.includes("__MACOSX/") || path.split("/").pop()?.startsWith(".")) continue;
    cleaned[path] = body;
  }
  const top = new Set<string>();
  for (const path of Object.keys(cleaned)) {
    const idx = path.indexOf("/");
    if (idx > 0) top.add(path.slice(0, idx));
  }
  // A single wrapping directory that holds SKILL.md (at any depth) is unwrapped.
  if (top.size >= 1) {
    for (const dir of top) {
      if (cleaned[`${dir}/SKILL.md`] !== undefined) {
        const rest: Record<string, string> = {};
        for (const [path, body] of Object.entries(cleaned)) {
          if (path.startsWith(`${dir}/`)) rest[path.slice(dir.length + 1)] = body;
        }
        return rest;
      }
    }
  }
  return cleaned;
}
