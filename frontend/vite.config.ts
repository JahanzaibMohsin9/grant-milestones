import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// The app uses the off-chain library's source directly (same code the CLI and
// the devnet tests run), with one copy of Mesh and the contracts-library.
// Settings come from ./.env (VITE_* keys only reach the app). A hosted build on
// Vercel reads ./hosted instead, which holds no key: its /api/chain function
// adds the key on the server.
export default defineConfig({
  envDir: process.env.VERCEL ? "hosted" : ".",
  plugins: [react(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util"] })],
  resolve: {
    alias: {
      "grant-milestones-off-chain": fileURLToPath(
        new URL("../off-chain/src/index.ts", import.meta.url),
      ),
    },
    dedupe: ["@meshsdk/core", "@contracts-library/meshjs"],
  },
  server: { port: 5173, fs: { allow: [".."] } },
  build: {
    target: "es2022",
    // Keep CommonJS modules in Node's load order: @harmoniclabs/cbor (under
    // Mesh) has import cycles that break when Rollup hoists some of them.
    commonjsOptions: { strictRequires: true },
  },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
});
