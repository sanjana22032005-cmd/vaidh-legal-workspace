import { createFileRoute } from "@tanstack/react-router";
import { AssistantScreen } from "@/features/assistant/AssistantScreen";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/cases/$caseId/assistant")({
  head: () => pageHead("AI assistant", "Where AI drafting help for this case will be. Not available yet."),
  component: AssistantScreen,
});
