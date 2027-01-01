import { describe, expect, test } from "bun:test";
import { normalizeSkillFiles, readZipTextFiles } from "../src/lib/zip";

function storedZip(files: Record<string, string>): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const data = enc.encode(text);
    const local = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(8, 0, true); // stored
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    chunks.push(local, data);

    const c = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    c.set(nameBytes, 46);
    central.push(c);
    offset += local.length + data.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) {
    chunks.push(c);
    cdSize += c.length;
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  chunks.push(eocd);
  return new Blob(chunks as BlobPart[]);
}

describe("skill upload zip", () => {
  test("reads stored entries", async () => {
    const files = await readZipTextFiles(
      storedZip({ "my-skill/SKILL.md": "# Skill", "my-skill/references/a.md": "A" }),
    );
    expect(files["my-skill/SKILL.md"]).toBe("# Skill");
    expect(files["my-skill/references/a.md"]).toBe("A");
  });

  test("unwraps a single top-level folder and drops junk", () => {
    const out = normalizeSkillFiles({
      "my-skill/SKILL.md": "# s",
      "my-skill/references/a.md": "a",
      "my-skill/.DS_Store": "x",
      "__MACOSX/my-skill/._SKILL.md": "x",
    });
    expect(out).toEqual({ "SKILL.md": "# s", "references/a.md": "a" });
  });

  test("keeps root-level SKILL.md as is", () => {
    const out = normalizeSkillFiles({ "SKILL.md": "# s", "references/x.txt": "x" });
    expect(out).toEqual({ "SKILL.md": "# s", "references/x.txt": "x" });
  });
});
