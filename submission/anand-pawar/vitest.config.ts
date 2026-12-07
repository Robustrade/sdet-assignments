import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    reporters: ["default", "allure-vitest/reporter"],
    setupFiles: ["./tests/setup.ts"]
  }
});
