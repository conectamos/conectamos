"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { CRM_INTERNAL_MOBILE_PATH, CRM_INTERNAL_MOBILE_LOGIN } from "@/lib/crm-internal-links";

export default function FinancialAccessReset() {
  const pathname = usePathname();

  useEffect(() => {
    if (["/empresa", "/privacidad", "/eliminacion-de-datos", "/crm-captura", CRM_INTERNAL_MOBILE_PATH, CRM_INTERNAL_MOBILE_LOGIN]
      .includes(pathname.replace(/\/+$/, ""))) return;
    if (
      pathname.startsWith("/dashboard/financiero") ||
      pathname.startsWith("/dashboard/analitico")
    ) {
      return;
    }

    void fetch("/api/financiero/acceso", {
      method: "DELETE",
      credentials: "include",
    });
  }, [pathname]);

  return null;
}
