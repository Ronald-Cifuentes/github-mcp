import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["libsodium-wrappers", "libsodium"],
  poweredByHeader: false,
};

export default nextConfig;
