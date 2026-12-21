import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditorAiPanel } from "@/features/editor/EditorAiPanel";
import { api, type AiTaskRequest } from "@/lib/api";

const BASE_BRANCH_REF = { caseId: "c-1", documentId: "d-1", branchId: "b-1" };
const BASE_ANCHOR = {
  blockId: "11111111-1111-1111-1111-111111111111",
  text: "The Seller shall not exceed INR 3,000,000.",
  start: 0,
  end: 40,
};

function makeReq(overrides: Partial<AiTaskRequest> = {}): AiTaskRequest {
  return {
    id: "req-1",
    case_id: "c-1",
    document_id: "d-1",
    branch_id: "b-1",
    requested_by: "u-1",
    input_revision_id: "rev-1",
    input_working_version: 2,
    selection_block_id: BASE_ANCHOR.blockId,
    selection_start: 0,
    selection_end: 40,
    selection_text: BASE_ANCHOR.text,
    selection_text_hash: "a".repeat(64),
    instruction: "Rewrite clearly",
    action_type: "rewrite",
    provider_key: "gemini",
    model_name: "gemini-3.5-flash-lite",
    demo_scenario: null,
    status: "waiting_for_review",
    progress: 100,
    attempt_no: 1,
    context_snapshot: [],
    failure_code: null,
    failure_message: null,
    proposal: {
      id: "prop-1",
      attempt_no: 1,
      provider_reply_id: "gem-1",
      delivery_count: 1,
      disposition: "applied_as_proposal",
      proposed_text: "The Seller's liability is capped at INR 3,000,000.",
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
    finished_at: "2026-12-21T00:00:01Z",
    cancelled_at: null,
    ...overrides,
  };
}

describe("EditorAiPanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api.ai, "status").mockResolvedValue({
      provider: "gemini",
      model: "gemini-3.5-flash-lite",
      configured: true,
      demo_mode: false,
      workflows: [
        "rewrite",
        "summarize",
        "explain",
        "draft",
        "suggest",
        "fix_grammar",
        "improve_clarity",
        "change_tone",
      ],
      free_tier_privacy_notice: "Use synthetic test documents only.",
    });
    vi.spyOn(api.ai, "listContextItems").mockResolvedValue({ items: [] });
  });

  it("renders all 8 AI actions, captures selection, and shows preview/accept/reject/insert/copy/retry", async () => {
    vi.spyOn(api.ai, "createRequest").mockResolvedValue(makeReq());
    const acceptSpy = vi.spyOn(api.ai, "acceptProposal").mockResolvedValue({
      request: makeReq({
        status: "completed",
        proposal: {
          ...makeReq().proposal!,
          proposal_status: "accepted",
          applied_revision_id: "rev-2",
        },
      }),
      proposal: {
        ...makeReq().proposal!,
        proposal_status: "accepted",
        applied_revision_id: "rev-2",
      },
      revision: {
        id: "rev-2",
        document_id: "d-1",
        revision_no: 2,
        kind: "ai_accept",
        branch_name: "main",
        author: { id: "u-1", display_name: "Arjun" },
        change_note: "Accepted AI rewrite suggestion",
        content_hash: "b".repeat(64),
        parent_revision_id: "rev-1",
        merge_parent_revision_id: null,
        restored_from_revision_id: null,
        created_at: "2026-12-21T00:00:02Z",
      },
      branch: {
        id: "b-1",
        document_id: "d-1",
        name: "main",
        is_default: true,
        created_from_revision_id: "rev-1",
        head_revision_id: "rev-2",
        head_version: 2,
        working_version: 3,
        saved_version: 3,
        dirty: false,
        created_by: { id: "u-1", display_name: "Arjun" },
        created_at: "2026-12-21T00:00:00Z",
      },
    });
    const beforeAccept = vi.fn().mockResolvedValue(undefined);
    const onAccepted = vi.fn().mockResolvedValue(undefined);
    const onInsert = vi.fn().mockReturnValue(true);

    render(
      <EditorAiPanel
        branchRef={BASE_BRANCH_REF}
        branchName="main"
        headVersion={1}
        anchor={BASE_ANCHOR}
        getBlocks={() => [{ block_id: BASE_ANCHOR.blockId, runs: [{ text: BASE_ANCHOR.text }] }]}
        canUse
        editable
        aiEnabled
        restricted={false}
        captureRequest={1}
        onClose={vi.fn()}
        onShowBlock={vi.fn()}
        beforeAccept={beforeAccept}
        onAccepted={onAccepted}
        onInsertAtCursor={onInsert}
      />,
    );

    await waitFor(() => expect(screen.getByText("Gemini")).toBeInTheDocument());
    for (const label of [
      "Rewrite",
      "Summarize",
      "Explain",
      "Draft",
      "Suggest",
      "Fix Grammar",
      "Improve Clarity",
      "Change Tone",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: /rewrite with gemini/i }));
    await waitFor(() =>
      expect(
        screen.getByText("The Seller's liability is capped at INR 3,000,000."),
      ).toBeInTheDocument(),
    );

    expect(screen.getByRole("button", { name: "Accept" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Insert" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Copy" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Insert" }));
    expect(onInsert).toHaveBeenCalledWith("The Seller's liability is capped at INR 3,000,000.");

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(acceptSpy).toHaveBeenCalledTimes(1));
    expect(beforeAccept).toHaveBeenCalledTimes(1);
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it("blocks generation on restricted cases and shows warning", async () => {
    render(
      <EditorAiPanel
        branchRef={BASE_BRANCH_REF}
        branchName="main"
        headVersion={1}
        anchor={BASE_ANCHOR}
        getBlocks={() => [{ block_id: BASE_ANCHOR.blockId, runs: [{ text: BASE_ANCHOR.text }] }]}
        canUse
        editable
        aiEnabled={false}
        restricted
        captureRequest={1}
        onClose={vi.fn()}
        onShowBlock={vi.fn()}
        beforeAccept={vi.fn()}
        onAccepted={vi.fn()}
        onInsertAtCursor={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText(/ai assistance is disabled for this case/i)).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /rewrite with gemini/i })).toBeDisabled();
  });

  it("disables Accept on stale proposals", async () => {
    vi.spyOn(api.ai, "createRequest").mockResolvedValue(
      makeReq({
        proposal: {
          ...makeReq().proposal!,
          proposal_status: "stale",
          stale_reason: "selection_changed",
        },
      }),
    );

    render(
      <EditorAiPanel
        branchRef={BASE_BRANCH_REF}
        branchName="main"
        headVersion={1}
        anchor={BASE_ANCHOR}
        getBlocks={() => [{ block_id: BASE_ANCHOR.blockId, runs: [{ text: BASE_ANCHOR.text }] }]}
        canUse
        editable
        aiEnabled
        restricted={false}
        captureRequest={1}
        onClose={vi.fn()}
        onShowBlock={vi.fn()}
        beforeAccept={vi.fn()}
        onAccepted={vi.fn()}
        onInsertAtCursor={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByText("Gemini")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /rewrite with gemini/i }));
    await waitFor(() => expect(screen.getByText(/stale suggestion/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
  });
});
