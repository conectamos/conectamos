"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

export default function FinancialAccessReset() {
  const pathname = usePathname();

  useEffect(() => {
    // Reading a public CRM notice does not change financial session cookies.
    if (["/privacidad", "/eliminacion-de-datos", "/crm-captura"].includes(pathname.replace(/\/+$/, ""))) return;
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
