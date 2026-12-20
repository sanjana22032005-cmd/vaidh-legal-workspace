import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { clearAllSyncStorage } from "@/lib/sync/storage";
import { closeAllCollaborationSockets } from "@/lib/sync/wsTransport";
import { api, hasCode, onUnauthenticated, type LoginRequest, type MeResponse } from "@/lib/api";

export type SessionState =
  | { status: "loading" }
  | { status: "authenticated"; me: MeResponse }
  /** `byUser` is true after an explicit sign-out, as opposed to a missing or ended session. */
  | { status: "unauthenticated"; byUser: boolean }
  /** GET /auth/me failed for a reason other than "no session" (server down, network). */
  | { status: "error"; error: unknown };

interface SessionContextValue {
  state: SessionState;
  /** A1, then A3 for the memberships. Throws ApiError on failure. */
  login: (credentials: LoginRequest) => Promise<void>;
  /** A2. The local session is cleared even if the request fails. */
  logout: () => Promise<void>;
  /** Re-read GET /auth/me (after creating a case, or to retry a failed bootstrap). */
  refresh: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/**
 * Session bootstrap. The session itself is an HttpOnly cookie the app never reads;
 * what is known about the user comes only from GET /auth/me.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const generation = useRef(0);

  const load = useCallback(async (showLoading: boolean) => {
    const mine = ++generation.current;
    if (showLoading) setState({ status: "loading" });
    try {
      const me = await api.auth.me();
      if (mine === generation.current) setState({ status: "authenticated", me });
    } catch (error) {
      if (mine !== generation.current) return;
      setState(
        hasCode(error, "unauthenticated")
          ? { status: "unauthenticated", byUser: false }
          : { status: "error", error },
      );
    }
  }, []);

  useEffect(() => {
    void load(true);
  }, [load]);

  // Any request that comes back 401 unauthenticated ends the session everywhere.
  useEffect(
    () =>
      onUnauthenticated(() => {
        closeAllCollaborationSockets();
        generation.current++;
        setState((current) =>
          current.status === "unauthenticated"
            ? current
            : { status: "unauthenticated", byUser: false },
        );
      }),
    [],
  );

  const login = useCallback(
    async (credentials: LoginRequest) => {
      await api.auth.login(credentials);
      await load(false);
    },
    [load],
  );

  const logout = useCallback(async () => {
    try {
      await api.auth.logout();
    } finally {
      // Close active WebSockets and clear unsent offline draft text on sign-out.
      closeAllCollaborationSockets();
      clearAllSyncStorage();
      generation.current++;
      setState({ status: "unauthenticated", byUser: true });
    }
  }, []);

  const refresh = useCallback(() => load(false), [load]);

  const value = useMemo(() => ({ state, login, logout, refresh }), [state, login, logout, refresh]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside SessionProvider");
  return value;
}

/** The signed-in user. Only for screens rendered inside the authenticated shell. */
export function useMe(): MeResponse {
  const { state } = useSession();
  if (state.status !== "authenticated")
    throw new Error("useMe used outside the authenticated shell");
  return state.me;
}
