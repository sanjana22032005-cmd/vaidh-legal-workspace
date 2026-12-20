import { createFileRoute } from "@tanstack/react-router";
import { SettingsScreen } from "@/features/settings/SettingsScreen";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_authenticated/settings")({
  head: () => pageHead("Settings", "Your profile, your firm, and how you are signed in."),
  component: SettingsScreen,
});
