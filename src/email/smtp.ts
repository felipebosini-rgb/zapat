import type { Transporter } from "nodemailer";
import { createTransport } from "nodemailer";
import type { EnviadorEmail, MensagemEmail } from "./enviador.ts";

/** Enviador SMTP via nodemailer. A URL (com senha) vem de SMTP_URL e nunca é registrada. */
export class EnviadorSmtp implements EnviadorEmail {
  readonly #transporte: Transporter;
  readonly #remetente: string;

  constructor(smtpUrl: string, remetente: string, transporte?: Transporter) {
    this.#transporte = transporte ?? createTransport(smtpUrl);
    this.#remetente = remetente;
  }

  async enviar(mensagem: MensagemEmail): Promise<void> {
    await this.#transporte.sendMail({
      from: this.#remetente,
      to: mensagem.para,
      subject: mensagem.assunto,
      text: mensagem.texto,
      ...(mensagem.html === undefined ? {} : { html: mensagem.html }),
    });
  }
}
