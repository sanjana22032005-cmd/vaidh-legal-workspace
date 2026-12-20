import type { SystemApi } from "../contract";
import { http } from "../http";
import type { HealthResponse } from "../types";

export const realSystemApi: SystemApi = {
  async health(options) {
    const { data } = await http.get<HealthResponse>("/health", { ...options });
    return data;
  },
};
