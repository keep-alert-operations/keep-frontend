import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "local-identity.spec.ts",
  workers: 1,
  timeout: 120000,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    channel: "chrome",
    baseURL: "https://localhost:3443",
    // This test trusts only its generated development certificate in the browser.
    // The Product API's LDAP and ADAPI connections don't use this setting.
    ignoreHTTPSErrors: true,
    trace: "off",
    // Only on the throwaway smoke runner (keep-delivery .github/workflows/smoke.yml).
    screenshot:
      process.env.KEEP_SMOKE_SCREENSHOTS === "1" ? "only-on-failure" : "off",
    video: "off",
  },
});
