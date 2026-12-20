export type ApiMode = "mock" | "real";

/** VITE_API_MODE picks the implementation; anything other than "real" means mock. */
export const API_MODE: ApiMode = import.meta.env["VITE_API_MODE"] === "real" ? "real" : "mock";

/** Base URL of the FastAPI backend (API contracts §1.1). */
export const API_BASE_URL: string = (
  (import.meta.env["VITE_API_BASE_URL"] as string | undefined) ?? "/api/v1"
).replace(/\/+$/, "");
