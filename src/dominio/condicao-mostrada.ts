/** O que a página de confirmar mostrou: o valor (ou nenhum) e se é pago ao reservar. */
export interface CondicaoMostrada {
  readonly valorCentavos: number | null;
  readonly cobraAoReservar: boolean;
}

/**
 * O texto que o formulário leva de volta: `""` (nenhum valor), `"8000-local"` (mostrou o valor, paga
 * no local) ou `"8000-online"` (mostrou o valor, paga ao reservar). A transação compara com a
 * condição que o serviço tem agora; se for outra, a reserva não acontece.
 */
export function textoDaCondicao(c: CondicaoMostrada): string {
  if (c.valorCentavos === null) {
    return "";
  }
  return `${c.valorCentavos}-${c.cobraAoReservar ? "online" : "local"}`;
}

/**
 * O espelho, em função pura, do que a página de confirmar mostra: `servicosDoLink` (a lista, que
 * esconde o preço quando a empresa pede) e `servicosPagosDoLink` (o valor do serviço que cobra ao
 * reservar, mesmo com os preços escondidos). Se um dos dois mudar, este também muda.
 */
export function condicaoQueAPaginaMostra(s: {
  readonly precoCentavos: number;
  readonly tipoPreco: string;
  readonly cobrarOnline: boolean;
  readonly mostrarPrecos: boolean;
  readonly haPagamentoNoServidor: boolean;
}): CondicaoMostrada {
  if (s.cobrarOnline && s.haPagamentoNoServidor) {
    return { valorCentavos: s.precoCentavos, cobraAoReservar: true };
  }
  if (s.mostrarPrecos && s.tipoPreco === "fixo") {
    return { valorCentavos: s.precoCentavos, cobraAoReservar: false };
  }
  return { valorCentavos: null, cobraAoReservar: false };
}
