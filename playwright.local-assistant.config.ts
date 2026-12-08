import { defineConfig } from "@playwright/test";
import identity from "./playwright.local-identity.config";

export default defineConfig({
  ...identity,
  testMatch: "local-assistant.spec.ts",
  timeout: 180000,
  expect: { timeout: 15000 },
  use: {
    ...identity.use,
    baseURL:
      process.env.KEEP_LOCAL_ASSISTANT_ORIGIN ?? "https://localhost:3443",
  },
});
