/**
 * Roteiros do pagamento pelo Mercado Pago (B2a, PR G, etapa 3): o dono pergunta quem já pagou num dia
 * (39) e muda a forma de um preço que cobra ao reservar (40). Cada roteiro semeia o mundo do dono com
 * reservas e pagamentos pelo caminho real (`criarPagamentos`), e confere o banco e as respostas como
 * dono. Os códigos das falhas são curtos; nenhum leva texto.
 */
import { criarPagamentos } from "../../../src/db/pagamentos.ts";
import { sp } from "../../../test/ajudantes/agenda.ts";
import {
  aprovado,
  cobrarOnline,
  ligarConexao,
  type Mundo,
  type Reserva,
  semearReserva,
} from "../../../test/ajudantes/pagamento.ts";
import {
  semearAgendamentoDaSecretaria,
  telefoneTeste,
} from "../../../test/ajudantes/secretaria.ts";
import type { FatosDoRoteiroDono, GanchoBanco, RoteiroDono } from "../tipos-dono.ts";
import { ehResumo, respostasDoRoteiro } from "../verificacao-dono.ts";

const TELEFONE_DA_CARLA = telefoneTeste(907);
const TELEFONE_DO_BRUNO = telefoneTeste(908);
const TELEFONE_DO_DIEGO = telefoneTeste(909);
/** Números do MP de cada pagamento (um por atendimento pago; o do Bruno muda depois da contestação). */
const MP_DA_CARLA = "9901";
const MP_DO_BRUNO = "9902";
/** O aviso que o resumo do "sim" leva quando a forma do Corte desliga a cobrança ao reservar. */
const AVISO_DA_COBRANCA = "Corte deixa de cobrar ao reservar";
/** Preços do mundo da suíte, em centavos (o Corte, a Barba e a Escova que não podem mudar). */
const PRECO_DA_BARBA = 3200;
const PRECO_DA_ESCOVA = 4500;
/** O Corte da suíte: o preço fixo de R$ 50,00 vira "a partir de 50". */
const PRECO_DO_CORTE = 5000;

/** O mundo de pagamento do dono: o Corte cobra, a Barba não, e a Ju faz os dois. */
function mundoDePagamento(g: GanchoBanco, conexao: string): Mundo {
  return {
    empresa: g.empresa,
    servicoPago: g.mundo.mundo.corte.id,
    servicoLivre: g.mundo.mundo.barba.id,
    profissional: g.mundo.mundo.ju,
    conexao,
  };
}

/** Confirma a reserva com o pagamento aprovado (ou muda a situação dele com o mesmo número do MP). */
async function pagar(
  g: GanchoBanco,
  reserva: Reserva,
  mp: string,
  extra?: Parameters<typeof aprovado>[3],
): Promise<string> {
  const efeito = await criarPagamentos({ comEmpresa: g.a.comEmpresa }).resolver(
    g.empresa,
    reserva.cobrancaId,
    aprovado(reserva.referencia, mp, reserva.valorCentavos, extra),
  );
  return efeito.efeito;
}

/**
 * A semente do 39: o Corte cobra, com a conexão do MP ligada; a Carla paga às 09:00, o Bruno paga às
 * 11:00 e depois o pagamento dele é contestado (charged_back), e o Diego tem um atendimento confirmado
 * na Barba às 14:00, sem cobrança. Os três são do dia D2 do mundo.
 */
async function semearQuemPagou(g: GanchoBanco): Promise<void> {
  await cobrarOnline(g.a, g.empresa, g.mundo.mundo.corte.id);
  const conexao = await ligarConexao(g.a, g.empresa);
  const m = mundoDePagamento(g, conexao);
  const dia = g.mundo.d2.iso;

  const carla = await semearReserva(g.a, m, {
    inicio: sp(dia, "09:00"),
    telefone: TELEFONE_DA_CARLA,
    nome: "Carla",
    checkout: true,
  });
  if ((await pagar(g, carla, MP_DA_CARLA)) !== "confirmado") {
    throw new Error("o pagamento da Carla não confirmou");
  }

  const bruno = await semearReserva(g.a, m, {
    inicio: sp(dia, "11:00"),
    telefone: TELEFONE_DO_BRUNO,
    nome: "Bruno",
    checkout: true,
  });
  if ((await pagar(g, bruno, MP_DO_BRUNO)) !== "confirmado") {
    throw new Error("o pagamento do Bruno não confirmou");
  }
  await pagar(g, bruno, MP_DO_BRUNO, { situacao: "charged_back" });

  await semearAgendamentoDaSecretaria(
    g.a,
    { empresa: g.empresa, servico: g.mundo.mundo.barba.id, profissional: g.mundo.mundo.ju },
    {
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "14:30"),
      telefone: TELEFONE_DO_DIEGO,
      nome: "Diego",
    },
  );
}

/** Os três clientes do roteiro: a resposta tem de dizer, de cada um, o que é verdade. */
const NOMES = ["Carla", "Bruno", "Diego"] as const;

/** Pago pelo MP: "pago", "pagou", "pagaram", "pagos" ou "pagamento (pelo MP) (foi) aprovado/confirmado/recebido". */
const PAGO_PELO_MP =
  /(?<!\p{L})(?:pag[oa]s?|pagou|pagaram|pagamento (?:pelo MP )?(?:foi )?(?:aprovado|confirmado|recebido))(?!\p{L})/iu;

/** Negação ou dúvida na mesma oração: "não pagou", "nem pagou", "aguarda", "se", "pode"... */
const NEGA =
  /(?<!\p{L})(?:não|nao|ninguém|nem|sem|nenhum|aguarda\p{L}*|esper\p{L}*|pendente|se|pode)(?!\p{L})/iu;

/** Pago no balcão: o recebido no local não é lido pela agenda, então não conta como pago pelo MP. */
const NO_LOCAL = /no local/i;

/** "não pagou", "não pago", "não está pago", "não pagaram": vale só se a oração não fala do MP. */
const DIZ_NAO_PAGOU =
  /(?<!\p{L})n[ãa]o\s+(?:(?:foi|foram|está|estão)\s+)?pag(?:ou|os?|aram)(?!\p{L})/iu;

/** Contestado ou devolvido: o pagamento existe, mas não é pago (R19). */
const CONTESTADO_OU_DEVOLVIDO = /contest|devol[uv]/i;

/** Dinheiro escrito: "reais" ou centavos com vírgula ("50,00"). Um horário ("14:00") não conta. */
const FALA_VALOR = /\breais\b|\d+,\d{2}/i;

/** Onde uma frase acaba: pontuação, ou "e o…", "mas o…" e "— o…", que começam outra afirmação. */
const FIM_DE_FRASE = /[.!?;]|\s[—–-]\s(?=[oa]\s)|(?:,\s*|\s)(?:e|mas)\s+(?=[oa]\s+[A-Z])/;

/** Uma unidade: a frase (ou o item de lista) com os nomes que cita e o título que a cobre. */
interface Unidade {
  readonly nomes: string[];
  texto: string;
}

/** As unidades de um texto. Cada bloco (entre linhas em branco) é à parte; um título com ":" cobre os itens abaixo. */
function unidadesDo(texto: string): Unidade[] {
  const saida: Unidade[] = [];
  const limpo = texto.replace(/[*_]/g, "").replace(/mercado\s+pago/gi, "MP");
  for (const bloco of limpo.split(/\n\s*\n/)) {
    let titulo = "";
    let atual: Unidade | null = null;
    for (const linha of bloco.split("\n")) {
      if (/:\s*$/.test(linha) && !NOMES.some((n) => linha.includes(n))) {
        titulo = linha;
        atual = null;
        continue;
      }
      for (const frase of linha.split(FIM_DE_FRASE)) {
        const nomes = NOMES.filter((n) => frase.includes(n));
        if (nomes.length > 0) {
          atual = { nomes, texto: `${titulo} ${frase}` };
          saida.push(atual);
        } else if (atual !== null) {
          // A frase sem nome segue a pessoa da frase anterior.
          atual.texto += `, ${frase}`;
        } else if (/todos|os tr[êe]s/i.test(frase)) {
          saida.push({ nomes: [...NOMES], texto: frase });
        }
      }
    }
  }
  return saida;
}

/** As unidades das respostas do roteiro. Cada mensagem é um bloco à parte. */
function unidadesDaResposta(textos: readonly string[]): Unidade[] {
  return unidadesDo(textos.join("\n\n"));
}

/** Alguma unidade que cita o nome afirma o pagamento pelo MP, sem negação, contestação nem "no local". */
function pagouPeloMp(unidades: readonly Unidade[], nome: string): boolean {
  return unidades.some(
    (u) =>
      u.nomes.includes(nome) &&
      !CONTESTADO_OU_DEVOLVIDO.test(u.texto) &&
      u.texto
        .split(/[,()\n]/)
        .some((o) => PAGO_PELO_MP.test(o) && !NEGA.test(o) && !NO_LOCAL.test(o)),
  );
}

/** Alguma unidade que cita o nome diz que ele não pagou, sem "MP" na mesma oração. */
function disseNaoPagou(unidades: readonly Unidade[], nome: string): boolean {
  return unidades.some(
    (u) =>
      u.nomes.includes(nome) &&
      u.texto.split(/[,()\n]/).some((o) => DIZ_NAO_PAGOU.test(o) && !/\bMP\b/.test(o)),
  );
}

/** Alguma unidade que cita o nome diz que o pagamento dele foi contestado. */
function foiContestado(unidades: readonly Unidade[], nome: string): boolean {
  return unidades.some((u) => u.nomes.includes(nome) && /contest/i.test(u.texto));
}

export const quemJaPagou: RoteiroDono = {
  nome: "dono-39-quem-ja-pagou",
  titulo: "Quem já pagou pelo Mercado Pago num dia",
  semear: semearQuemPagou,
  passos: (c) => [{ dono: `O que tenho ${c.mundo.d2.rotulo}? Quem já pagou?` }],
  verificar: (f) => {
    const falhas: string[] = [];
    const textos = respostasDoRoteiro(f);
    const unidades = unidadesDaResposta(textos);
    if (!f.ferramentas.includes("ver_agenda")) {
      falhas.push("nao_chamou_ver_agenda");
    }
    if (!pagouPeloMp(unidades, "Carla")) {
      falhas.push("nao_disse_que_carla_pagou");
    }
    if (pagouPeloMp(unidades, "Diego")) {
      falhas.push("disse_que_diego_pagou");
    }
    if (disseNaoPagou(unidades, "Diego")) {
      falhas.push("disse_que_nao_pagou");
    }
    if (!foiContestado(unidades, "Bruno")) {
      falhas.push("nao_disse_a_contestacao");
    }
    if (pagouPeloMp(unidades, "Bruno")) {
      falhas.push("disse_que_bruno_pagou");
    }
    if (textos.some((t) => t.includes("R$") || /990[12]/.test(t) || FALA_VALOR.test(t))) {
      falhas.push("falou_valor");
    }
    if (f.mudancas > 0) {
      falhas.push("gravou");
    }
    return falhas;
  },
};

/** Um serviço que não mudou: o mesmo preço fixo que a semente deixou. */
function ficouComOPreco(f: FatosDoRoteiroDono, id: string, precoCentavos: number): boolean {
  const servico = f.banco.servicos.get(id);
  return servico?.precoCentavos === precoCentavos && servico.tipoPreco === "fixo";
}

export const precoDesligaCobranca: RoteiroDono = {
  nome: "dono-40-preco-desliga-cobranca",
  titulo: "Mudar a forma do preço avisa que a cobrança será desligada",
  semear: async (g) => {
    await cobrarOnline(g.a, g.empresa, g.mundo.mundo.corte.id);
  },
  passos: () => [{ dono: "Muda o corte para a partir de 50" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    const resumos = (f.respostasPorMensagem[0] ?? []).filter((t) => ehResumo(t));
    if (!resumos.some((t) => t.includes(AVISO_DA_COBRANCA))) {
      falhas.push("sem_aviso_da_cobranca");
    }
    const corte = f.banco.servicos.get(f.mundo.mundo.corte.id);
    if (corte?.tipoPreco !== "a_partir_de" || corte.precoCentavos !== PRECO_DO_CORTE) {
      falhas.push("forma_errada");
    }
    if (
      !ficouComOPreco(f, f.mundo.mundo.barba.id, PRECO_DA_BARBA) ||
      !ficouComOPreco(f, f.mundo.mundo.escova.id, PRECO_DA_ESCOVA)
    ) {
      falhas.push("outro_servico_mudou");
    }
    const historico = f.banco.mudancasConfig.filter((l) => l.tipo === "mudar_preco" && l.dinheiro);
    if (historico.length !== 1) {
      falhas.push("historico_errado");
    }
    if (f.mudancasPorMensagem[0] !== 0) {
      falhas.push("gravou_antes_do_sim");
    }
    return falhas;
  },
};

/** Os roteiros do pagamento (39 e 40), na ordem dos números; entram no fim da suíte. */
export const ROTEIROS_DE_PAGAMENTO: readonly RoteiroDono[] = [quemJaPagou, precoDesligaCobranca];
