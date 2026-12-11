"use client";

import React from "react";
import TopBar from "@/components/ui/TopBar";
import PermissionNotice from "@/components/ui/PermissionNotice";
import OptimizerStudio from "@/components/models/OptimizerStudio";
import { useAdminAuth } from "@/services/authContext";
import { useLanguage } from "@/services/i18n";

export default function MediaOptimizerPage() {
  const { isAuthenticated, user, hasPermission } = useAdminAuth();
  const { t } = useLanguage();
  const canView =
    typeof hasPermission !== "function" || hasPermission("Media", "view");

  const topBarUser = {
    name: user?.name || "Admin",
    role: user?.role || "Admin",
    email: user?.email,
    avatar: user?.avatar || "",
  };

  if (isAuthenticated && !canView) {
    return (
      <div className="flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3">
        <TopBar
          title={t("Image Optimizer")}
          subtitle={t("Analyze, optimize, compare and approve")}
          user={topBarUser}
        />
        <PermissionNotice section="Media" />
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3">
      <TopBar
        title={t("Image Optimizer")}
        subtitle={t("Analyze, optimize, compare and approve")}
        user={topBarUser}
        globalSearch
      />
      <OptimizerStudio />
    </div>
  );
}
