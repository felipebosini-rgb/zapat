/**
 * A seção "Devoluções" da tela Pagamento (B2a, PR F, etapa A2): o que ainda não voltou para o cliente,
 * com "Tentar de novo" só onde a devolução falhou. Só o dono chega aqui (a rota garante). O texto de
 * cada situação e a regra do botão vêm de `dominio/devolucao-aberta.ts` e de `textos-devolucao.ts`.
 */
import type { DevolucaoAberta } from "../db/devolucoes-abertas.ts";
import { podeTentarDeNovo, type SituacaoDaDevolucaoAberta } from "../dominio/devolucao-aberta.ts";
import { formatarReais } from "../dominio/dinheiro.ts";
import { formulario } from "./formularios.ts";
import { type HtmlSeguro, html } from "./html.ts";
import { formatarDiaHora } from "./rotas/agenda.ts";
import { MOTIVOS_DEVOLUCAO } from "./textos-devolucao.ts";

export interface ListaDeDevolucoes {
  readonly itens: readonly DevolucaoAberta[];
  readonly haMais: boolean;
}

/**
 * O fim da frase "Não foi possível devolver", pelo código que o laço gravou. `contestado` fica com a
 * frase geral: a contestação já acabou (o pagamento voltou a `approved`), e a devolução tem botão.
 */
const SUFIXO_DA_FALHA: Readonly<Record<string, string>> = {
  contestado: ".",
  recusado: ": o Mercado Pago recusou o pedido. Confira se há saldo na conta.",
  sem_rede: ": o Mercado Pago não respondeu.",
  prazo: ": o Mercado Pago não respondeu.",
  limite: ": o Mercado Pago pediu para esperar.",
  sem_acesso: ": a conta estava sem acesso ao Mercado Pago.",
  resposta_invalida: ": o Mercado Pago respondeu algo inesperado.",
  pagamento_nao_encontrado: ": o Mercado Pago não encontrou este pagamento.",
  em_andamento: ": o Mercado Pago ainda está processando a devolução.",
};

/** `Object.hasOwn`: um código como `constructor` não pode pegar a propriedade herdada do objeto. */
function sufixoDaFalha(codigo: string | null): string {
  if (codigo === null || !Object.hasOwn(SUFIXO_DA_FALHA, codigo)) {
    return ".";
  }
  return SUFIXO_DA_FALHA[codigo] ?? ".";
}

/**
 * Depois da frase da conta que não devolve: quem já devolveu pelo Mercado Pago não precisa fazer mais
 * nada (o sistema não sabe que o dinheiro voltou, e a lista continuaria mostrando a devolução).
 */
const FIM_DA_CONTA = " Se você já devolveu por lá, não precisa fazer mais nada.";

/** A frase da situação, como a pessoa a lê na linha da devolução. */
function textoDaSituacao(s: SituacaoDaDevolucaoAberta, fuso: string): HtmlSeguro {
  switch (s.tipo) {
    case "contestada":
      return html`O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora. Tentar de novo não resolve.`;
    case "conta_parada":
      return html`Parada: a conta de número ${s.mpUsuario} perdeu o acesso ao Mercado Pago. Ligue essa conta de novo ou devolva direto no Mercado Pago.${FIM_DA_CONTA}`;
    case "conta_desligada":
      return s.mpUsuario === null
        ? html`Esta devolução é de uma conta que está desligada. Devolva direto no Mercado Pago.${FIM_DA_CONTA}`
        : html`Esta devolução é da conta de número ${s.mpUsuario}, que está desligada. Ligue essa conta de novo ou devolva direto no Mercado Pago.${FIM_DA_CONTA}`;
    case "falhou":
      return html`Não foi possível devolver${sufixoDaFalha(s.codigo)}`;
    case "em_andamento":
      return s.proximaEm === null
        ? html`Em andamento. A próxima tentativa sai em instantes.`
        : html`Em andamento. Próxima tentativa em ${formatarDiaHora(s.proximaEm, fuso)}.`;
    default: {
      const _exaustivo: never = s;
      return _exaustivo;
    }
  }
}

function itemDaDevolucao(d: DevolucaoAberta, csrf: string, fuso: string): HtmlSeguro {
  const valor = formatarReais(d.valorCentavos);
  // Parcial: o que falta é o que o botão pede de novo (sem parcial, falta o valor todo).
  const falta = formatarReais(d.valorCentavos - d.devolvidoCentavos);
  const tentar = podeTentarDeNovo(d.situacao)
    ? formulario({
        acao: `/painel/pagamento/devolucoes/${d.id}/tentar`,
        csrf,
        filhos: html`<button type="submit" class="ax-botao linha" aria-label="Tentar de novo a devolução de ${falta} para ${d.clienteNome}">Tentar de novo</button>`,
      })
    : "";
  // Parcial: quanto já voltou e quanto falta. Com 0, a linha não sai.
  const jaDevolvido =
    d.devolvidoCentavos > 0
      ? html`<p class="ax-nota">${formatarReais(d.devolvidoCentavos)} já foram devolvidos. Faltam ${falta}.</p>`
      : "";
  return html`<li>
<p class="pn-devolucao-valor"><strong>${valor}</strong> para ${d.clienteNome}</p>
<p class="ax-nota">${d.servicoNome}, ${formatarDiaHora(d.inicio, fuso)}. Motivo: ${MOTIVOS_DEVOLUCAO[d.motivo]}.</p>
${jaDevolvido}
<p>${textoDaSituacao(d.situacao, fuso)}</p>
<div class="pn-acoes">${tentar}<a href="/painel/agenda/${d.agendamentoId}" aria-label="Ver o atendimento de ${d.clienteNome}, ${formatarDiaHora(d.inicio, fuso)}">Ver o atendimento</a></div>
</li>`;
}

/** A seção da tela. Sem devolução aberta, não sai nada: a tela fica igual à de antes. */
export function secaoDeDevolucoes(
  lista: ListaDeDevolucoes,
  fuso: string,
  csrf: string,
): HtmlSeguro | "" {
  if (lista.itens.length === 0) {
    return "";
  }
  return html`<div class="ax-cartao pn-cartao-devolucoes" id="devolucoes">
<h2 class="ax-titulo-secao">Devoluções</h2>
<p class="ax-intro">Devoluções que o sistema ainda não concluiu.</p>
<ul class="pn-devolucoes">
${lista.itens.map((d) => itemDaDevolucao(d, csrf, fuso))}
</ul>
${lista.haMais ? html`<p class="ax-nota">Mostrando as 100 mais antigas.</p>` : ""}
</div>`;
}
