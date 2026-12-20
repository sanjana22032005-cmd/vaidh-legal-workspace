import { Folder, FolderOpen, Layers } from "lucide-react";
import type { FolderNode } from "@/lib/folders";
import { cn } from "@/lib/utils";

function Row({
  label,
  count,
  depth,
  active,
  open,
  root = false,
  onSelect,
}: {
  label: string;
  count: number;
  depth: number;
  active: boolean;
  open: boolean;
  root?: boolean;
  onSelect: () => void;
}) {
  const Icon = root ? Layers : open ? FolderOpen : Folder;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      style={{ paddingLeft: `${0.625 + depth * 0.875}rem` }}
      className={cn(
        "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-md py-1.5 pr-2.5 text-left text-sm transition-colors",
        active
          ? "bg-accent font-medium text-accent-foreground"
          : "text-foreground hover:bg-accent/50",
      )}
    >
      <Icon className="size-4 text-muted-foreground" aria-hidden />
      <span className="truncate">{label}</span>
      <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
    </button>
  );
}

function Nodes({
  nodes,
  depth,
  selected,
  onSelect,
}: {
  nodes: FolderNode[];
  depth: number;
  selected: string | undefined;
  onSelect: (path: string | undefined) => void;
}) {
  return (
    <ul className="space-y-0.5">
      {nodes.map((node) => {
        const open = selected === node.path || (selected?.startsWith(`${node.path}/`) ?? false);
        return (
          <li key={node.path}>
            <Row
              label={node.name}
              count={node.count}
              depth={depth}
              active={selected === node.path}
              open={open}
              onSelect={() => onSelect(node.path)}
            />
            {node.children.length > 0 ? (
              <div className="mt-0.5">
                <Nodes
                  nodes={node.children}
                  depth={depth + 1}
                  selected={selected}
                  onSelect={onSelect}
                />
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Folders of the case, built from each item's folder path. */
export function FolderTree({
  nodes,
  total,
  selected,
  onSelect,
}: {
  nodes: FolderNode[];
  total: number;
  selected: string | undefined;
  onSelect: (path: string | undefined) => void;
}) {
  return (
    <nav aria-label="Folders" className="space-y-0.5">
      <Row
        root
        label="All files"
        count={total}
        depth={0}
        active={selected === undefined}
        open={false}
        onSelect={() => onSelect(undefined)}
      />
      <Nodes nodes={nodes} depth={0} selected={selected} onSelect={onSelect} />
    </nav>
  );
}
