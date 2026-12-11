import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Tree-shake the big icon/chart libraries per import instead
    // of bundling them whole into every admin page.
    optimizePackageImports: ["lucide-react", "recharts"],
  },
  // Baseline security headers on every response (Phase C, PC5-03):
  // the backend sends its own strong set, but the admin (like the
  // storefront) shipped HSTS only. No CSP — the panel loads
  // Cloudinary media and chart assets; a CSP is a separate,
  // carefully-tested change.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "X-DNS-Prefetch-Control", value: "on" },
        ],
      },
    ];
  },
};

export default nextConfig;
