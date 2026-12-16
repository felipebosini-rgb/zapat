import type { EnviadorEmail, MensagemEmail } from "./enviador.ts";

/** Enviador dos testes: não envia nada, só guarda as mensagens em memória. */
export class EnviadorFalso implements EnviadorEmail {
  readonly enviados: MensagemEmail[] = [];

  async enviar(mensagem: MensagemEmail): Promise<void> {
    this.enviados.push(mensagem);
  }

  /** Última mensagem enviada, ou undefined. */
  ultimo(): MensagemEmail | undefined {
    return this.enviados.at(-1);
  }

  /** Mensagens enviadas para um endereço (comparação sem diferenciar maiúsculas). */
  para(endereco: string): MensagemEmail[] {
    const alvo = endereco.toLowerCase();
    return this.enviados.filter((m) => m.para.toLowerCase() === alvo);
  }

  limpar(): void {
    this.enviados.length = 0;
  }
}
