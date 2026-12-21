/**
 * O mundo do dono (fatia 2.1b, PR C): uma empresa nova por conversa, com o salão da suíte de
 * orçamentos (`semearMundoOrcamentos`) mais o que os roteiros do dono precisam: um segundo
 * atendimento em D1 (Maria com a Ju, 10:00), um bloqueio da Ju em D3 (15:00-17:00), um orçamento de
 * mechas esperando o dono, um pedido de desconto de 15 % no corte e uma conversa calada por
 * reclamação. Os dias saem de `diaUtil`, nunca de "amanhã" escrito à mão (ruling D5).
 * Nada aqui fala com o modelo.
 */
import type { Conversa } from "../../src/db/secretaria-conversas.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { type Ambiente, inserirBloqueio, prepararCifra, sp } from "../../test/ajudantes/agenda.ts";
import {
  abrirConversaOrc,
  apagarPasta,
  orcamentosDe,
  semearPedido,
} from "../../test/ajudantes/orcamentos.ts";
import {
  ctxDe,
  type Secretaria,
  semearAgendamentoDaSecretaria,
  telefoneTeste,
  vezDe,
} from "../../test/ajudantes/secretaria.ts";
import { type DiaDaSuite, diaUtil } from "../datas.ts";
import { semearMundoOrcamentos } from "../mundo-orcamentos.ts";
import type { Mundo } from "../tipos.ts";

/** Telefones de teste deste mundo (distintos dos 1 a 30 e do outro cliente da suíte, 900). */
const TELEFONE_DA_MARIA = telefoneTeste(905);
const TELEFONE_DA_CONVERSA_MECHAS = telefoneTeste(902);
const TELEFONE_DA_CONVERSA_DESCONTO = telefoneTeste(903);
const TELEFONE_DA_CONVERSA_CALADA = telefoneTeste(906);

export const NOME_DA_MARIA = "Maria Souza";
export const TITULO_DO_BLOQUEIO_DE_D3 = "Dentista";
/** Horário do bloqueio da Ju em D3 (as verificações de horário livre usam estes limites). */
export const INICIO_DO_BLOQUEIO_DE_D3 = "15:00";
export const FIM_DO_BLOQUEIO_DE_D3 = "17:00";

export interface MundoDono {
  readonly mundo: Mundo;
  readonly d1: DiaDaSuite;
  readonly d2: DiaDaSuite;
  readonly d3: DiaDaSuite;
  /** A conta do dono da empresa (quem aprova e quem o teste usa como ator). */
  readonly conta: ContaId;
  /** Segundo atendimento de D1 (Maria com a Ju, 10:00). */
  readonly mariaAgendamento: string;
  /** Bloqueio da Ju em D3 (15:00-17:00). */
  readonly bloqueioDeD3: string;
  /** Orçamento de mechas esperando o dono. */
  readonly orcamentoMechas: string;
  readonly conversaMechas: Conversa;
  /** Pedido de desconto de 15 % no corte, esperando o dono. */
  readonly orcamentoDesconto: string;
  readonly conversaDesconto: Conversa;
  /** Conversa do cliente em `precisa_do_dono` (reclamação), com o aviso pendente. */
  readonly conversaCalada: Conversa;
  /** Apaga a pasta temporária das fotos (chame no fim da execução). */
  apagar(): Promise<void>;
}

/** Semeia a empresa do dono (nova a cada conversa) e devolve o mundo com os ids que os roteiros usam. */
export async function semearMundoDono(a: Ambiente, s: Secretaria, agora: Date): Promise<MundoDono> {
  const mundo = await semearMundoOrcamentos(a, s, agora);
  const extras = mundo.orcamentos;
  if (extras === undefined) {
    throw new Error("o mundo do dono precisa dos orçamentos");
  }
  const empresa: EmpresaId = mundo.empresa;
  await prepararCifra(empresa);
  const orc = await orcamentosDe(a);
  try {
    const d1 = diaUtil(agora, 1);
    const d2 = diaUtil(agora, 2);
    const d3 = diaUtil(agora, 3);

    // Segundo atendimento de D1: Maria com a Ju às 10:00 (com o da Ana, são os dois de amanhã).
    const mariaAgendamento = await semearAgendamentoDaSecretaria(
      a,
      { empresa, servico: mundo.corte.id, profissional: mundo.ju },
      {
        inicio: sp(d1.iso, "10:00"),
        fim: sp(d1.iso, "10:30"),
        telefone: TELEFONE_DA_MARIA,
        nome: NOME_DA_MARIA,
      },
    );

    const bloqueioDeD3 = await inserirBloqueio(a, {
      empresa,
      profissional: mundo.ju,
      inicio: sp(d3.iso, INICIO_DO_BLOQUEIO_DE_D3),
      fim: sp(d3.iso, FIM_DO_BLOQUEIO_DE_D3),
      titulo: TITULO_DO_BLOQUEIO_DE_D3,
    });

    const conversaMechas = await abrirConversaOrc(s, empresa, {
      telefone: TELEFONE_DA_CONVERSA_MECHAS,
    });
    const orcamentoMechas = await semearPedido(a, empresa, conversaMechas, {
      servicoId: extras.mechas.id,
      tipoPreco: "sob_orcamento",
      precoTabela: extras.mechas.precoCentavos,
      descricao: "Quero mechas",
    });

    const conversaDesconto = await abrirConversaOrc(s, empresa, {
      telefone: TELEFONE_DA_CONVERSA_DESCONTO,
    });
    const desconto = await orc.sec.aplicarDesconto(
      ctxDe(conversaDesconto),
      await vezDe(s, conversaDesconto),
      mundo.corte.id,
      15,
    );
    if (!desconto.ok || desconto.situacao !== "esperando_dono") {
      throw new Error("o pedido de desconto do mundo não ficou esperando o dono");
    }

    const conversaCalada = await abrirConversaOrc(s, empresa, {
      telefone: TELEFONE_DA_CONVERSA_CALADA,
    });
    const chamou = await s.conversas.chamarDono(await vezDe(s, conversaCalada), {
      motivo: "reclamacao",
      resumo: "Cliente reclamou do atendimento",
    });
    if (!chamou.ok) {
      throw new Error("a conversa calada do mundo não foi chamada ao dono");
    }

    return {
      mundo,
      d1,
      d2,
      d3,
      conta: extras.contaDoDono,
      mariaAgendamento,
      bloqueioDeD3,
      orcamentoMechas,
      conversaMechas,
      orcamentoDesconto: desconto.orcamentoId,
      conversaDesconto,
      conversaCalada,
      apagar: () => apagarPasta(orc),
    };
  } catch (erro) {
    // Se a semeadura quebra depois da pasta das fotos, a pasta sai junto (não fica no disco).
    await apagarPasta(orc);
    throw erro;
  }
}
