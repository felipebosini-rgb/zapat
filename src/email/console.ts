import type { EnviadorEmail, MensagemEmail } from "./enviador.ts";

/**
 * Enviador de desenvolvimento: imprime a mensagem (com o link) no terminal. Contém o link de
 * redefinição em texto claro, por isso lerConfigPainel o recusa em produção.
 */
export class EnviadorConsole implements EnviadorEmail {
  readonly #escrever: (linha: string) => void;

  constructor(escrever: (linha: string) => void = (l) => console.log(l)) {
    this.#escrever = escrever;
  }

  async enviar(mensagem: MensagemEmail): Promise<void> {
    this.#escrever(
      [
        "---- e-mail (modo console, nada foi enviado) ----",
        `Para: ${mensagem.para}`,
        `Assunto: ${mensagem.assunto}`,
        "",
        mensagem.texto,
        "-------------------------------------------------",
      ].join("\n"),
    );
  }
}
