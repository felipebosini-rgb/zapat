import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type {
  Canal,
  Desfecho,
  EstadoConversa,
  MotivoDono,
  MotivoSubida,
  TipoAviso,
} from "../dominio/secretaria.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { ErroCifra } from "../seguranca/cifra.ts";
import { type Cofre, obterCofre } from "./chaves.ts";
import { ErroEmpresaInexistente } from "./clientes.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";

/**
 * Leituras do painel da secretária (fatia 1.5a, PR C): avisos ao dono, contagem para o início do
 * painel, conversas recentes com custo (administrador), telefone da conversa de teste e quais
 * agendamentos vieram do simulador. Só leitura, mais a resolução do aviso de cota (o aviso de
 * "precisa do dono" é resolvido por `liberarConversa`, em `secretaria-conversas.ts`).
 *
 * O resumo do aviso e o telefone da conversa vão cifrados no banco (padrão da 1.3c): o cofre é
 * obtido ANTES de `comEmpresa` e a leitura é decifrada FORA da transação. Dado que não decifra é
 * erro fechado (`ErroSecretariaPainel("dado_ilegivel")`), nunca texto parcial. Nenhum erro leva
 * texto de conversa.
 */

export class ErroSecretariaPainel extends Error {
  readonly codigo: "dado_ilegivel" | "erro_interno";
  constructor(codigo: "dado_ilegivel" | "erro_interno", opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroSecretariaPainel";
    this.codigo = codigo;
  }
}

export interface AvisoPendente {
  readonly id: string;
  readonly tipo: TipoAviso;
  readonly motivo: MotivoDono | null;
  /** O resumo que a secretária escreveu em `chamar_dono` (decifrado). Texto livre: sempre escapar. */
  readonly resumo: string | null;
  readonly criadoEm: Date;
  readonly conversaId: string | null;
  readonly canal: Canal | null;
  /** Telefone E.164 da conversa de WhatsApp (decifrado); `null` no simulador e nos avisos de cota. */
  readonly telefone: string | null;
  /** Primeiro dia do mês do aviso de cota, "AAAA-MM-DD". */
  readonly referenciaMes: string | null;
}

export interface ContagemDeAvisos {
  /** Conversas esperando o dono (R8), de simulador ou de WhatsApp. */
  readonly precisaDoDono: number;
  /** O aviso de cota mais grave do mês corrente que ainda não foi resolvido. */
  readonly cota: "cota_80" | "cota_100" | null;
}

export interface AvisoPorId {
  readonly id: string;
  readonly tipo: TipoAviso;
  readonly conversaId: string | null;
  readonly resolvido: boolean;
}

export interface ConversaRecente {
  readonly id: string;
  readonly canal: Canal;
  readonly teste: boolean;
  readonly abertaEm: Date;
  readonly estado: EstadoConversa;
  readonly modeloAtual: string;
  readonly motivoSubida: MotivoSubida | null;
  readonly mensagensCliente: number;
  /** Microcentavo de real (milionésimo de centavo), inteiro (R13). */
  readonly custoMicrocentavos: bigint;
  readonly desfecho: Desfecho | null;
  readonly excedente: boolean;
}

export interface SecretariaPainel {
  /** Avisos ainda não resolvidos, do mais novo para o mais antigo. */
  avisosPendentes(empresaId: EmpresaId): Promise<AvisoPendente[]>;
  contarAvisos(empresaId: EmpresaId): Promise<ContagemDeAvisos>;
  /** Um aviso da empresa (RLS), ou `null`. */
  avisoPorId(empresaId: EmpresaId, avisoId: string): Promise<AvisoPorId | null>;
  /**
   * Resolve o aviso de cota (o de "precisa do dono" é resolvido por `liberarConversa`). `true` se
   * resolveu agora. Ator: a conta da sessão (auditoria).
   */
  resolverAvisoDeCota(empresaId: EmpresaId, avisoId: string, contaId: ContaId): Promise<boolean>;
  /** O telefone (E.164) da conversa, decifrado. `null` se a conversa não existe nesta empresa. */
  telefoneDaConversa(empresaId: EmpresaId, conversaId: string): Promise<string | null>;
  /** Dos ids dados, os agendamentos que nasceram numa conversa de teste (simulador). */
  agendamentosDeTeste(empresaId: EmpresaId, ids: readonly string[]): Promise<Set<string>>;
  /** As conversas mais recentes (todos os canais), com custo e desfecho. Só para o administrador. */
  conversasRecentes(empresaId: EmpresaId, limite?: number): Promise<ConversaRecente[]>;
}

export interface OpcoesSecretariaPainel {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

export function criarSecretariaPainel({
  comEmpresa,
  cofre,
}: OpcoesSecretariaPainel): SecretariaPainel {
  async function cifradorDaEmpresa(empresaId: EmpresaId) {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroSecretariaPainel("erro_interno", { cause: erro });
    }
  }

  async function naEmpresa<T>(
    empresaId: EmpresaId,
    fn: Parameters<ComEmpresa>[1],
    atorId?: ContaId,
  ): Promise<T> {
    try {
      return (await comEmpresa(empresaId, fn, atorId === undefined ? {} : { atorId })) as T;
    } catch (erro) {
      if (erro instanceof ErroSecretariaPainel) {
        throw erro;
      }
      throw new ErroSecretariaPainel("erro_interno", { cause: erro });
    }
  }

  function decifrar(
    cifrador: NonNullable<Awaited<ReturnType<typeof cifradorDaEmpresa>>>,
    campo: "avisos_dono.resumo" | "conversas.telefone",
    valor: Buffer,
  ): string {
    try {
      return cifrador.decifrar(campo, valor);
    } catch (erro) {
      if (erro instanceof ErroCifra) {
        throw new ErroSecretariaPainel("dado_ilegivel", { cause: erro });
      }
      throw erro;
    }
  }

  /** Dado ilegível num item não derruba a lista: o item mostra o texto no lugar. */
  function decifrarOuTexto(
    cifrador: NonNullable<Awaited<ReturnType<typeof cifradorDaEmpresa>>>,
    campo: "avisos_dono.resumo" | "conversas.telefone",
    valor: Buffer,
    texto: string,
  ): string {
    try {
      return decifrar(cifrador, campo, valor);
    } catch (erro) {
      if (erro instanceof ErroSecretariaPainel) {
        return texto;
      }
      throw erro;
    }
  }

  return {
    async avisosPendentes(empresaId) {
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return [];
      }
      const linhas = await naEmpresa<
        Array<{
          id: string;
          tipo: TipoAviso;
          motivo: MotivoDono | null;
          resumo: Buffer | null;
          criado_em: Date;
          conversa_id: string | null;
          canal: Canal | null;
          telefone: Buffer | null;
          referencia_mes: string | null;
        }>
      >(empresaId, async (tx) => {
        const { rows } = await tx.query(
          `SELECT a.id, a.tipo, a.motivo, a.resumo, a.criado_em, a.conversa_id,
                  c.canal, CASE WHEN c.teste THEN NULL ELSE c.telefone END AS telefone,
                  to_char(a.referencia_mes, 'YYYY-MM-DD') AS referencia_mes
             FROM public.avisos_dono a
             LEFT JOIN public.conversas c
                    ON c.empresa_id = a.empresa_id AND c.id = a.conversa_id
            WHERE a.empresa_id = $1 AND a.resolvido_em IS NULL AND a.tipo <> 'orcamento'
            ORDER BY a.criado_em DESC, a.id DESC`,
          [empresaId],
        );
        return rows;
      });
      return linhas.map((l) => ({
        id: l.id,
        tipo: l.tipo,
        motivo: l.motivo,
        resumo:
          l.resumo === null
            ? null
            : decifrarOuTexto(cifrador, "avisos_dono.resumo", l.resumo, "resumo indisponível"),
        criadoEm: l.criado_em,
        conversaId: l.conversa_id,
        canal: l.canal,
        telefone:
          l.telefone === null
            ? null
            : decifrarOuTexto(cifrador, "conversas.telefone", l.telefone, "telefone indisponível"),
        referenciaMes: l.referencia_mes,
      }));
    },

    async contarAvisos(empresaId) {
      return naEmpresa<ContagemDeAvisos>(empresaId, async (tx) => {
        const { rows } = await tx.query<{
          precisa: number;
          cota_100: number;
          cota_80: number;
        }>(
          `SELECT (SELECT count(*)::int FROM public.avisos_dono
                    WHERE empresa_id = $1 AND tipo = 'precisa_do_dono' AND resolvido_em IS NULL)
                    AS precisa,
                  (SELECT count(*)::int FROM public.avisos_dono a, public.empresas e
                    WHERE a.empresa_id = $1 AND e.id = a.empresa_id AND a.tipo = 'cota_100'
                      AND a.resolvido_em IS NULL
                      AND a.referencia_mes = date_trunc('month',
                            clock_timestamp() AT TIME ZONE e.fuso_horario)::date) AS cota_100,
                  (SELECT count(*)::int FROM public.avisos_dono a, public.empresas e
                    WHERE a.empresa_id = $1 AND e.id = a.empresa_id AND a.tipo = 'cota_80'
                      AND a.resolvido_em IS NULL
                      AND a.referencia_mes = date_trunc('month',
                            clock_timestamp() AT TIME ZONE e.fuso_horario)::date) AS cota_80`,
          [empresaId],
        );
        const l = rows[0];
        return {
          precisaDoDono: l?.precisa ?? 0,
          cota: (l?.cota_100 ?? 0) > 0 ? "cota_100" : (l?.cota_80 ?? 0) > 0 ? "cota_80" : null,
        };
      });
    },

    async avisoPorId(empresaId, avisoIdBruto) {
      const avisoId = lerUuid(avisoIdBruto);
      if (avisoId === null) {
        return null;
      }
      return naEmpresa<AvisoPorId | null>(empresaId, async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          tipo: TipoAviso;
          conversa_id: string | null;
          resolvido: boolean;
        }>(
          `SELECT id, tipo, conversa_id, (resolvido_em IS NOT NULL) AS resolvido
             FROM public.avisos_dono WHERE empresa_id = $1 AND id = $2`,
          [empresaId, avisoId],
        );
        const l = rows[0];
        return l === undefined
          ? null
          : { id: l.id, tipo: l.tipo, conversaId: l.conversa_id, resolvido: l.resolvido };
      });
    },

    async resolverAvisoDeCota(empresaId, avisoIdBruto, contaId) {
      const avisoId = lerUuid(avisoIdBruto);
      if (avisoId === null) {
        return false;
      }
      return naEmpresa<boolean>(
        empresaId,
        async (tx) => {
          const { rowCount } = await tx.query(
            `UPDATE public.avisos_dono
                SET resolvido_em = clock_timestamp(), resolvido_por = $3
              WHERE empresa_id = $1 AND id = $2 AND tipo IN ('cota_80', 'cota_100')
                AND resolvido_em IS NULL`,
            [empresaId, avisoId, contaId],
          );
          return (rowCount ?? 0) > 0;
        },
        contaId,
      );
    },

    async telefoneDaConversa(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return null;
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return null;
      }
      const valor = await naEmpresa<Buffer | null>(empresaId, async (tx) => {
        const { rows } = await tx.query<{ telefone: Buffer }>(
          "SELECT telefone FROM public.conversas WHERE empresa_id = $1 AND id = $2",
          [empresaId, conversaId],
        );
        return rows[0]?.telefone ?? null;
      });
      return valor === null ? null : decifrar(cifrador, "conversas.telefone", valor);
    },

    async agendamentosDeTeste(empresaId, ids) {
      const validos = ids.flatMap((i) => {
        const u = lerUuid(i);
        return u === null ? [] : [u];
      });
      if (validos.length === 0) {
        return new Set();
      }
      const achados = await naEmpresa<string[]>(empresaId, async (tx) => {
        // Sobe a cadeia de remarcações (remarcado_de_id) até achar um agendamento que nasceu de
        // uma proposta confirmada numa conversa de teste.
        const { rows } = await tx.query<{ raiz: string }>(
          `WITH RECURSIVE cadeia(raiz, id) AS (
             SELECT a.id, a.id FROM public.agendamentos a
              WHERE a.empresa_id = $1 AND a.id = ANY($2::uuid[])
             UNION
             SELECT c.raiz, a.remarcado_de_id FROM cadeia c
               JOIN public.agendamentos a ON a.empresa_id = $1 AND a.id = c.id
              WHERE a.remarcado_de_id IS NOT NULL)
           SELECT DISTINCT c.raiz
             FROM cadeia c
             JOIN public.propostas_agendamento p
                  ON p.empresa_id = $1 AND p.agendamento_id = c.id AND p.estado = 'confirmada'
             JOIN public.conversas v
                  ON v.empresa_id = $1 AND v.id = p.conversa_id AND v.teste`,
          [empresaId, validos],
        );
        return rows.map((r) => r.raiz);
      });
      return new Set(achados);
    },

    async conversasRecentes(empresaId, limite = 50) {
      const n = Number.isInteger(limite) ? Math.min(Math.max(limite, 1), 100) : 50;
      const linhas = await naEmpresa<
        Array<{
          id: string;
          canal: Canal;
          teste: boolean;
          aberta_em: Date;
          estado: EstadoConversa;
          modelo_atual: string;
          motivo_subida: MotivoSubida | null;
          mensagens_cliente: number;
          custo_microcentavos: string;
          desfecho: Desfecho | null;
          excedente: boolean;
        }>
      >(empresaId, async (tx) => {
        const { rows } = await tx.query(
          `SELECT id, canal, teste, aberta_em, estado, modelo_atual, motivo_subida,
                  mensagens_cliente, custo_microcentavos::text AS custo_microcentavos, desfecho,
                  excedente
             FROM public.conversas WHERE empresa_id = $1
            ORDER BY aberta_em DESC, id DESC LIMIT $2`,
          [empresaId, n],
        );
        return rows;
      });
      return linhas.map((l) => ({
        id: l.id,
        canal: l.canal,
        teste: l.teste,
        abertaEm: l.aberta_em,
        estado: l.estado,
        modeloAtual: l.modelo_atual,
        motivoSubida: l.motivo_subida,
        mensagensCliente: l.mensagens_cliente,
        custoMicrocentavos: BigInt(l.custo_microcentavos),
        desfecho: l.desfecho,
        excedente: l.excedente,
      }));
    },
  };
}

const padrao = (): SecretariaPainel =>
  criarSecretariaPainel({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

export const avisosPendentes: SecretariaPainel["avisosPendentes"] = (empresaId) =>
  padrao().avisosPendentes(empresaId);
export const contarAvisos: SecretariaPainel["contarAvisos"] = (empresaId) =>
  padrao().contarAvisos(empresaId);
export const avisoPorId: SecretariaPainel["avisoPorId"] = (empresaId, avisoId) =>
  padrao().avisoPorId(empresaId, avisoId);
export const resolverAvisoDeCota: SecretariaPainel["resolverAvisoDeCota"] = (
  empresaId,
  avisoId,
  contaId,
) => padrao().resolverAvisoDeCota(empresaId, avisoId, contaId);
export const telefoneDaConversa: SecretariaPainel["telefoneDaConversa"] = (empresaId, conversaId) =>
  padrao().telefoneDaConversa(empresaId, conversaId);
export const agendamentosDeTeste: SecretariaPainel["agendamentosDeTeste"] = (empresaId, ids) =>
  padrao().agendamentosDeTeste(empresaId, ids);
export const conversasRecentes: SecretariaPainel["conversasRecentes"] = (empresaId, limite) =>
  padrao().conversasRecentes(empresaId, limite);
