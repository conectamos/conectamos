import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  async headers() {
    return [{
      source: "/mensajes-internos/push-sw.js",
      headers: [
        { key: "Service-Worker-Allowed", value: "/mensajes-internos" },
        { key: "Cache-Control", value: "no-cache" },
      ],
    }];
  },
  outputFileTracingIncludes: {
    "/api/proveedores/*/abonos/*/recibo": [
      "./public/pdf-fonts/LiberationSans-Regular.ttf",
      "./public/pdf-fonts/LiberationSans-Bold.ttf",
      "./public/branding/conectamos-logo.png",
    ],
    "/api/caja/cierre-dia": [
      "./public/pdf-fonts/Geist-Regular.ttf",
      "./node_modules/pdfkit/js/data/**/*",
    ],
  },
};

export default nextConfig;
