import type { LightMyRequestResponse } from "fastify";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { diaDeHoje, sp } from "./agenda.ts";
import type { MundoLink } from "./link-marcacao.ts";
import { obter, postarForm, type ServidorDeTeste } from "./web.ts";

/** Ferramentas dos testes web do marcar pelo link (fatia 1.3d, PR B). */

/** Dia "AAAA-MM-DD" daqui a `n` dias no relógio de São Paulo. */
export const dia = (n: number): string => diaDeHoje(n);

/** Instante `dia` às `hora` (São Paulo). */
export const quando = (d: string, hora: string): Date => sp(d, hora);

/** Tudo o que uma resposta mostra a quem a recebe, sem o `Date`: status, cabeçalhos e corpo. */
export function tudoDaResposta(r: LightMyRequestResponse): string {
  const { date: _date, ...cabecalhos } = r.headers;
  return `${r.statusCode}\n${JSON.stringify(cabecalhos)}\n${r.body}`;
}

/** Valor de um campo oculto do formulário. */
export function oculto(corpo: string, nome: string): string {
  const m = new RegExp(`<input type="hidden" name="${nome}" value="([^"]*)">`).exec(corpo);
  if (m?.[1] === undefined) {
    throw new Error(`campo oculto ${nome} não encontrado`);
  }
  return m[1];
}

export const urlMarcar = (
  m: Pick<MundoLink, "codigo" | "servico" | "profissional">,
  d: string,
  inicio: Date,
): string =>
  `/agendar/${m.codigo}/marcar?servico=${m.servico}&profissional=${m.profissional}&dia=${d}&inicio=${encodeURIComponent(inicio.toISOString())}`;

export interface CamposMarcar {
  readonly servico: string;
  readonly profissional: string;
  readonly dia: string;
  readonly inicio: string;
  readonly pedido: string;
  /** O texto da condição que a página mostrou (`""`, `"8000-local"` ou `"8000-online"`). */
  readonly condicao: string;
  readonly nome: string;
  readonly whatsapp: string;
  readonly site: string;
}

/** Campos de um POST de marcar. `extra` troca o que precisar. */
export function camposMarcar(
  m: Pick<MundoLink, "servico" | "profissional">,
  d: string,
  inicio: Date,
  pedido: string,
  extra: Partial<CamposMarcar> = {},
): CamposMarcar {
  return {
    servico: m.servico,
    profissional: m.profissional,
    dia: d,
    inicio: inicio.toISOString(),
    pedido,
    condicao: "",
    nome: "Maria Souza",
    whatsapp: "(11) 98888-7777",
    site: "",
    ...extra,
  };
}

export const postarMarcar = (
  s: ServidorDeTeste,
  codigo: string,
  campos: Partial<CamposMarcar>,
): Promise<LightMyRequestResponse> =>
  postarForm(s, `/agendar/${codigo}/marcar`, campos as Record<string, string>);

/** O token de gestão que o `Location` de um 303 carrega, ou erro. */
export function tokenDoLocation(r: LightMyRequestResponse): string {
  const m = /\/horario\/([A-Za-z0-9_-]{22})(?:\?|$)/.exec(String(r.headers.location ?? ""));
  if (m?.[1] === undefined) {
    throw new Error(`sem token no Location: ${r.statusCode} ${String(r.headers.location)}`);
  }
  return m[1];
}

/**
 * Marca como um navegador faria: abre a revisão (GET), lê o `pedido` e envia o formulário (POST).
 * Devolve o POST e o token de gestão.
 */
export async function marcarPelaTela(
  s: ServidorDeTeste,
  m: Pick<MundoLink, "codigo" | "servico" | "profissional">,
  d: string,
  inicio: Date,
  extra: Partial<CamposMarcar> = {},
): Promise<{ resposta: LightMyRequestResponse; token: string }> {
  const revisao = await obter(s, urlMarcar(m, d, inicio));
  if (revisao.statusCode !== 200 || !revisao.body.includes('name="pedido"')) {
    throw new Error(`revisão não abriu: ${revisao.statusCode}`);
  }
  const resposta = await postarMarcar(
    s,
    m.codigo,
    camposMarcar(m, d, inicio, oculto(revisao.body, "pedido"), {
      condicao: oculto(revisao.body, "condicao"),
      ...extra,
    }),
  );
  return { resposta, token: tokenDoLocation(resposta) };
}

export const urlGestao = (codigo: string, token: string): string =>
  `/agendar/${codigo}/horario/${token}`;

/** Empresas com o mesmo formato de `MundoLink`, para o tipo dos testes. */
export type Mundo = MundoLink & { readonly empresa: EmpresaId };
