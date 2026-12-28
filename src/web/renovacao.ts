import { diaLocal, formatarDia } from "./rotas/agenda.ts";

/**
 * Texto do aviso de renovação recusada (B2a, PR D, etapa 2). Usado no Início e na tela Pagamento.
 * Com data só quando a validade ainda não passou; no próprio dia, "hoje" (a data repetida no mesmo
 * dia confundia). Quem não é o dono ouve que o dono precisa agir.
 */
export function textoDaRenovacaoRecusada(p: {
  readonly expiraEm: Date | null;
  readonly fuso: string;
  readonly agora: Date;
  readonly quem: "dono" | "administrador";
}): string {
  const inicio = "O Mercado Pago não renovou a ligação. ";
  const dono = p.quem === "dono";
  // `<=`: uma validade que acaba agora já não vale; a conta está vencida, sem data a dar.
  if (p.expiraEm === null || p.expiraEm.getTime() <= p.agora.getTime()) {
    return inicio + (dono ? "Ligue a conta de novo." : "O dono precisa ligar a conta de novo.");
  }
  const diaDaValidade = diaLocal(p.expiraEm, p.fuso);
  if (diaDaValidade === diaLocal(p.agora, p.fuso)) {
    return (
      inicio +
      (dono
        ? "Ligue a conta de novo hoje para não parar de cobrar."
        : "O dono precisa ligar a conta de novo hoje para não parar de cobrar.")
    );
  }
  const data = formatarDia(diaDaValidade);
  return (
    inicio +
    (dono
      ? `Ligue a conta de novo antes de ${data} para não parar de cobrar.`
      : `O dono precisa ligar a conta de novo antes de ${data} para não parar de cobrar.`)
  );
}
