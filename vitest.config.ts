import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Carrega .env sem sobrescrever variáveis já definidas (no CI vêm do ambiente/arquivo).
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    // Testes de integração compartilham o mesmo banco: um arquivo por vez.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      // Os testes só falam com o banco de testes: a app (config.ts) enxerga a URL _TESTE.
      DATABASE_URL_APP: process.env.DATABASE_URL_APP_TESTE ?? "",
    },
  },
});
