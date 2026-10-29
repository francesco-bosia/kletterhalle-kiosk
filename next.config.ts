import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  // Phone/late validation over Tailscale (http://100.84.5.110:3000) is a
  // normal part of the release cycle — without this, Next 16 dev blocks the
  // HMR websocket and dev assets for that origin.
  allowedDevOrigins: ["100.84.5.110"],
};

export default nextConfig;
