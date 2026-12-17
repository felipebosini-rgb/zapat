import { lerConfigSecretaria } from "../../src/config.ts";
import type { PropostaAberta } from "../../src/db/secretaria-agenda.ts";
import type { OrcamentoDoCliente } from "../../src/db/secretaria-orcamentos.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import { criarSecretaria, type MensagemRecebida } from "../../src/secretaria/canal.ts";
import type { AmbienteFerramentas } from "../../src/secretaria/ferramentas.ts";
import type { PedidoModelo } from "../../src/secretaria/modelo.ts";
import { type Ambiente, semearProfissional } from "./agenda.ts";
import type { LinhaDeLog, MundoDoLaco } from "./laco.ts";
import { criarModeloFalso, type Passo } from "./modelo-falso.ts";
import {
  type CenaOrc,
  contaDeDono,
  type MundoOrc,
  mundoOrcamentos,
  type OpcoesRegras,
  type Orcamentos,
} from "./orcamentos.ts";
import { ctxDe, mundoSecretaria, type Secretaria, telefoneTeste, vezDe } from "./secretaria.ts";

/** Ferramentas dos testes do cérebro dos orçamentos (fatia 2.1a, PR B). */

// ---------------------------------------------------------------------------------------------
// O ambiente das ferramentas (sem o laço): conversa da cena, vez pega, "sim" controlado pelo teste
// ---------------------------------------------------------------------------------------------

export interface MontagemFerramentas {
  readonly amb: AmbienteFerramentas;
  readonly logs: Array<Record<string, string | number | boolean>>;
  /** Os orçamentos que `conferirAceite` recebeu, na ordem. */
  readonly conferidos: OrcamentoDoCliente[];
  /** O que `conferirAceite` responde (o teste liga e desliga). */
  aceitePermitido: boolean;
}

export interface OpcoesFerramentas {
  /** A conversa tem orçamentos ligados? (padrão: sim). */
  readonly ligados?: boolean;
  /** Sem o módulo de orçamentos no ambiente (como os testes antigos). */
  readonly semModulo?: boolean;
  /** Troca o módulo de orçamentos (para simular uma falha). */
  readonly modulo?: Orcamentos["sec"];
}

export async function ambienteDeFerramentas(
  s: Secretaria,
  o: Orcamentos,
  c: CenaOrc,
  opc: OpcoesFerramentas = {},
): Promise<MontagemFerramentas> {
  const logs: MontagemFerramentas["logs"] = [];
  const conferidos: OrcamentoDoCliente[] = [];
  const vez = await vezDe(s, c.conv);
  const montagem: MontagemFerramentas = {
    logs,
    conferidos,
    aceitePermitido: true,
    amb: {
      ctx: ctxDe(c.conv),
      vez,
      agenda: s.agenda,
      conversas: s.conversas,
      log: { error: (campos) => void logs.push(campos) },
      conferirConfirmacao: async (_: PropostaAberta) => true,
      pedirReforco: async () => "subiu",
      ...(opc.semModulo === true
        ? {}
        : {
            orcamentos: {
              modulo: opc.modulo ?? o.sec,
              ligados: opc.ligados ?? true,
              conferirAceite: async (x: OrcamentoDoCliente) => {
                conferidos.push(x);
                return montagem.aceitePermitido;
              },
            },
          }),
      turno: { chamouDono: false, resumoDaProposta: null },
    },
  };
  return montagem;
}

// ---------------------------------------------------------------------------------------------
// O laço com o módulo de orçamentos e o modelo falso (a conversa nasce pelo `receber`)
// ---------------------------------------------------------------------------------------------

export interface MundoLacoOrc extends MundoDoLaco {
  readonly mundo: MundoOrc;
  readonly conta: ContaId;
  /** Faz Mechas e Progressiva (o profissional do mundo base só faz o Corte). */
  readonly profissionalOrc: string;
  readonly orc: Orcamentos;
}

/** O que o roteiro do modelo falso conhece do mundo (ids de serviço e profissional, conta do dono). */
export interface MundoDoRoteiro extends MundoOrc {
  readonly conta: ContaId;
  readonly profissionalOrc: string;
}

export interface OpcoesLacoOrc {
  /** Regras de desconto (padrão: 10 % e limite de R$ 300,00). `null`: empresa SEM orçamentos configurados. */
  readonly regras?: OpcoesRegras | null;
  readonly tom?: "formal" | "informal";
  readonly informarPrecos?: boolean;
  readonly env?: Record<string, string>;
  /** Troca o módulo de orçamentos entregue ao laço (para simular falhas). */
  readonly modulo?: Orcamentos["sec"];
  /** Não entrega módulo nenhum ao laço (como os testes antigos). */
  readonly semModulo?: boolean;
}

export async function montarLacoOrc(
  a: Ambiente,
  s: Secretaria,
  orc: Orcamentos,
  roteiro: (mundo: MundoDoRoteiro) => readonly Passo[],
  opc: OpcoesLacoOrc = {},
): Promise<MundoLacoOrc> {
  const base = await mundoSecretaria(a);
  const mundo: MundoOrc =
    opc.regras === null
      ? { ...base, mechas: "", progressiva: "", corte: base.servico }
      : await mundoOrcamentos(a, base, opc.regras ?? { desconto: 10, limite: 30_000 });
  const conta = await contaDeDono(a, mundo.empresa);
  const profissionalOrc =
    opc.regras === null
      ? ""
      : await semearProfissional(a, mundo.empresa, {
          nome: "Bia",
          servicos: [mundo.mechas, mundo.progressiva],
        });
  const salvou = await s.config.salvarConfigSecretaria(mundo.empresa, a.ator, {
    nomeAtendente: "Ana",
    tom: opc.tom ?? "informal",
    informarPrecos: opc.informarPrecos ?? true,
    informacoesNegocio: "Atendemos de segunda a sábado. Aceitamos Pix.",
  });
  if (!salvou.ok) {
    throw new Error("configuração da atendente recusada");
  }
  const config = lerConfigSecretaria(opc.env ?? {});
  const modelo = criarModeloFalso(roteiro({ ...mundo, conta, profissionalOrc }));
  const saidas: MundoDoLaco["saidas"] = [];
  const logs: LinhaDeLog[] = [];
  const relogio = { ms: 1_000_000 };
  const registrar =
    (nivel: LinhaDeLog["nivel"]) =>
    (campos: Record<string, string | number | boolean>, msg: string) => {
      logs.push({ nivel, campos: { ...campos }, msg });
    };
  const modulo = opc.modulo ?? orc.sec;
  const secretaria = criarSecretaria({
    modelo,
    saida: {
      entregar: async (conversaId, texto) => {
        saidas.push({ conversaId, texto });
      },
    },
    config,
    conversas: s.conversas,
    agenda: s.agenda,
    configEmpresa: s.config,
    ...(opc.semModulo === true ? {} : { orcamentos: modulo }),
    log: { info: registrar("info"), warn: registrar("warn"), error: registrar("error") },
    relogio: () => relogio.ms,
  });
  const m = {
    empresa: mundo.empresa,
    servico: mundo.servico,
    profissional: mundo.profissional,
    codigo: mundo.codigo,
  };
  return {
    m,
    s,
    secretaria,
    modelo,
    config,
    saidas,
    logs,
    relogio,
    mundo,
    conta,
    profissionalOrc,
    orc,
    enviar: (texto: string, extra: Partial<MensagemRecebida> = {}) =>
      secretaria.receber({
        empresaId: mundo.empresa,
        canal: "simulador",
        telefone: telefoneTeste(1),
        texto,
        ...extra,
      }),
    conversa: async (telefone = telefoneTeste(1)) => {
      const r = await s.conversas.abrirOuAcharConversa({
        empresaId: mundo.empresa,
        canal: "simulador",
        telefone,
        modeloInicial: config.modeloPadrao,
        contextoEmpresa: "x",
        versaoPrompt: "x",
      });
      if (!r.ok) {
        throw new Error("conversa não encontrada");
      }
      return r.conversa;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Lendo o pedido ao modelo
// ---------------------------------------------------------------------------------------------

/** Os textos dos blocos da última mensagem `user` do pedido (na ordem). */
export function textosDaUltimaMensagem(pedido: PedidoModelo): string[] {
  const ultima = pedido.mensagens.at(-1);
  return (ultima?.blocos ?? []).map((b) => String(b.text ?? ""));
}

/** Tudo o que o pedido leva, em texto (para varrer à procura de um valor ou de uma foto). */
export function pedidoEmTexto(pedido: PedidoModelo): string {
  return JSON.stringify(pedido);
}

/** A entrada de `pedir_orcamento` para as Mechas com as duas respostas do mundo. */
export const pedidoDeMechas = (mechas: string, descricao = "Quero mechas californianas") => ({
  servico_id: mechas,
  descricao,
  respostas: ["Loiro mel", "Nunca fiz química"],
});
