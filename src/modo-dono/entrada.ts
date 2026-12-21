/**
 * A entrada que separa dono de cliente ANTES do modelo (R16, plano 2 e 6). Recebe a mensagem do
 * canal, pergunta ao banco quem é o remetente naquela empresa (`perfilDoRemetente`: telefone
 * pessoal autorizado de uma conta `dono` ativa) e escolhe o cérebro:
 *
 *  - dono comprovado: vai para o laço do dono, com a CONTA achada no banco (nunca o texto);
 *  - qualquer outro resultado (desconhecido, funcionário, dono de outra empresa, conta inativa,
 *    telefone de teste, erro de leitura, "sou o dono" no texto): vai para a secretária de clientes,
 *    sem mudança, com as ferramentas e o prompt de cliente. Nada do dono chega a ela.
 *
 * A empresa é a do número de destino (ou da sessão), nunca do texto nem do modelo. O texto da
 * mensagem não é lido aqui: a decisão é só do número. Nesta fatia a entrada é usada pelos testes (o
 * WhatsApp liga na 1.4); a tela do simulador chama o laço do dono direto, com a conta da sessão.
 */
import { type Cofre, obterCofre } from "../db/chaves.ts";
import type { ModoDonoTelefones } from "../db/modo-dono-telefones.ts";
import { canalCombinaComTelefone } from "../dominio/secretaria.ts";
import { normalizarTelefone } from "../dominio/telefone.ts";
import type {
  LogSecretaria,
  MensagemRecebida,
  ResultadoReceber,
  Secretaria,
} from "../secretaria/canal.ts";
import type { LacoDono, ResultadoReceberDono } from "./laco-dono.ts";

/** Quem tratou a mensagem e o que respondeu. */
export type ResultadoDaEntrada =
  | { readonly origem: "cliente"; readonly resultado: ResultadoReceber }
  | { readonly origem: "dono"; readonly resultado: ResultadoReceberDono };

export interface EntradaDoCanal {
  receber(m: MensagemRecebida): Promise<ResultadoDaEntrada>;
}

export interface OpcoesEntrada {
  readonly telefones: Pick<ModoDonoTelefones, "perfilDoRemetente">;
  /** A secretária de clientes (sem mudança). */
  readonly secretaria: Pick<Secretaria, "receber">;
  readonly dono: LacoDono;
  /** O cofre da aplicação (só para o índice cego do telefone pessoal). */
  readonly cofre?: Cofre;
  readonly log?: LogSecretaria;
}

export function criarEntrada(o: OpcoesEntrada): EntradaDoCanal {
  return {
    async receber(m) {
      const comoCliente = async (): Promise<ResultadoDaEntrada> => ({
        origem: "cliente",
        resultado: await o.secretaria.receber(m),
      });

      // O telefone é o único critério. Número que não combina com o canal (o telefone de teste
      // só vale no simulador, e o simulador só aceita telefone de teste) nunca é de dono.
      const e164 = typeof m.telefone === "string" ? normalizarTelefone(m.telefone) : null;
      if (e164 === null || !canalCombinaComTelefone(m.canal, e164)) {
        return comoCliente();
      }
      // `perfilDoRemetente` nunca lança (qualquer falha é "cliente"); o try é só rede de segurança.
      let perfil: Awaited<ReturnType<ModoDonoTelefones["perfilDoRemetente"]>>;
      try {
        perfil = await o.telefones.perfilDoRemetente(m.empresaId, m.telefone);
      } catch (erro) {
        o.log?.error(
          { empresaId: m.empresaId, tipo: erro instanceof Error ? erro.name : "desconhecido" },
          "perfil do remetente falhou; tratado como cliente",
        );
        return comoCliente();
      }
      if (perfil.perfil !== "dono") {
        return comoCliente();
      }
      // O dono não manda foto nesta fatia (só texto).
      if (m.foto !== undefined) {
        return { origem: "dono", resultado: { situacao: "recusada", motivo: "dado_invalido" } };
      }
      const indice = (await (o.cofre ?? obterCofre()).daEmpresa(m.empresaId)).indiceTelefone(e164);
      return {
        origem: "dono",
        resultado: await o.dono.receber({
          empresaId: m.empresaId,
          contaId: perfil.contaId,
          canal: m.canal,
          texto: m.texto,
          ...(m.idExterno === undefined ? {} : { idExterno: m.idExterno }),
          telefoneIndice: indice,
        }),
      };
    },
  };
}
