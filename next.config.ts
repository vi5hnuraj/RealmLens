import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The trace pages read recorded runs from disk. Vercel bundles only the files
  // it can see, so name the trace folder for the routes that read it.
  outputFileTracingIncludes: {
    "/api/trace/**": ["./realmlens-traces/**"],
    "/api/trace-compare/**": ["./realmlens-traces/**"],
    "/api/analysis/**": ["./realmlens-traces/**"],
    "/trace/**": ["./realmlens-traces/**"],
    "/compare/**": ["./realmlens-traces/**"],
  },
};

export default nextConfig;
