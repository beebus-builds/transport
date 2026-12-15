import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@neondatabase/serverless", "pg"],
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
