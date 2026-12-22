import type { NextConfig } from "next";

const config: NextConfig = {
  distDir: process.env.KEEP_NEXT_DIST_DIR ?? ".next",
  devIndicators: false,
  // For the /api and /auth requests that src/proxy.ts forwards.
  experimental: { proxyTimeout: 100000 },
  output: "standalone",
  poweredByHeader: false,
  // The former expired-sign-in address offers Keep's sign-in page (REV-73).
  async redirects() {
    return [
      { source: "/sign-in-expired", destination: "/sign-in", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
    ];
  },
};
export default config;
