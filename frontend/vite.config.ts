import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// The app uses the off-chain library's source directly (same code the CLI and
// the devnet tests run), with one copy of Mesh and the contracts-library.
// Settings come from the root .env and ./.env (VITE_* keys only reach the app).
export default defineConfig({
  envDir: ".",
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
  build: { target: "es2022" },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
});
