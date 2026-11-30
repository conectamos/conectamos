import type { Metadata, Viewport } from "next";
import { CRM_INTERNAL_MOBILE_PATH } from "@/lib/crm-internal-links";

export const metadata: Metadata = {
  title: "Mensajes internos | CONECTAMOS",
  description: "Mensajes privados con tu equipo de CONECTAMOS.",
  manifest: `${CRM_INTERNAL_MOBILE_PATH}/app.webmanifest`,
  appleWebApp: { capable: true, title: "CONECTAMOS Chat", statusBarStyle: "default" },
  icons: { apple: [{ url: `${CRM_INTERNAL_MOBILE_PATH}/app-192.png`, sizes: "192x192", type: "image/png" }] },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#ffffff",
};

export default function MobileChatLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
