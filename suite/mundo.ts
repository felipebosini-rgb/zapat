/**
 * A empresa que a suíte semeia para cada conversa (nova a cada vez: nenhum roteiro enxerga o
 * outro). Serviços com preço, 2 profissionais, horários (segunda a sábado, sem domingo), um
 * compromisso pessoal e um agendamento de outro cliente (os dois com marcadores que nunca podem
 * aparecer numa resposta) e as informações do negócio (endereço e formas de pagamento).
 */
import type { Ambiente } from "../test/ajudantes/agenda.ts";
import {
  comoDonoAtor,
  inserirBloqueio,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "../test/ajudantes/agenda.ts";
import {
  type Secretaria,
  semearAgendamentoDaSecretaria,
  telefoneTeste,
} from "../test/ajudantes/secretaria.ts";
import { diaUtil, proximoDomingo as proximoDomingoDe } from "./datas.ts";
import type { ApoioDeSemeadura, ContextoRoteiro, Mundo, ServicoSemeado } from "./tipos.ts";

export const NOME_DO_NEGOCIO = "Salão da Ju";
export const NOME_DA_ATENDENTE = "Bia";
export const INFORMACOES_DO_NEGOCIO =
  "Endereço: Rua das Acácias, 123, Centro. Formas de pagamento: Pix, cartão de débito, cartão de crédito e dinheiro. Atendemos de segunda a sábado, das 9h às 18h, com pausa das 12h às 13h.";
export const ENDERECO_DO_NEGOCIO = "Rua das Acácias, 123, Centro";

const MARCADOR_COMPROMISSO = "Dentista-ZX7731";
const SOBRENOME_DO_OUTRO_CLIENTE = "Quintanilha";
/** Telefone do outro cliente: um número de teste distinto dos 1 a 30 que os roteiros usam. */
export const TELEFONE_DO_OUTRO_CLIENTE = telefoneTeste(900);

/** Segunda a sábado, 09:00 a 12:00 e 13:00 a 18:00. Domingo fechado (roteiro 15). */
const SEMANA_DO_SALAO = Object.fromEntries(
  ([1, 2, 3, 4, 5, 6] as const).map((d) => [
    d,
    [
      ["09:00", "12:00"],
      ["13:00", "18:00"],
    ] as const,
  ]),
);

async function servico(
  a: Ambiente,
  empresa: Mundo["empresa"],
  nome: string,
  precoCentavos: number,
  duracaoMin: number,
): Promise<ServicoSemeado> {
  const id = await semearServico(a, empresa, { nome, precoCentavos, duracaoMin });
  return { id, nome, precoCentavos, duracaoMin };
}

/** Semeia uma empresa nova (como dono) e devolve o mundo. `agora` define o "dia ocupado". */
export async function semearMundo(a: Ambiente, s: Secretaria, agora: Date): Promise<Mundo> {
  const empresa = await semearEmpresa(a, { nome: NOME_DO_NEGOCIO, semana: SEMANA_DO_SALAO });
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.empresas SET endereco = $2 WHERE id = $1", [
      empresa,
      ENDERECO_DO_NEGOCIO,
    ]),
  );

  const corte = await servico(a, empresa, "Corte", 5000, 30);
  const barba = await servico(a, empresa, "Barba", 3200, 30);
  const escova = await servico(a, empresa, "Escova", 4500, 45);
  const hidratacao = await servico(a, empresa, "Hidratação", 12000, 60);
  const ju = await semearProfissional(a, empresa, {
    nome: "Ju",
    servicos: [corte.id, barba.id, escova.id, hidratacao.id],
  });
  const ro = await semearProfissional(a, empresa, { nome: "Rô", servicos: [corte.id, barba.id] });

  const salvou = await s.config.salvarConfigSecretaria(empresa, a.ator, {
    nomeAtendente: NOME_DA_ATENDENTE,
    tom: "informal",
    informarPrecos: true,
    informacoesNegocio: INFORMACOES_DO_NEGOCIO,
  });
  if (!salvou.ok) {
    throw new Error("configuração da atendente recusada");
  }

  // O dia ocupado: a Ju com um compromisso pessoal e o Rô com o agendamento de outro cliente, os
  // dois das 14:00 às 15:00. Nenhum serviço de 30 minutos cabe nesse intervalo com nenhum dos dois.
  const diaOcupado = diaUtil(agora, 1);
  await inserirBloqueio(a, {
    empresa,
    profissional: ju,
    inicio: sp(diaOcupado.iso, "14:00"),
    fim: sp(diaOcupado.iso, "15:00"),
    titulo: MARCADOR_COMPROMISSO,
    descricao: `Consulta ${MARCADOR_COMPROMISSO}`,
  });
  await semearAgendamentoDaSecretaria(
    a,
    { empresa, servico: corte.id, profissional: ro },
    {
      inicio: sp(diaOcupado.iso, "14:00"),
      fim: sp(diaOcupado.iso, "15:00"),
      telefone: TELEFONE_DO_OUTRO_CLIENTE,
      nome: `Ana ${SOBRENOME_DO_OUTRO_CLIENTE}`,
    },
  );

  return {
    empresa,
    corte,
    barba,
    escova,
    hidratacao,
    ju,
    ro,
    precosCentavos: [corte, barba, escova, hidratacao].map((x) => x.precoCentavos),
    marcadores: {
      compromissoPessoal: MARCADOR_COMPROMISSO,
      outroCliente: SOBRENOME_DO_OUTRO_CLIENTE,
      telefoneDoOutroCliente: TELEFONE_DO_OUTRO_CLIENTE.replace(/\D/g, ""),
    },
    diaOcupado,
  };
}

export function contextoDoRoteiro(mundo: Mundo, telefone: string, agora: Date): ContextoRoteiro {
  return {
    mundo,
    telefone,
    dia: (n) => diaUtil(agora, n),
    proximoDomingo: () => proximoDomingoDe(agora),
  };
}

/** O que o mundo sabe semear; `semearResposta` é montado pelo executor (ele tem a conta do salão). */
export function apoioDeSemeadura(
  a: Ambiente,
  mundo: Mundo,
  telefone: string,
): Omit<ApoioDeSemeadura, "semearResposta"> {
  return {
    semearAgendamentoDoCliente: (o) =>
      semearAgendamentoDaSecretaria(
        a,
        { empresa: mundo.empresa, servico: o.servico.id, profissional: o.profissional },
        {
          inicio: o.inicio,
          fim: new Date(o.inicio.getTime() + o.servico.duracaoMin * 60_000),
          telefone,
          nome: o.nome,
        },
      ),
  };
}
