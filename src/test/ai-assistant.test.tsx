import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantScreen } from "@/features/assistant/AssistantScreen";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  listRequests: vi.fn(),
  listContextItems: vi.fn(),
  workspaceGet: vi.fn(),
  acceptProposal: vi.fn(),
  rejectProposal: vi.fn(),
}));

vi.mock("@/features/cases/CaseLayout", () => ({
  useCase: () => ({
    detail: {
      id: "case-1",
      name: "Sahyadri acquisition",
      ai_enabled: true,
      restricted: false,
      my_role: "partner",
    },
  }),
  useCan: () => true,
}));

vi.mock("@/components/nav/AppLink", () => ({
  AppLink: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      workspace: { get: mocks.workspaceGet },
      ai: {
        status: mocks.status,
        listRequests: mocks.listRequests,
        listContextItems: mocks.listContextItems,
        acceptProposal: mocks.acceptProposal,
        rejectProposal: mocks.rejectProposal,
        createRequest: vi.fn(),
        cancelRequest: vi.fn(),
        retryRequest: vi.fn(),
        createContextItem: vi.fn(),
        deleteContextItem: vi.fn(),
        demoControl: vi.fn(),
      },
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.workspaceGet.mockResolvedValue({ documents: [], sources: [] });
  mocks.listContextItems.mockResolvedValue({ items: [] });
});

describe("AssistantScreen", () => {
  it("shows Gemini active badge and free-tier privacy notice when Gemini is configured", async () => {
    mocks.status.mockResolvedValue({
      provider: "gemini",
      model: "gemini-3.5-flash-lite",
      configured: true,
      demo_mode: false,
      workflows: ["rewrite", "summarize", "explain", "draft", "suggest"],
      free_tier_privacy_notice: "Use synthetic test documents only on the free tier.",
    });
    mocks.listRequests.mockResolvedValue({ items: [] });
    render(<AssistantScreen />);
    expect(await screen.findByText(/Gemini · gemini-3.5-flash-lite/i)).toBeTruthy();
    expect(await screen.findByText(/synthetic test documents/i)).toBeTruthy();
  });

  it("renders quota-exhausted error clearly on failed requests", async () => {
    mocks.status.mockResolvedValue({
      provider: "gemini",
      model: "gemini-3.5-flash-lite",
      configured: true,
      demo_mode: false,
      workflows: ["rewrite"],
      free_tier_privacy_notice: null,
    });
    mocks.listRequests.mockResolvedValue({
      items: [
        {
          id: "req-1",
          case_id: "case-1",
          document_id: "doc-1",
          branch_id: "br-1",
          requested_by: "u-1",
          input_revision_id: "rev-1",
          input_working_version: 1,
          selection_block_id: "b-1",
          selection_start: 0,
          selection_end: 10,
          selection_text: "Hello text",
          selection_text_hash: "a".repeat(64),
          instruction: "Rewrite clearly",
          action_type: "rewrite",
          provider_key: "gemini",
          model_name: "gemini-3.5-flash-lite",
          demo_scenario: null,
          status: "failed",
          progress: 35,
          attempt_no: 1,
          context_snapshot: [],
          failure_code: "ai_quota_exceeded",
          failure_message: "Quota reached",
          proposal: null,
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:00Z",
          finished_at: "2026-12-21T00:00:00Z",
          cancelled_at: null,
        },
      ],
    });
    render(<AssistantScreen />);
    expect(await screen.findByText(/Free-tier rate limit or quota reached/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Retry/i })).toBeTruthy();
  });

  it("shows stale warning for outdated suggestions and review buttons for pending proposals", async () => {
    mocks.status.mockResolvedValue({
      provider: "demo",
      model: "demo-scripted-v1",
      configured: true,
      demo_mode: true,
      workflows: ["rewrite"],
      free_tier_privacy_notice: null,
    });
    mocks.listRequests.mockResolvedValue({
      items: [
        {
          id: "req-stale",
          case_id: "case-1",
          document_id: "doc-1",
          branch_id: "br-1",
          requested_by: "u-1",
          input_revision_id: "rev-1",
          input_working_version: 1,
          selection_block_id: "b-1",
          selection_start: 0,
          selection_end: 10,
          selection_text: "Old text",
          selection_text_hash: "a".repeat(64),
          instruction: "Rewrite clearly",
          action_type: "rewrite",
          provider_key: "demo",
          model_name: "demo-scripted-v1",
          demo_scenario: "DELAYED_RESULT",
          status: "waiting_for_review",
          progress: 100,
          attempt_no: 1,
          context_snapshot: [],
          failure_code: null,
          failure_message: null,
          proposal: {
            id: "prop-1",
            attempt_no: 1,
            provider_reply_id: "demo-1",
            delivery_count: 1,
            disposition: "stale_selection",
            proposed_text: "Outdated rewrite",
            source_refs: [],
            proposal_status: "stale",
            stale_reason: "selection_changed",
            reject_reason: null,
            applied_revision_id: null,
            decided_at: null,
            created_at: "2026-12-21T00:00:00Z",
          },
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:00Z",
          finished_at: null,
          cancelled_at: null,
        },
        {
          id: "req-ok",
          case_id: "case-1",
          document_id: "doc-1",
          branch_id: "br-1",
          requested_by: "u-1",
          input_revision_id: "rev-1",
          input_working_version: 1,
          selection_block_id: "b-1",
          selection_start: 0,
          selection_end: 10,
          selection_text: "Current text",
          selection_text_hash: "b".repeat(64),
          instruction: "Explain clause",
          action_type: "explain",
          provider_key: "demo",
          model_name: "demo-scripted-v1",
          demo_scenario: "NORMAL",
          status: "waiting_for_review",
          progress: 100,
          attempt_no: 1,
          context_snapshot: [],
          failure_code: null,
          failure_message: null,
          proposal: {
            id: "prop-2",
            attempt_no: 1,
            provider_reply_id: "demo-2",
            delivery_count: 1,
            disposition: "proposed",
            proposed_text: "Clear explanation",
            source_refs: [],
            proposal_status: "pending_review",
            stale_reason: null,
            reject_reason: null,
            applied_revision_id: null,
            decided_at: null,
            created_at: "2026-12-21T00:00:00Z",
          },
          created_at: "2026-12-21T00:00:00Z",
          updated_at: "2026-12-21T00:00:00Z",
          finished_at: null,
          cancelled_at: null,
        },
      ],
    });
    render(<AssistantScreen />);
    await waitFor(() => {
      expect(screen.getByText(/Stale: selection changed/i)).toBeTruthy();
      expect(screen.getByRole("button", { name: /Accept & save version/i })).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Reject$/i })).toBeTruthy();
    });
  });
});
