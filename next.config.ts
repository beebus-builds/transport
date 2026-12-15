import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@neondatabase/serverless", "pg"],
  poweredByHeader: false,
  reactStrictMode: true,
  // Pin the tracing root: a stray lockfile in the parent folder otherwise makes
  // Next infer a workspace root above this project.
  outputFileTracingRoot: process.cwd(),
};

export default nextConfig;
