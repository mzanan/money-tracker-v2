import type { NextConfig } from "next";

import { securityHeaders } from "./src/lib/securityHeaders";

const nextConfig: NextConfig = {
  devIndicators: false,
  transpilePackages: ["@money-tracker/shared", "@money-tracker/backend"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
