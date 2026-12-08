import type { NextConfig } from "next";

// Static export → deployable to Cloudflare Pages (`wrangler pages deploy out`)
const nextConfig: NextConfig = {
  output: "export",
};

export default nextConfig;
