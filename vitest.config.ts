import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Carrega .env sem sobrescrever variáveis já definidas (no CI vêm do ambiente/arquivo).
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

// Chave mestra dos testes (criptografia por campo): se o ambiente não trouxe uma, nasce uma
// aleatória por execução (nunca fica no repositório). Os testes que precisam de outras chaves
// (rotação, chave ausente) montam o próprio ambiente.
process.env.CHAVE_MESTRA ||= randomBytes(32).toString("base64");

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
      CHAVE_MESTRA: process.env.CHAVE_MESTRA,
      // Rotação só nos testes que a exercitam; um valor do ambiente do desenvolvedor não vale.
      CHAVE_MESTRA_ANTERIOR: "",
      // O CI nunca chama a API da Anthropic: sem chave, a secretária real não é montada.
      ANTHROPIC_API_KEY: "",
    },
  },
});
