import type { FastifyReply, FastifyRequest } from "fastify";
import type { MotivoDono, Tom } from "../dominio/secretaria.ts";
import { MENSAGEM_FIXA } from "../secretaria/prompt.ts";
import { negocioDaRequisicao, sessaoDaRequisicao, temaDaRequisicao } from "./guardas.ts";
import type { HtmlSeguro } from "./html.ts";
import { paginaErro, renderizarPagina } from "./layout.ts";
import { navegacaoDoPainel } from "./navegacao.ts";
import { csrfParaFormulario } from "./protecao.ts";
import { empresaEfetiva, type SessaoAtual } from "./sessao.ts";

/**
 * Peças comuns das telas da secretária (fatia 1.5a, PR C): papéis, textos fixos, formatação e a
 * moldura das páginas. Nada aqui lê banco nem fala com o modelo.
 */

// ---------------------------------------------------------------------------------------------
// Papéis
// ---------------------------------------------------------------------------------------------

/**
 * Quem vê o custo: só o administrador Axiordos atuando numa empresa. O dono NÃO vê (o custo é da
 * Axiordos, não do plano da empresa). Confira SEMPRE antes de ler `custoDaConversa` e `usoDoMes`.
 */
export function ehAdministradorAtuando(sessao: SessaoAtual): boolean {
  return sessao.papel === "admin_axiordos" && sessao.empresaAtuacaoId !== null;
}

/**
 * Quem configura, testa e libera a secretária: o dono da empresa, ou o administrador atuando.
 * Funcionário nunca. Confira antes de chamar `liberarConversa`.
 */
export function podeConfigurarSecretaria(sessao: SessaoAtual): boolean {
  if (sessao.papel === "funcionario") {
    return false;
  }
  return empresaEfetiva(sessao) !== null;
}

// ---------------------------------------------------------------------------------------------
// Textos fixos
// ---------------------------------------------------------------------------------------------

/** R7: aparece na configuração e não tem como desligar. */
export const TEXTO_R7 =
  "A regra de nunca negar que é uma assistente virtual quando perguntada a sério é fixa e não pode ser desligada.";

export const TEXTO_VALE_PARA_PROXIMAS = "Mudanças valem para as próximas conversas.";

/** Decisão 8 do Felipe (LGPD): o simulador envia o texto ao Claude, nos Estados Unidos. */
export const TEXTO_LGPD =
  "As mensagens deste teste são enviadas ao Claude, da Anthropic, nos Estados Unidos, para gerar as respostas. Não escreva dados reais de clientes.";

export const TEXTO_DESLIGADA = "A secretária está desligada neste ambiente.";

/** A mensagem que o cliente recebe quando a secretária chama o dono (a mesma do laço). */
export const MENSAGEM_CHAMAR_DONO: Readonly<Record<Tom, string>> = MENSAGEM_FIXA;

export const EXEMPLO_DE_TOM: Readonly<Record<Tom, string>> = {
  informal: "Oi! Tudo bem? Posso te ajudar a marcar um horário?",
  formal: "Olá. Como posso ajudar com o seu agendamento?",
};

const ROTULO_MOTIVO: Readonly<Record<MotivoDono, string>> = {
  desconto: "O cliente pediu desconto",
  orcamento: "O cliente pediu um orçamento",
  pedido_do_cliente: "O cliente pediu para falar com o responsável",
  nao_sei_responder: "A secretária não soube responder",
  reclamacao: "O cliente fez uma reclamação",
  limite_agendamentos: "O telefone chegou ao limite de agendamentos pela secretária",
  teto_custo: "A conversa chegou ao teto de custo",
  erro_modelo: "A secretária teve um problema técnico",
  laco: "A secretária passou do limite de passos do atendimento",
  conversa_longa: "A conversa ficou longa demais",
  outro: "Outro assunto",
};

export function rotuloDoMotivo(motivo: MotivoDono | null): string {
  return motivo === null ? "A secretária chamou você" : ROTULO_MOTIVO[motivo];
}

// ---------------------------------------------------------------------------------------------
// Textos de contagem
// ---------------------------------------------------------------------------------------------

/** "1 conversa precisa de você" / "3 conversas precisam de você". */
export function textoDeConversasQuePrecisam(n: number): string {
  return n === 1 ? "1 conversa precisa de você" : `${n} conversas precisam de você`;
}

/** "1 pergunta de cliente esperando a sua resposta" / "3 perguntas de clientes esperando a sua resposta". */
export function textoDePerguntas(n: number): string {
  return n === 1
    ? "1 pergunta de cliente esperando a sua resposta"
    : `${n} perguntas de clientes esperando a sua resposta`;
}

export function textoDaCota(cota: "cota_80" | "cota_100"): string {
  return cota === "cota_100"
    ? "Você usou todas as conversas do seu plano neste mês. A secretária continua atendendo, e as conversas a mais ficam registradas para a fatura seguinte."
    : "Você já usou 80% das conversas do seu plano neste mês.";
}

// ---------------------------------------------------------------------------------------------
// Dinheiro (R13: tudo inteiro)
// ---------------------------------------------------------------------------------------------

/**
 * Microcentavo (milionésimo de centavo) em reais, com 4 casas: "R$ 0,0123". Só inteiros: 1 real
 * são 100.000.000 microcentavos, então 1 casa decimal de 4 vale 10.000. Arredonda para o mais
 * próximo (meio para cima).
 */
export function formatarMicrocentavosEmReais(micro: bigint): string {
  const negativo = micro < 0n;
  const abs = negativo ? -micro : micro;
  const decimilesimos = (abs + 5000n) / 10_000n;
  const reais = decimilesimos / 10_000n;
  const frac = String(decimilesimos % 10_000n).padStart(4, "0");
  const inteiro = String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negativo ? "-" : ""}R$ ${inteiro},${frac}`;
}

const MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

/** "2026-12-01" vira "dezembro de 2026". Outro formato volta como está. */
export function mesPorExtenso(primeiroDia: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(primeiroDia);
  const nome = m ? MESES[Number(m[2]) - 1] : undefined;
  return m && nome ? `${nome} de ${m[1]}` : primeiroDia;
}

// ---------------------------------------------------------------------------------------------
// Moldura das páginas
// ---------------------------------------------------------------------------------------------

export interface PaginaSecretaria {
  readonly status?: number;
  readonly titulo: string;
  readonly sobretitulo?: string;
  readonly largura?: "estreita" | "larga";
  readonly conteudo: (csrf: string) => HtmlSeguro;
}

/** Entrega uma página do painel da secretária (moldura do painel, com o CSRF da sessão). */
export function entregarPagina(
  req: FastifyRequest,
  reply: FastifyReply,
  p: PaginaSecretaria,
): FastifyReply {
  const sessao = sessaoDaRequisicao(req);
  const csrf = csrfParaFormulario(req, reply, req.server.painel.config);
  return reply
    .code(p.status ?? 200)
    .type("text/html; charset=utf-8")
    .send(
      renderizarPagina({
        tema: temaDaRequisicao(req),
        negocio: negocioDaRequisicao(req),
        titulo: p.titulo,
        sobretitulo: p.sobretitulo ?? "Secretária",
        area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
        nav: navegacaoDoPainel(sessao, req.server.painel.pagamento !== null),
        sair: { csrf },
        conteudo: p.conteudo(csrf),
        ...(p.largura ? { largura: p.largura } : {}),
      }),
    );
}

export function naoEncontrada(reply: FastifyReply, titulo: string, mensagem: string): FastifyReply {
  return reply
    .code(404)
    .type("text/html; charset=utf-8")
    .send(paginaErro(404, titulo, mensagem));
}
