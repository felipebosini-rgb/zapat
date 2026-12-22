import type { Transporter } from "nodemailer";
import { createTransport } from "nodemailer";
import type { EnviadorEmail, MensagemEmail } from "./enviador.ts";

/**
 * Prazos do transporte (D35). `connectionTimeout` e `greetingTimeout` agem antes de a mensagem sair:
 * desistir ali é seguro, não gera cópia. `socketTimeout` (90 s, acima dos 60 s do prazo do aviso) corre
 * também depois da entrega, à espera do "aceito" do servidor: desistir ali conta falha e a tentativa
 * seguinte manda outra cópia. Por isso ele só fecha conexão morta. O limite que fica: servidor que
 * confirma depois de 60 s ainda pode gerar cópia (D24). Valem também para os e-mails de senha.
 */
export const PRAZOS_SMTP = {
  connectionTimeout: 20_000,
  greetingTimeout: 15_000,
  socketTimeout: 90_000,
} as const;

/**
 * Transporte do nodemailer com a URL (com senha, que nunca vai para log) e os prazos acima. Criar não
 * abre conexão: a conexão só existe no primeiro envio.
 */
export function criarTransporteSmtp(smtpUrl: string): Transporter {
  return createTransport({ url: smtpUrl, ...PRAZOS_SMTP });
}

/** Enviador SMTP via nodemailer. A URL (com senha) vem de SMTP_URL e nunca é registrada. */
export class EnviadorSmtp implements EnviadorEmail {
  readonly #transporte: Transporter;
  readonly #remetente: string;

  constructor(smtpUrl: string, remetente: string, transporte?: Transporter) {
    this.#transporte = transporte ?? criarTransporteSmtp(smtpUrl);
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
