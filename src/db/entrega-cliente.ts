// Entrega ao cliente (PR A de "responda assim sempre", etapa 2): a mensagem fixa que a secretaria
// manda em nome do negócio, escolhida pela janela de 24 h. Saiu de `orcamentos-painel.ts` sem mudar
// o comportamento; o orçamento e as respostas guardadas usam esta mesma função. Só importa tipos de
// `./chaves.ts` e `./com-empresa.ts`, `proximoSeqNaTransacao` e `dominio/*`. Sem log, sem `SELECT *`,
// sem `.message` de erro do banco.

import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { Tom } from "../dominio/secretaria.ts";
import type { CifradorEmpresa } from "./chaves.ts";
import type { Transacao } from "./com-empresa.ts";
import { proximoSeqNaTransacao } from "./secretaria-conversas.ts";

/** A conversa que recebeu a mensagem e o `seq` dela (para gravar a entrega na pergunta ou no orçamento). */
export interface EntregaFeita {
  readonly conversaId: string;
  readonly seq: number;
}

/**
 * A entrega de uma mensagem fixa, na mesma transação de quem chama. Escolhe a conversa de entrega (a
 * da origem se a janela de 24 h ainda está aberta; senão, a mais recente do mesmo telefone e canal com
 * janela aberta; senão, nenhuma) e grava a mensagem com o `seq` certo, pela trava 7302. A mensagem é
 * gravada MESMO com a conversa calada (R8): é ação do dono, e a conversa continua calada. Devolve
 * `null` quando nenhuma conversa tem janela aberta (nada é gravado).
 */
export async function entregarMensagem(
  tx: Transacao,
  empresaId: EmpresaId,
  o: { conversa_id: string; telefone_indice: Buffer },
  montarTexto: (tom: Tom) => string,
  cifrador: CifradorEmpresa,
): Promise<EntregaFeita | null> {
  const { rows: destinos } = await tx.query<{ id: string }>(
    `SELECT c.id
       FROM public.conversas c
      WHERE c.empresa_id = $1 AND c.telefone_indice = $2
        AND c.canal = (SELECT canal FROM public.conversas WHERE empresa_id = $1 AND id = $3)
        AND c.janela_fim > clock_timestamp()
      ORDER BY (c.id = $3) DESC, c.janela_fim DESC, c.id DESC
      LIMIT 1`,
    [empresaId, o.telefone_indice, o.conversa_id],
  );
  const destino = destinos[0]?.id;
  if (destino === undefined) {
    return null;
  }
  const { rows: tons } = await tx.query<{ tom: Tom }>(
    "SELECT tom FROM public.secretaria_config WHERE empresa_id = $1",
    [empresaId],
  );
  const texto = cifrador.cifrar("mensagens.texto", montarTexto(tons[0]?.tom ?? "informal"));
  const seq = await proximoSeqNaTransacao(tx, "mensagens", empresaId, destino);
  await tx.query(
    `INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto)
     VALUES ($1, $2, $3, 'secretaria', $4)`,
    [empresaId, destino, seq, texto],
  );
  return { conversaId: destino, seq };
}
