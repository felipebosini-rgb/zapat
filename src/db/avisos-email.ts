import { ATOR_AVISOS } from "../dominio/atores.ts";
import {
  type CodigoDeEncerramento,
  type CodigoDeFalhaDeEnvio,
  type EstadoDoAviso,
  esperaDepoisDaFalha,
  RESERVA_MIN,
  TENTATIVAS_MAX,
} from "../dominio/avisos.ts";
import { type ConteudoContaMp, lerConteudoContaMp } from "../dominio/avisos-pagamento.ts";
import { type EmpresaId, parseEmpresaId } from "../dominio/empresa-id.ts";
import { type ConteudoLigada, lerConteudoLigada } from "../dominio/ligar-secretaria.ts";
import { descreverItens, type LinhaDaMudanca, lerItens } from "../dominio/mudancas.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";
import type { Executor } from "./erros-plataforma.ts";
import { obterPool } from "./pool.ts";

/**
 * A fila dos avisos de e-mail (fatia 2.1c-1, PR B). Toda escrita usa `ATOR_AVISOS` como ator; o
 * endereço do dono sai só de `app.donos_da_empresa()`, lido no envio. Sem log, sem `.message`.
 */

export type Reserva =
  | { readonly tipo: "nada" }
  | { readonly tipo: "encerrado"; readonly avisoId: string; readonly codigo: CodigoDeEncerramento }
  | {
      readonly tipo: "enviar";
      readonly avisoId: string;
      readonly mudancaId: string;
      readonly tentativa: number;
      readonly para: string;
      readonly nomeDoDono: string;
      readonly autorNome: string;
      readonly criadoEm: Date;
      readonly fuso: string;
      readonly linhas: readonly LinhaDaMudanca[];
    }
  | {
      /** O e-mail da primeira ligação da secretária (fatia 2.1c-2): o conteúdo vem gravado no aviso. */
      readonly tipo: "enviar_ligada";
      readonly avisoId: string;
      readonly tentativa: number;
      readonly para: string;
      readonly nomeDoDono: string;
      readonly criadoEm: Date;
      readonly fuso: string;
      readonly conteudo: ConteudoLigada;
    }
  | {
      /** O aviso da conta do Mercado Pago (B2a, PR C): o conteúdo vem gravado no aviso; o nome da empresa, da consulta. */
      readonly tipo: "enviar_pagamento";
      readonly avisoId: string;
      readonly tentativa: number;
      readonly para: string;
      readonly nomeDoDono: string;
      readonly empresaNome: string;
      readonly criadoEm: Date;
      readonly fuso: string;
      readonly conteudo: ConteudoContaMp;
    };

/** Os dados de um envio, sem o aviso e a tentativa (esses vêm da reserva). */
type DadosDoEnvio =
  | Omit<Extract<Reserva, { tipo: "enviar" }>, "avisoId" | "tentativa">
  | Omit<Extract<Reserva, { tipo: "enviar_ligada" }>, "avisoId" | "tentativa">
  | Omit<Extract<Reserva, { tipo: "enviar_pagamento" }>, "avisoId" | "tentativa">;

export interface AvisosEmail {
  empresasParaAvisos(): Promise<EmpresaId[]>;
  reservarProximo(empresaId: EmpresaId, agora: Date): Promise<Reserva>;
  registrarEnviado(
    empresaId: EmpresaId,
    avisoId: string,
    tentativa: number,
    agora: Date,
  ): Promise<boolean>;
  registrarFalha(
    empresaId: EmpresaId,
    avisoId: string,
    tentativa: number,
    codigo: CodigoDeFalhaDeEnvio,
    agora: Date,
  ): Promise<boolean>;
  /** Encerra um aviso sem envio (`pendente` e a mesma tentativa). `false` = a linha já mudou. */
  registrarEncerrado(
    empresaId: EmpresaId,
    avisoId: string,
    tentativa: number,
    codigo: CodigoDeEncerramento,
  ): Promise<boolean>;
  estadosPorMudanca(
    empresaId: EmpresaId,
    mudancaIds: readonly string[],
  ): Promise<Map<string, EstadoDoAviso[]>>;
  /** Os avisos da primeira ligação da empresa (um por dono): só o estado de cada um. */
  estadoDoAvisoLigada(empresaId: EmpresaId): Promise<EstadoDoAviso[]>;
}

interface AvisoVencido {
  id: string;
  mudanca_id: string | null;
  conta_id: string;
  tentativas: number;
  tipo: "mudanca" | "ligada" | "pagamento";
  conteudo: unknown;
  criado_em: Date;
}

interface DonoAtivo {
  conta_id: string;
  nome: string;
  email: string;
}

const MINUTO_MS = 60_000;

export function criarAvisosEmail({
  comEmpresa,
  executor,
}: {
  comEmpresa: ComEmpresa;
  executor: Executor;
}): AvisosEmail {
  return {
    async empresasParaAvisos() {
      const { rows } = await executor.query<{ empresa_id: string }>(
        "SELECT empresa_id FROM app.empresas_para_avisos()",
      );
      return rows.map((r) => parseEmpresaId(r.empresa_id));
    },

    reservarProximo(empresaId, agora) {
      return comEmpresa(
        empresaId,
        async (tx): Promise<Reserva> => {
          // 1. O aviso vencido: pendente e (primeira tentativa ou prazo de espera passado). Um só.
          const vencidos = await tx.query<AvisoVencido>(
            `SELECT id, mudanca_id, conta_id, tentativas, tipo, conteudo, criado_em
               FROM public.avisos_email
              WHERE estado = 'pendente' AND (tentativas = 0 OR proxima_em <= $1)
              ORDER BY proxima_em, id
              LIMIT 1
                FOR UPDATE OF avisos_email SKIP LOCKED`,
            [agora],
          );
          const aviso = vencidos.rows[0];
          if (!aviso) {
            return { tipo: "nada" };
          }
          const encerrar = async (codigo: CodigoDeEncerramento): Promise<Reserva> => {
            await tx.query(
              "UPDATE public.avisos_email SET estado = 'falhou', erro = $2 WHERE id = $1",
              [aviso.id, codigo],
            );
            return { tipo: "encerrado", avisoId: aviso.id, codigo };
          };

          // 2. A empresa ainda está ativa (leitura simples, sem trava).
          const empresa = await tx.query<{ ativo: boolean; fuso_horario: string; nome: string }>(
            "SELECT ativo, fuso_horario, nome FROM public.empresas WHERE id = $1",
            [empresaId],
          );
          const linhaEmpresa = empresa.rows[0];
          if (!linhaEmpresa?.ativo) {
            return encerrar("empresa_inativa");
          }

          // 3. A última tentativa já foi reservada e o resultado nunca chegou (D23).
          if (aviso.tentativas >= TENTATIVAS_MAX) {
            return encerrar("sem_resposta");
          }

          // 4. O dono do aviso ainda é dono ativo desta empresa; o endereço vem só daqui.
          const donos = await tx.query<DonoAtivo>(
            "SELECT conta_id, nome, email FROM app.donos_da_empresa()",
          );
          const dono = donos.rows.find((d) => d.conta_id === aviso.conta_id);
          if (!dono || dono.email === "") {
            return encerrar("destinatario_inativo");
          }

          // 5. O conteúdo do aviso é legível: o da conta do MP (gravado no aviso), o da primeira ligação
          // (gravado no aviso) ou a mudança.
          let envio: DadosDoEnvio;
          if (aviso.tipo === "pagamento") {
            const conteudo = lerConteudoContaMp(aviso.conteudo);
            if (conteudo === null) {
              return encerrar("mudanca_invalida");
            }
            envio = {
              tipo: "enviar_pagamento",
              para: dono.email,
              nomeDoDono: dono.nome,
              empresaNome: linhaEmpresa.nome,
              criadoEm: aviso.criado_em,
              fuso: linhaEmpresa.fuso_horario,
              conteudo,
            };
          } else if (aviso.tipo === "ligada") {
            const conteudo = lerConteudoLigada(aviso.conteudo);
            if (conteudo === null) {
              return encerrar("mudanca_invalida");
            }
            envio = {
              tipo: "enviar_ligada",
              para: dono.email,
              nomeDoDono: dono.nome,
              criadoEm: aviso.criado_em,
              fuso: linhaEmpresa.fuso_horario,
              conteudo,
            };
          } else {
            if (aviso.mudanca_id === null) {
              return encerrar("mudanca_invalida");
            }
            const mudanca = await tx.query<{ autor_nome: string; criado_em: Date; itens: unknown }>(
              "SELECT autor_nome, criado_em, itens FROM public.mudancas_config WHERE id = $1",
              [aviso.mudanca_id],
            );
            const linha = mudanca.rows[0];
            const itens = linha ? lerItens(linha.itens) : null;
            if (!linha || itens === null) {
              return encerrar("mudanca_invalida");
            }
            envio = {
              tipo: "enviar",
              mudancaId: aviso.mudanca_id,
              para: dono.email,
              nomeDoDono: dono.nome,
              autorNome: linha.autor_nome,
              criadoEm: linha.criado_em,
              fuso: linhaEmpresa.fuso_horario,
              linhas: descreverItens(itens),
            };
          }

          // 6. Reserva: conta a tentativa e segura o aviso pela reserva.
          const reservado = await tx.query<{ tentativas: number }>(
            `UPDATE public.avisos_email
                SET tentativas = tentativas + 1, proxima_em = $2
              WHERE id = $1
              RETURNING tentativas`,
            [aviso.id, new Date(agora.getTime() + RESERVA_MIN * MINUTO_MS)],
          );
          const tentativa = reservado.rows[0]?.tentativas;
          if (tentativa === undefined) {
            return encerrar("mudanca_invalida");
          }
          return { ...envio, avisoId: aviso.id, tentativa };
        },
        { atorId: ATOR_AVISOS },
      );
    },

    async registrarEnviado(empresaId, avisoId, tentativa, agora) {
      const r = await comEmpresa(
        empresaId,
        (tx) =>
          tx.query(
            `UPDATE public.avisos_email
                SET estado = 'enviado', enviado_em = $3, erro = NULL
              WHERE id = $1 AND estado = 'pendente' AND tentativas = $2`,
            [avisoId, tentativa, agora],
          ),
        { atorId: ATOR_AVISOS },
      );
      return r.rowCount === 1;
    },

    async registrarEncerrado(empresaId, avisoId, tentativa, codigo) {
      const r = await comEmpresa(
        empresaId,
        (tx) =>
          tx.query(
            `UPDATE public.avisos_email
                SET estado = 'falhou', erro = $3
              WHERE id = $1 AND estado = 'pendente' AND tentativas = $2`,
            [avisoId, tentativa, codigo],
          ),
        { atorId: ATOR_AVISOS },
      );
      return r.rowCount === 1;
    },

    async registrarFalha(empresaId, avisoId, tentativa, codigo, agora) {
      const espera = esperaDepoisDaFalha(tentativa);
      const r = await comEmpresa(
        empresaId,
        (tx) =>
          espera === null
            ? tx.query(
                `UPDATE public.avisos_email
                    SET estado = 'falhou', erro = $3
                  WHERE id = $1 AND estado = 'pendente' AND tentativas = $2`,
                [avisoId, tentativa, codigo],
              )
            : tx.query(
                `UPDATE public.avisos_email
                    SET proxima_em = $3, erro = $4
                  WHERE id = $1 AND estado = 'pendente' AND tentativas = $2`,
                [avisoId, tentativa, new Date(agora.getTime() + espera * MINUTO_MS), codigo],
              ),
        { atorId: ATOR_AVISOS },
      );
      return r.rowCount === 1;
    },

    async estadoDoAvisoLigada(empresaId) {
      const r = await comEmpresa(empresaId, (tx) =>
        tx.query<{ estado: EstadoDoAviso }>(
          "SELECT estado FROM public.avisos_email WHERE tipo = 'ligada' ORDER BY criado_em, id",
        ),
      );
      return r.rows.map((linha) => linha.estado);
    },

    async estadosPorMudanca(empresaId, mudancaIds) {
      const mapa = new Map<string, EstadoDoAviso[]>();
      if (mudancaIds.length === 0) {
        return mapa;
      }
      const r = await comEmpresa(empresaId, (tx) =>
        tx.query<{ mudanca_id: string; estado: EstadoDoAviso }>(
          "SELECT mudanca_id, estado FROM public.avisos_email WHERE mudanca_id = ANY($1::uuid[])",
          [mudancaIds],
        ),
      );
      for (const linha of r.rows) {
        const lista = mapa.get(linha.mudanca_id) ?? [];
        lista.push(linha.estado);
        mapa.set(linha.mudanca_id, lista);
      }
      return mapa;
    },
  };
}

/** A fila sobre o pool padrão (zapat_app). O pool só nasce na primeira consulta: importar não toca o banco. */
export const avisosEmail: AvisosEmail = criarAvisosEmail({
  comEmpresa: comEmpresaPadrao,
  executor: { query: (texto, valores) => obterPool().query(texto, valores) },
});
