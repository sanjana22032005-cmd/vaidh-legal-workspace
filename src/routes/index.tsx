import { createFileRoute, redirect } from "@tanstack/react-router";

// The signed-in home is the dashboard; the guard there sends signed-out visitors to /login.
export const Route = createFileRoute("/")({
  beforeLoad: () => {
    throw redirect({ to: "/dashboard" });
  },
});
