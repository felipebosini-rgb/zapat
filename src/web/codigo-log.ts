/**
 * O código de um erro para o log das rotas de pagamento: `erro.codigo` (de ErroPagamentos e de
 * ErroMercadoPago), ou, na falta, o SQLSTATE em `erro.code`; senão `erro_interno`. Só sai texto no
 * formato de código (letras, números e sublinhado, até 40). A mensagem do erro nunca é lida: ela
 * pode trazer dado do cliente, do MP ou do banco.
 */

const CODIGO_LOGAVEL = /^[A-Za-z0-9_]{1,40}$/;

export function codigoParaLog(erro: unknown): string {
  if (typeof erro !== "object" || erro === null) {
    return "erro_interno";
  }
  const { codigo, code } = erro as { codigo?: unknown; code?: unknown };
  if (typeof codigo === "string" && CODIGO_LOGAVEL.test(codigo)) {
    return codigo;
  }
  if (typeof code === "string" && CODIGO_LOGAVEL.test(code)) {
    return code;
  }
  return "erro_interno";
}
