import type { AiApi } from "@/lib/api/contract";
import { ApiError } from "@/lib/api/errors";
import { delay } from "./state";

const notRealMode = () =>
  new ApiError({
    status: 503,
    code: "service_unavailable",
    message: "Use real API mode to run the AI assistant.",
  });

export const mockAiApi: AiApi = {
  async status(_caseId, options) {
    await delay(options?.signal);
    return {
      provider: "demo",
      model: "demo-scripted-v1",
      configured: false,
      demo_mode: true,
      workflows: ["rewrite", "summarize", "explain", "draft", "suggest"],
      free_tier_privacy_notice: null,
    };
  },
  async createRequest() {
    throw notRealMode();
  },
  async getRequest() {
    throw notRealMode();
  },
  async listRequests(_caseId, _query, options) {
    await delay(options?.signal);
    return { items: [] };
  },
  async cancelRequest() {
    throw notRealMode();
  },
  async retryRequest() {
    throw notRealMode();
  },
  async acceptProposal() {
    throw notRealMode();
  },
  async rejectProposal() {
    throw notRealMode();
  },
  async listContextItems(_caseId, options) {
    await delay(options?.signal);
    return { items: [] };
  },
  async createContextItem() {
    throw notRealMode();
  },
  async deleteContextItem() {
    throw notRealMode();
  },
  async demoControl() {
    throw notRealMode();
  },
};
