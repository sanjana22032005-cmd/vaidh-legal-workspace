/** The workspace tree is built from `folder_path` prefixes (slash-separated, "" is the case root). */
export interface FolderNode {
  name: string;
  path: string;
  /** Items in this folder and everything beneath it. */
  count: number;
  children: FolderNode[];
}

export function buildFolderTree(paths: readonly string[]): FolderNode[] {
  const root: FolderNode = { name: "", path: "", count: 0, children: [] };
  for (const path of paths) {
    let node = root;
    for (const segment of path.split("/").filter(Boolean)) {
      const childPath = node.path ? `${node.path}/${segment}` : segment;
      let child = node.children.find((c) => c.path === childPath);
      if (!child) {
        child = { name: segment, path: childPath, count: 0, children: [] };
        node.children.push(child);
        node.children.sort((a, b) => a.name.localeCompare(b.name));
      }
      child.count += 1;
      node = child;
    }
  }
  return root.children;
}

/** True when `folderPath` is `selected` or lies beneath it. No selection matches everything. */
export function isInFolder(folderPath: string, selected: string | undefined): boolean {
  if (!selected) return true;
  return folderPath === selected || folderPath.startsWith(`${selected}/`);
}

export function folderPaths(nodes: readonly FolderNode[]): string[] {
  return nodes.flatMap((node) => [node.path, ...folderPaths(node.children)]);
}
