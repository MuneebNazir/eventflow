import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Component tests (Vitest + React Testing Library + jsdom), set up as in the
// Next.js 16 guide (node_modules/next/dist/docs/app/guides/testing/vitest.md),
// except that the "@/" alias comes from Vite's own tsconfig paths support:
// Vite 8 asks to drop the vite-tsconfig-paths plugin the guide installs.
export default defineConfig({
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./vitest.setup.ts"],
  },
});
