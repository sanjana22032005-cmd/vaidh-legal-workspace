/**
 * Sign-in hints for mock mode only. The login screen shows these when VITE_API_MODE
 * is not "real"; nothing here is used against the FastAPI backend.
 */
import type { FirmRole } from "@/lib/api/types";
import { MOCK_PASSWORD, firms, users } from "./fixtures";

export interface DemoAccount {
  email: string;
  displayName: string;
  firmName: string;
  firmRole: FirmRole;
}

export const demoPassword = MOCK_PASSWORD;

export const demoAccounts: DemoAccount[] = users.map((u) => ({
  email: u.email,
  displayName: u.display_name,
  firmName: firms.find((f) => f.id === u.firm_id)?.name ?? "",
  firmRole: u.firm_role,
}));
