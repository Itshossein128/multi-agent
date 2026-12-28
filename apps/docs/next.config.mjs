import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  async redirects() {
    return [
      { source: "/en", destination: "/", permanent: false },
      { source: "/en/:path+", destination: "/:path+", permanent: false },
      { source: "/docs", destination: "/docs/getting-started", permanent: false },
      { source: "/fa/docs", destination: "/fa/docs/getting-started", permanent: false },
    ];
  },
  async rewrites() {
    // Keep default-language routing internal even when Next binds to a loopback IP.
    return [
      { source: "/", destination: "/en" },
      { source: "/docs/:slug*", destination: "/en/docs/:slug*" },
    ];
  },
  experimental: {
    useTypeScriptCli: false,
  },
};

export default withMDX(nextConfig);
