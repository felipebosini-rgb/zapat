import type { ConfigPainel } from "../config.ts";
import { EnviadorConsole } from "./console.ts";
import type { EnviadorEmail } from "./enviador.ts";
import { EnviadorFalso } from "./falso.ts";
import { EnviadorSmtp } from "./smtp.ts";

export type { EnviadorEmail, MensagemEmail } from "./enviador.ts";
export { EnviadorFalso } from "./falso.ts";
export { modeloConvite, modeloMudancaDeDinheiro, modeloRedefinicao } from "./modelos.ts";

/** Escolhe o enviador conforme MODO_EMAIL. */
export function criarEnviador(config: ConfigPainel): EnviadorEmail {
  switch (config.modoEmail) {
    case "falso":
      return new EnviadorFalso();
    case "console":
      return new EnviadorConsole();
    case "smtp":
      if (!config.smtpUrl) {
        throw new Error("SMTP_URL ausente");
      }
      return new EnviadorSmtp(config.smtpUrl, config.emailRemetente);
  }
}
