/** Mensagem de e-mail pronta para enviar. `texto` é obrigatório; `html` é opcional. */
export interface MensagemEmail {
  readonly para: string;
  readonly assunto: string;
  readonly texto: string;
  readonly html?: string;
}

/**
 * Como o sistema envia e-mail. Três implementações: `falso` (testes, guarda em memória), `console`
 * (desenvolvimento, imprime no terminal; recusado em produção) e `smtp` (nodemailer).
 * `enviar` rejeita se o envio falhar; quem chama decide o que fazer (o envio de redefinição acontece
 * depois da resposta HTTP e só registra o erro, sem dizer ao usuário se o e-mail existe).
 */
export interface EnviadorEmail {
  enviar(mensagem: MensagemEmail): Promise<void>;
}
