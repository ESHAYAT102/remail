import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Vercel packages the traced output itself; standalone is for the Docker image.
  output: process.env.VERCEL ? undefined : "standalone",
  cacheComponents: true,
  devIndicators: false,
  partialPrefetching: true,
  serverExternalPackages: ["pg"],
  async headers() {
    // Partially prerendered pages default to a storable Cache-Control, even
    // though the streamed part holds the mailbox. Browsers then restore an old
    // inbox from disk when a tab is reopened.
    const headers = [
      {
        key: "Cache-Control",
        value: "private, no-cache, no-store, max-age=0, must-revalidate",
      },
    ];
    return [
      { source: "/mail/:path*", headers },
      { source: "/api/mail/:path*", headers },
    ];
  },
};

export default nextConfig;
