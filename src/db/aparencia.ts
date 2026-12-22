import { lerCor, lerEstilo, TEMA_PADRAO, type Tema } from "../dominio/aparencia.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { comEmpresa } from "./com-empresa.ts";

/**
 * Aparência da empresa (estilo e cor), sempre dentro de `comEmpresa`: a RLS só deixa ler e gravar a
 * própria empresa. Null = a empresa não existe (o chamador decide o visual seguro).
 *
 * Um valor gravado que não passe em `lerEstilo`/`lerCor` vira o padrão (Firme sem cor). O CHECK do
 * banco já recusa esses valores; a volta ao padrão é só a rede de segurança para nunca gerar CSS torto.
 */
export async function lerTema(empresaId: EmpresaId): Promise<Tema | null> {
  return (await lerAparencia(empresaId))?.tema ?? null;
}

/**
 * Aparência e nome do negócio numa só leitura (o painel usa o nome no cabeçalho, A1 PR B). Null = a
 * empresa não existe.
 */
export async function lerAparencia(
  empresaId: EmpresaId,
): Promise<{ readonly tema: Tema; readonly nome: string } | null> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ estilo: string; cor: string | null; nome: string }>(
      "SELECT estilo, cor_principal AS cor, nome FROM public.empresas WHERE id = $1",
      [empresaId],
    );
    const linha = rows[0];
    if (linha === undefined) {
      return null;
    }
    const estilo = lerEstilo(linha.estilo);
    const cor = linha.cor === null ? null : lerCor(linha.cor);
    if (estilo === null || (linha.cor !== null && cor === null)) {
      return { tema: TEMA_PADRAO, nome: linha.nome };
    }
    return { tema: { estilo, cor }, nome: linha.nome };
  });
}

/**
 * Aparência de uma empresa, com o padrão quando ela não existe. Fica aqui (e não em `web/guardas.ts`)
 * para a rota pública do link alcançar só o banco de temas: o teste de fronteira do link proíbe a sessão.
 */
export async function temaDaEmpresa(empresaId: EmpresaId): Promise<Tema> {
  return (await lerTema(empresaId)) ?? TEMA_PADRAO;
}

/** Grava estilo e cor (cor nula = cor padrão do estilo). Entradas já validadas por quem chama. */
export async function salvarTema(
  empresaId: EmpresaId,
  atorId: ContaId,
  tema: Tema,
): Promise<"ok" | "inexistente"> {
  return comEmpresa(
    empresaId,
    async (tx) => {
      const { rowCount } = await tx.query(
        "UPDATE public.empresas SET estilo = $1, cor_principal = $2 WHERE id = $3",
        [tema.estilo, tema.cor, empresaId],
      );
      return rowCount === 0 ? ("inexistente" as const) : ("ok" as const);
    },
    { atorId },
  );
}
