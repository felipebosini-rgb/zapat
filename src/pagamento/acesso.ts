import type { ChaveDaConexao, CredencialMp, MpConexoes } from "../db/mp-conexoes.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { AmbienteMp } from "../dominio/pagamento.ts";
import { ErroMercadoPago, type ProvedorPagamento } from "./provedor.ts";

/**
 * O acesso à conta do Mercado Pago (fatia B1, PR B, etapa 3a): roda uma chamada com a chave da
 * conexão, e renova a chave uma vez quando o MP responde `sem_acesso` (401). Quem renova é a tarefa
 * `renovar` do laço ou a própria chamada, o que chegar primeiro; o banco decide quem grava (a versão
 * da chave e a reserva da renovação). A rede nunca roda dentro de transação: cada passo é uma ida ao
 * banco e, entre um e outro, a chamada ao MP.
 *
 * Nada aqui grava log: quem chama decide o que registrar, e só com ids e códigos.
 */

/** Campos que o log aceita: ids, contagens e códigos. Nada de chave, referência, valor ou mensagem. */
export type CamposLog = Record<string, string | number | boolean>;

/** O log da camada de pagamento. Recebe só campos de `CamposLog`. */
export interface LogPagamento {
  info(campos: CamposLog, msg: string): void;
  warn(campos: CamposLog, msg: string): void;
  error(campos: CamposLog, msg: string): void;
}

export interface AcessoMp {
  /**
   * Roda `fn` com a chave da conexão. Em `sem_acesso`, renova uma vez e repete uma vez; no máximo
   * 2 chamadas de `fn` e 1 de renovar. Sem chave, ou com a conta parada, lança `sem_acesso` sem
   * chamar o MP.
   */
  comAcesso<T>(
    empresaId: EmpresaId,
    conexaoId: string,
    fn: (acesso: string, conta: { mpUsuario: string; ambiente: AmbienteMp }) => Promise<T>,
    sinal?: AbortSignal,
  ): Promise<T>;
  /**
   * A tarefa `renovar` do laço. Nunca rejeita por erro do MP: o resultado diz o que aconteceu.
   * `recusada` não marca a conta sem acesso (a chave em uso ainda pode valer).
   */
  renovarPelaTarefa(
    empresaId: EmpresaId,
    conexaoId: string,
    sinal?: AbortSignal,
  ): Promise<"renovada" | "adiada" | "recusada" | "nada">;
}

export interface OpcoesAcessoMp {
  readonly conexoes: Pick<
    MpConexoes,
    "chave" | "reservarRenovacao" | "gravarRenovacao" | "falhaRenovacao" | "marcarSemAcesso"
  >;
  readonly provedor: Pick<ProvedorPagamento, "renovar">;
  /**
   * Ambiente da configuração. Chave de outro ambiente não é usada: `sem_acesso` antes de qualquer
   * chamada ao MP, sem renovar e sem marcar a conta.
   */
  readonly ambiente: AmbienteMp;
}

/**
 * Grava a renovação. Se o banco lançar (ele piscou), tenta mais uma vez na hora: a cerca da versão e
 * da reserva torna a segunda tentativa segura. Lançando de novo, o erro sobe.
 */
async function gravarComUmaRepeticao(gravar: () => Promise<boolean>): Promise<boolean> {
  try {
    return await gravar();
  } catch {
    return gravar();
  }
}

/** Erro de acesso: o MP recusou a chave, ou a conta está parada. Não diz mais nada. */
function semAcesso(): ErroMercadoPago {
  return new ErroMercadoPago("sem_acesso");
}

function ehSemAcesso(erro: unknown): boolean {
  return erro instanceof ErroMercadoPago && erro.codigo === "sem_acesso";
}

/** Código fechado do erro do MP; qualquer outra coisa vira `erro_interno`. A mensagem nunca é lida. */
export function codigoDeErro(erro: unknown): string {
  return erro instanceof ErroMercadoPago ? erro.codigo : "erro_interno";
}

function contaDe(chave: ChaveDaConexao): { mpUsuario: string; ambiente: AmbienteMp } {
  return { mpUsuario: chave.mpUsuario, ambiente: chave.ambiente };
}

export function criarAcessoMp({ conexoes, provedor, ambiente }: OpcoesAcessoMp): AcessoMp {
  /** A segunda chamada, depois de uma renovação (ou de uma versão nova): lê a chave de novo. */
  async function repetir<T>(
    empresaId: EmpresaId,
    conexaoId: string,
    fn: (acesso: string, conta: { mpUsuario: string; ambiente: AmbienteMp }) => Promise<T>,
  ): Promise<T> {
    const nova = await conexoes.chave(empresaId, conexaoId);
    if (nova === null || nova.parada || nova.ambiente !== ambiente) {
      throw semAcesso();
    }
    try {
      return await fn(nova.acesso, contaDe(nova));
    } catch (erro) {
      if (ehSemAcesso(erro)) {
        await conexoes.marcarSemAcesso(empresaId, conexaoId, nova.versao);
        throw semAcesso();
      }
      throw erro;
    }
  }

  /** Renova pela chamada que falhou (versão `versao`) e, se gravou, repete `fn` uma vez. */
  async function renovarERepetir<T>(
    empresaId: EmpresaId,
    conexaoId: string,
    versao: number,
    fn: (acesso: string, conta: { mpUsuario: string; ambiente: AmbienteMp }) => Promise<T>,
    sinal: AbortSignal | undefined,
  ): Promise<T> {
    const r = await conexoes.reservarRenovacao(empresaId, conexaoId, versao);
    switch (r.tipo) {
      case "reservada": {
        const reserva = { versao: r.versao, reserva: r.reserva };
        let credencial: CredencialMp;
        try {
          credencial = await provedor.renovar({ renovacao: r.renovacao }, sinal);
        } catch (erro) {
          if (codigoDeErro(erro) === "recusado") {
            await conexoes.falhaRenovacao(empresaId, conexaoId, reserva, "recusada");
            await conexoes.marcarSemAcesso(empresaId, conexaoId, versao);
            throw semAcesso();
          }
          await conexoes.falhaRenovacao(empresaId, conexaoId, reserva, "passageira");
          throw erro;
        }
        const gravou = await gravarComUmaRepeticao(() =>
          conexoes.gravarRenovacao(empresaId, conexaoId, reserva, credencial),
        );
        if (!gravou) {
          await conexoes.falhaRenovacao(empresaId, conexaoId, reserva, "recusada");
          throw semAcesso();
        }
        return repetir(empresaId, conexaoId, fn);
      }
      case "versao_nova":
        return repetir(empresaId, conexaoId, fn);
      case "ocupada":
      case "ainda_nao":
        // Outro processo está renovando, ou a última tentativa falhou há pouco: passageiro.
        throw new ErroMercadoPago("sem_rede");
      case "parada":
      case "sem_chave":
        throw semAcesso();
    }
  }

  return {
    async comAcesso(empresaId, conexaoId, fn, sinal) {
      const chave = await conexoes.chave(empresaId, conexaoId);
      if (chave === null || chave.parada || chave.ambiente !== ambiente) {
        throw semAcesso();
      }
      try {
        return await fn(chave.acesso, contaDe(chave));
      } catch (erro) {
        if (!ehSemAcesso(erro)) {
          throw erro;
        }
        // Renovação já recusada antes: a chave em uso não vale mais, não há o que renovar.
        if (chave.problema === "renovacao_recusada") {
          await conexoes.marcarSemAcesso(empresaId, conexaoId, chave.versao);
          throw semAcesso();
        }
        return renovarERepetir(empresaId, conexaoId, chave.versao, fn, sinal);
      }
    },

    async renovarPelaTarefa(empresaId, conexaoId, sinal) {
      const r = await conexoes.reservarRenovacao(empresaId, conexaoId, null);
      if (r.tipo !== "reservada") {
        return "nada";
      }
      const reserva = { versao: r.versao, reserva: r.reserva };
      let credencial: CredencialMp;
      try {
        credencial = await provedor.renovar({ renovacao: r.renovacao }, sinal);
      } catch (erro) {
        if (codigoDeErro(erro) === "recusado") {
          await conexoes.falhaRenovacao(empresaId, conexaoId, reserva, "recusada");
          return "recusada";
        }
        await conexoes.falhaRenovacao(empresaId, conexaoId, reserva, "passageira");
        return "adiada";
      }
      const gravou = await gravarComUmaRepeticao(() =>
        conexoes.gravarRenovacao(empresaId, conexaoId, reserva, credencial),
      );
      if (!gravou) {
        await conexoes.falhaRenovacao(empresaId, conexaoId, reserva, "recusada");
        return "recusada";
      }
      return "renovada";
    },
  };
}
