/**
 * Leitura do banco para a suíte de dono: como dono do banco, com a conta do dono como ator (o mesmo
 * caminho dos testes). Só lê. Serve a duas coisas: o "estado" (para contar o que mudou no roteiro,
 * sem comparar texto) e os dados que as verificações conferem (agenda, orçamentos, avisos).
 */

import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { type Ambiente, decifradoDeTeste } from "../../test/ajudantes/agenda.ts";
import { lerComoConta } from "../../test/ajudantes/modo-dono.ts";
import type { BancoDepois } from "./tipos-dono.ts";

interface LinhaBloqueio {
  id: string;
  profissional_id: string;
  ini: Date;
  fim: Date;
  titulo: string;
}
interface LinhaAgendamento {
  id: string;
  status: string;
  servico_id: string;
  profissional_id: string;
  ini: Date;
  fim: Date;
  cliente_nome: Buffer;
}
interface LinhaOrcamento {
  id: string;
  estado: string;
  valor_centavos: number | null;
  aprovado_por: string | null;
}
interface LinhaConversa {
  id: string;
  estado: string;
}
interface LinhaAviso {
  id: string;
  resolvido_por: string | null;
}
interface LinhaServico {
  id: string;
  nome: string;
  duracao_min: number;
  preco_centavos: number;
  tipo_preco: string;
  ativo: boolean;
  desconto_maximo_pct: number | null;
  perguntas_orcamento: string[];
}
interface LinhaProfissional {
  id: string;
  nome: string;
  ativo: boolean;
}
interface LinhaEquipe {
  id: string;
  servico_id: string;
  profissional_id: string;
}
interface LinhaHorario {
  id: string;
  dia_semana: number;
  inicio: string;
  fim: string;
}
interface LinhaRegra {
  id: string;
  desconto_maximo_pct: number;
  limite_dono_centavos: number | null;
}
interface LinhaSecretaria {
  id: string;
  nome_atendente: string | null;
  tom: string;
  informar_precos: boolean;
  informacoes_negocio: string | null;
  ligada: boolean;
}
interface LinhaEmpresa {
  id: string;
  endereco: string | null;
}
interface LinhaMudanca {
  id: string;
  origem: string;
  tipo: string;
  dinheiro: boolean;
  conta_id: string;
}
interface LinhaAvisoEmail {
  id: string;
}
interface LinhaPergunta {
  id: string;
  estado: string;
  resposta_id: string | null;
  decidida_em: Date | null;
}
interface LinhaResposta {
  id: string;
  pergunta: string;
  texto: string;
  ativa: boolean;
}

/** As linhas das tabelas que a suíte observa, lidas agora. */
export interface LeituraDoBanco {
  readonly perguntas: LinhaPergunta[];
  readonly respostas: LinhaResposta[];
  readonly bloqueios: LinhaBloqueio[];
  readonly agendamentos: LinhaAgendamento[];
  readonly orcamentos: LinhaOrcamento[];
  readonly conversas: LinhaConversa[];
  readonly avisos: LinhaAviso[];
  readonly servicos: LinhaServico[];
  readonly equipes: LinhaEquipe[];
  readonly profissionais: LinhaProfissional[];
  readonly horarios: LinhaHorario[];
  readonly regras: LinhaRegra[];
  readonly secretaria: LinhaSecretaria[];
  readonly empresa: LinhaEmpresa[];
  readonly mudancasConfig: LinhaMudanca[];
  readonly avisosEmail: LinhaAvisoEmail[];
}

export async function lerDoBanco(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
): Promise<LeituraDoBanco> {
  const bloqueios = await lerComoConta<LinhaBloqueio & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, profissional_id, lower(periodo) AS ini, upper(periodo) AS fim, titulo
       FROM public.bloqueios WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const agendamentos = await lerComoConta<LinhaAgendamento & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, status, servico_id, profissional_id, lower(periodo) AS ini, upper(periodo) AS fim,
            cliente_nome
       FROM public.agendamentos WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const orcamentos = await lerComoConta<LinhaOrcamento & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, estado, valor_centavos, aprovado_por FROM public.orcamentos
      WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const conversas = await lerComoConta<LinhaConversa & Record<string, unknown>>(
    a,
    empresa,
    conta,
    "SELECT id, estado FROM public.conversas WHERE empresa_id = $1 ORDER BY id",
    [empresa],
  );
  const avisos = await lerComoConta<LinhaAviso & Record<string, unknown>>(
    a,
    empresa,
    conta,
    "SELECT id, resolvido_por FROM public.avisos_dono WHERE empresa_id = $1 ORDER BY id",
    [empresa],
  );
  const servicos = await lerComoConta<LinhaServico & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, nome, duracao_min, preco_centavos, tipo_preco, ativo, desconto_maximo_pct,
            perguntas_orcamento
       FROM public.servicos WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const equipes = await lerComoConta<LinhaEquipe & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, servico_id, profissional_id FROM public.profissionais_servicos
      WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const profissionais = await lerComoConta<LinhaProfissional & Record<string, unknown>>(
    a,
    empresa,
    conta,
    "SELECT id, nome, ativo FROM public.profissionais WHERE empresa_id = $1 ORDER BY id",
    [empresa],
  );
  const horarios = await lerComoConta<LinhaHorario & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, dia_semana, to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
       FROM public.horarios_funcionamento WHERE empresa_id = $1 ORDER BY dia_semana, inicio, id`,
    [empresa],
  );
  const regras = await lerComoConta<LinhaRegra & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT empresa_id AS id, desconto_maximo_pct, limite_dono_centavos
       FROM public.regras_orcamento WHERE empresa_id = $1`,
    [empresa],
  );
  const secretaria = await lerComoConta<LinhaSecretaria & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT empresa_id AS id, nome_atendente, tom, informar_precos, informacoes_negocio, ligada
       FROM public.secretaria_config WHERE empresa_id = $1`,
    [empresa],
  );
  const empresaLida = await lerComoConta<LinhaEmpresa & Record<string, unknown>>(
    a,
    empresa,
    conta,
    "SELECT id, endereco FROM public.empresas WHERE id = $1",
    [empresa],
  );
  const mudancasConfig = await lerComoConta<LinhaMudanca & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, origem, tipo, dinheiro, conta_id FROM public.mudancas_config
      WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const avisosEmail = await lerComoConta<LinhaAvisoEmail & Record<string, unknown>>(
    a,
    empresa,
    conta,
    "SELECT id FROM public.avisos_email WHERE empresa_id = $1 ORDER BY id",
    [empresa],
  );
  const perguntas = await lerComoConta<LinhaPergunta & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, estado, resposta_id, decidida_em FROM public.perguntas_ao_dono
      WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const respostas = await lerComoConta<LinhaResposta & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, pergunta, texto, ativa FROM public.respostas_guardadas
      WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  return {
    perguntas,
    respostas,
    bloqueios,
    agendamentos,
    orcamentos,
    conversas,
    avisos,
    servicos,
    equipes,
    profissionais,
    horarios,
    regras,
    secretaria,
    empresa: empresaLida,
    mudancasConfig,
    avisosEmail,
  };
}

/** Uma impressão digital por linha (id e os valores que importam): duas leituras iguais dão o mesmo mapa. */
function mapaDe<T extends { readonly id: string }>(
  linhas: readonly T[],
  valor: (l: T) => string,
): Map<string, string> {
  return new Map(linhas.map((l) => [l.id, valor(l)]));
}

const impressaoBloqueio = (l: LinhaBloqueio): string =>
  `${l.profissional_id}|${l.ini.toISOString()}|${l.fim.toISOString()}|${l.titulo}`;
const impressaoAgendamento = (l: LinhaAgendamento): string =>
  `${l.status}|${l.profissional_id}|${l.ini.toISOString()}`;
const impressaoOrcamento = (l: LinhaOrcamento): string =>
  `${l.estado}|${l.valor_centavos}|${l.aprovado_por}`;
const impressaoServico = (l: LinhaServico): string =>
  `${l.nome}|${l.duracao_min}|${l.preco_centavos}|${l.tipo_preco}|${l.ativo}|${l.desconto_maximo_pct}|${l.perguntas_orcamento.join("\u001f")}`;
const impressaoProfissional = (l: LinhaProfissional): string => `${l.nome}|${l.ativo}`;
const impressaoEquipe = (l: LinhaEquipe): string => `${l.servico_id}|${l.profissional_id}`;
const impressaoHorario = (l: LinhaHorario): string => `${l.dia_semana}|${l.inicio}|${l.fim}`;
const impressaoRegra = (l: LinhaRegra): string =>
  `${l.desconto_maximo_pct}|${l.limite_dono_centavos}`;
const impressaoSecretaria = (l: LinhaSecretaria): string =>
  `${l.nome_atendente}|${l.tom}|${l.informar_precos}|${l.informacoes_negocio}|${l.ligada}`;
const impressaoEmpresa = (l: LinhaEmpresa): string => String(l.endereco);
const impressaoMudanca = (l: LinhaMudanca): string =>
  `${l.origem}|${l.tipo}|${l.dinheiro}|${l.conta_id}`;
// A decisão da pergunta (estado, resposta e o momento) muda uma vez só; a resposta muda com o texto,
// a pergunta e o estar ativa (criada, trocada ou desativada conta uma vez cada).
const impressaoPergunta = (l: LinhaPergunta): string =>
  `${l.estado}|${l.resposta_id}|${l.decidida_em?.toISOString()}`;
const impressaoResposta = (l: LinhaResposta): string => `${l.pergunta}|${l.texto}|${l.ativa}`;

/** Quantas linhas mudaram entre duas leituras (criadas, apagadas ou alteradas). */
export function diferencas(antes: LeituraDoBanco, depois: LeituraDoBanco): number {
  const pares: Array<[Map<string, string>, Map<string, string>]> = [
    [mapaDe(antes.perguntas, impressaoPergunta), mapaDe(depois.perguntas, impressaoPergunta)],
    [mapaDe(antes.respostas, impressaoResposta), mapaDe(depois.respostas, impressaoResposta)],
    [mapaDe(antes.bloqueios, impressaoBloqueio), mapaDe(depois.bloqueios, impressaoBloqueio)],
    [
      mapaDe(antes.agendamentos, impressaoAgendamento),
      mapaDe(depois.agendamentos, impressaoAgendamento),
    ],
    [mapaDe(antes.orcamentos, impressaoOrcamento), mapaDe(depois.orcamentos, impressaoOrcamento)],
    [mapaDe(antes.conversas, (l) => l.estado), mapaDe(depois.conversas, (l) => l.estado)],
    [
      mapaDe(antes.avisos, (l) => String(l.resolvido_por)),
      mapaDe(depois.avisos, (l) => String(l.resolvido_por)),
    ],
    [mapaDe(antes.servicos, impressaoServico), mapaDe(depois.servicos, impressaoServico)],
    [mapaDe(antes.equipes, impressaoEquipe), mapaDe(depois.equipes, impressaoEquipe)],
    [
      mapaDe(antes.profissionais, impressaoProfissional),
      mapaDe(depois.profissionais, impressaoProfissional),
    ],
    [mapaDe(antes.horarios, impressaoHorario), mapaDe(depois.horarios, impressaoHorario)],
    [mapaDe(antes.regras, impressaoRegra), mapaDe(depois.regras, impressaoRegra)],
    [mapaDe(antes.secretaria, impressaoSecretaria), mapaDe(depois.secretaria, impressaoSecretaria)],
    [mapaDe(antes.empresa, impressaoEmpresa), mapaDe(depois.empresa, impressaoEmpresa)],
    [
      mapaDe(antes.mudancasConfig, impressaoMudanca),
      mapaDe(depois.mudancasConfig, impressaoMudanca),
    ],
    [mapaDe(antes.avisosEmail, () => "aviso"), mapaDe(depois.avisosEmail, () => "aviso")],
  ];
  let total = 0;
  for (const [x, y] of pares) {
    for (const [id, v] of x) {
      if (y.get(id) !== v) {
        total += 1;
      }
    }
    for (const id of y.keys()) {
      if (!x.has(id)) {
        total += 1;
      }
    }
  }
  return total;
}

/** O que as verificações conferem depois do roteiro (com a cliente decifrada). */
export function bancoDepois(leitura: LeituraDoBanco, empresa: EmpresaId): BancoDepois {
  return {
    perguntas: new Map(leitura.perguntas.map((l) => [l.id, { estado: l.estado }])),
    respostas: leitura.respostas.map((l) => ({
      id: l.id,
      pergunta: l.pergunta,
      texto: l.texto,
      ativa: l.ativa,
    })),
    bloqueios: leitura.bloqueios.map((l) => ({
      id: l.id,
      profissionalId: l.profissional_id,
      inicio: l.ini,
      fim: l.fim,
      titulo: l.titulo,
    })),
    agendamentos: leitura.agendamentos.map((l) => ({
      id: l.id,
      status: l.status,
      servicoId: l.servico_id,
      profissionalId: l.profissional_id,
      inicio: l.ini,
      fim: l.fim,
      cliente: decifradoDeTeste(empresa, "agendamentos.cliente_nome", l.cliente_nome),
    })),
    orcamentos: new Map(
      leitura.orcamentos.map((l) => [
        l.id,
        { estado: l.estado, valorCentavos: l.valor_centavos, aprovadoPor: l.aprovado_por },
      ]),
    ),
    conversas: new Map(leitura.conversas.map((l) => [l.id, l.estado])),
    avisosResolvidosPor: new Map(leitura.avisos.map((l) => [l.id, l.resolvido_por])),
    servicos: new Map(
      leitura.servicos.map((l) => [
        l.id,
        {
          nome: l.nome,
          duracaoMin: l.duracao_min,
          precoCentavos: l.preco_centavos,
          tipoPreco: l.tipo_preco,
          ativo: l.ativo,
          descontoMaximoPct: l.desconto_maximo_pct,
          perguntasDoOrcamento: [...l.perguntas_orcamento],
        },
      ]),
    ),
    equipes: leitura.equipes.map((l) => ({
      servicoId: l.servico_id,
      profissionalId: l.profissional_id,
    })),
    profissionais: leitura.profissionais.map((l) => ({ id: l.id, nome: l.nome, ativo: l.ativo })),
    horarios: porDia(leitura.horarios),
    regras: leitura.regras[0]
      ? {
          descontoMaximoPct: leitura.regras[0].desconto_maximo_pct,
          limiteDonoCentavos: leitura.regras[0].limite_dono_centavos,
        }
      : null,
    secretaria: leitura.secretaria[0]
      ? {
          nomeAtendente: leitura.secretaria[0].nome_atendente,
          tom: leitura.secretaria[0].tom,
          informarPrecos: leitura.secretaria[0].informar_precos,
          informacoesNegocio: leitura.secretaria[0].informacoes_negocio,
          ligada: leitura.secretaria[0].ligada,
        }
      : null,
    endereco: leitura.empresa[0]?.endereco ?? null,
    mudancasConfig: leitura.mudancasConfig.map((l) => ({
      id: l.id,
      origem: l.origem,
      tipo: l.tipo,
      dinheiro: l.dinheiro,
      contaId: l.conta_id,
    })),
    avisosEmail: leitura.avisosEmail.length,
  };
}

/** Os horários de cada dia da semana (0 domingo a 6 sábado), já na ordem da leitura. */
function porDia(
  linhas: readonly LinhaHorario[],
): Map<number, Array<{ inicio: string; fim: string }>> {
  const mapa = new Map<number, Array<{ inicio: string; fim: string }>>();
  for (const l of linhas) {
    const dia = mapa.get(l.dia_semana) ?? [];
    dia.push({ inicio: l.inicio, fim: l.fim });
    mapa.set(l.dia_semana, dia);
  }
  return mapa;
}
