import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  transpilePackages: ["@money-tracker/shared"],
};

export default nextConfig;
