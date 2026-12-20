import { describe, expect, it } from "vitest";
import { buildFolderTree, isInFolder } from "@/lib/folders";

describe("workspace folder tree", () => {
  it("builds nested folders from folder_path prefixes and counts items beneath each", () => {
    const tree = buildFolderTree(["Sources", "Agreements", "Sources/Client", "Sources", ""]);
    expect(tree.map((n) => [n.path, n.count])).toEqual([
      ["Agreements", 1],
      ["Sources", 3],
    ]);
    expect(tree[1]?.children.map((n) => [n.path, n.count])).toEqual([["Sources/Client", 1]]);
  });

  it("matches a folder and its subfolders, but not a folder that only shares a prefix", () => {
    expect(isInFolder("Sources/Client", "Sources")).toBe(true);
    expect(isInFolder("Sources", "Sources")).toBe(true);
    expect(isInFolder("Sources2", "Sources")).toBe(false);
    expect(isInFolder("", undefined)).toBe(true);
  });
});
