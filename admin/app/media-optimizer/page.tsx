import { redirect } from "next/navigation";

// The Image Optimizer lives under Media as a tab (Ahsan
// 2026-12-11); this route only forwards old links there.
export default function MediaOptimizerRedirect() {
  redirect("/media?tab=optimizer");
}
