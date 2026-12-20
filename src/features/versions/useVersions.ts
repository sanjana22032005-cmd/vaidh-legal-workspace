import { useCallback, useEffect, useRef, useState } from "react";
import { api, type VersionTimelineItem, type VersionsQuery } from "@/lib/api";

export interface VersionsState {
  /** `loading` only until the first page for this query arrives; a reload keeps the list on screen. */
  status: "loading" | "success" | "error";
  items: VersionTimelineItem[];
  error: unknown;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: unknown;
  loadMore: () => void;
  reload: () => void;
}

/** D3 · the saved-version timeline, one page at a time. */
export function useVersions(caseId: string, docId: string, query: VersionsQuery): VersionsState {
  const { branch_id, kind, limit } = query;
  const [state, setState] = useState<{ status: VersionsState["status"]; items: VersionTimelineItem[]; error: unknown; next: string | null }>({
    status: "loading",
    items: [],
    error: null,
    next: null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  const generation = useRef(0);
  const shownFor = useRef("");

  useEffect(() => {
    const controller = new AbortController();
    const mine = ++generation.current;
    const queryKey = JSON.stringify([caseId, docId, branch_id, kind, limit]);
    // A different query starts from an empty list; the same query reloads in place.
    if (shownFor.current !== queryKey) setState({ status: "loading", items: [], error: null, next: null });
    setLoadMoreError(null);
    api.documents
      .versions(
        caseId,
        docId,
        { ...(branch_id ? { branch_id } : {}), ...(kind ? { kind } : {}), ...(limit ? { limit } : {}) },
        { signal: controller.signal },
      )
      .then(
        (page) => {
          if (generation.current !== mine) return;
          shownFor.current = queryKey;
          setState({ status: "success", items: page.items, error: null, next: page.next_cursor });
        },
        (error: unknown) => {
          if (controller.signal.aborted || generation.current !== mine) return;
          shownFor.current = "";
          setState({ status: "error", items: [], error, next: null });
        },
      );
    return () => controller.abort();
  }, [caseId, docId, branch_id, kind, limit, nonce]);

  const next = state.next;
  const loadMore = useCallback(() => {
    if (!next) return;
    const mine = generation.current;
    setLoadingMore(true);
    setLoadMoreError(null);
    api.documents
      .versions(caseId, docId, {
        ...(branch_id ? { branch_id } : {}),
        ...(kind ? { kind } : {}),
        ...(limit ? { limit } : {}),
        cursor: next,
      })
      .then(
        (page) => {
          if (generation.current !== mine) return;
          setState((current) => ({ ...current, items: [...current.items, ...page.items], next: page.next_cursor }));
        },
        (error: unknown) => {
          if (generation.current === mine) setLoadMoreError(error);
        },
      )
      .finally(() => setLoadingMore(false));
  }, [caseId, docId, branch_id, kind, limit, next]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return {
    status: state.status,
    items: state.items,
    error: state.error,
    hasMore: state.next !== null,
    loadingMore,
    loadMoreError,
    loadMore,
    reload,
  };
}
