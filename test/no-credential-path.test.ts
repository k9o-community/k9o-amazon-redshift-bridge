import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Source sweep: this surface-only bridge must hold no Kibo call and no credential path.
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe("no kibo calls under src/", () => {
  const files = walk(join(import.meta.dir, "..", "src"));
  test("src/ is non-empty", () => {
    expect(files.length).toBeGreaterThan(0);
  });
  for (const needle of ["kibo.encrypt", "kibo.decrypt", ".kibo."]) {
    test(`no file contains ${needle}`, () => {
      expect(files.filter((f) => readFileSync(f, "utf8").includes(needle))).toEqual([]);
    });
  }
});
