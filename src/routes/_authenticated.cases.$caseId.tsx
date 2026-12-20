import { Outlet, createFileRoute } from "@tanstack/react-router";
import { CaseLayout } from "@/features/cases/CaseLayout";

export const Route = createFileRoute("/_authenticated/cases/$caseId")({
  component: CaseRoute,
});

function CaseRoute() {
  const { caseId } = Route.useParams();
  return (
    <CaseLayout caseId={caseId}>
      <Outlet />
    </CaseLayout>
  );
}
