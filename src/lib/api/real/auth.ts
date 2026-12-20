import type { AuthApi } from "../contract";
import { setCsrfToken } from "../csrf";
import { http } from "../http";
import type { LoginResponse, MeResponse } from "../types";

export const realAuthApi: AuthApi = {
  async login(body, options) {
    const { data } = await http.post<LoginResponse>("/auth/login", { body, ...options });
    setCsrfToken(data.csrf_token);
    return data;
  },
  async logout(options) {
    await http.post<void>("/auth/logout", { ...options });
    setCsrfToken(null);
  },
  async me(options) {
    const { data } = await http.get<MeResponse>("/auth/me", { ...options });
    setCsrfToken(data.csrf_token);
    return data;
  },
};
