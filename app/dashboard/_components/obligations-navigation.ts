import type { NavigationItem } from "./operations-dashboard";

export const obligationsNavigation: NavigationItem = {
  href: "/dashboard/obligaciones",
  icon: "document",
  label: "Obligaciones",
  subItems: [
    { href: "/pago-facturas", icon: "cash", label: "Pago de proveedores" },
    { href: "/dashboard/obligaciones", icon: "calendar", label: "Obligaciones del mes" },
    { href: "/dashboard/obligaciones?vista=soportes", icon: "document", label: "Soporte de pagos" },
  ],
};
