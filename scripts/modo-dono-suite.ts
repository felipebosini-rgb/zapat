/**
 * Suíte de conversas reais do Modo Dono (fatia 2.1b, PR C): roda os 40 roteiros do dono (26 da 2.1b, 8
 * da entrevista guiada, 2.1c-2 PR C, 4 das respostas guardadas e 2 do pagamento) contra a API da Anthropic, com o banco de testes, e imprime o
 * relatório. Custa dinheiro de verdade e NUNCA roda no CI. Sem `ANTHROPIC_API_KEY` a suíte é pulada e o
 * código de saída é 0.
 *
 * Uso: `pnpm modo-dono:suite [--modo ...] [--roteiro ...] [--repeticoes N] [--esforco ...] [--saida arquivo.md]`
 * (veja `--ajuda`). A chave nunca é impressa; o relatório e a tela nunca levam texto de conversa.
 */
import { randomBytes } from "node:crypto";

const FRASE_SEM_CHAVE = "Suíte pulada: ANTHROPIC_API_KEY não definida.";

async function main(): Promise<number> {
  // Sem chave não se toca em banco nenhum nem se confere argumento: a suíte só pula (exceto a ajuda).
  const chave = process.env.ANTHROPIC_API_KEY?.trim();
  if (!chave && !process.argv.includes("--ajuda")) {
    process.stdout.write(`${FRASE_SEM_CHAVE}\n`);
    return 0;
  }

  const { AJUDA_DONO, lerArgumentosDono } = await import("../suite/dono/argumentos-dono.ts");
  const { ErroDeArgumento } = await import("../suite/argumentos.ts");
  let args: ReturnType<typeof lerArgumentosDono>;
  try {
    args = lerArgumentosDono(process.argv.slice(2));
  } catch (erro) {
    if (erro instanceof ErroDeArgumento) {
      process.stderr.write(`${erro.message}\n`);
      return 2;
    }
    throw erro;
  }
  if (args.ajuda || !chave) {
    process.stdout.write(`${AJUDA_DONO}\n`);
    return 0;
  }

  const { conferirBancoDeTestes, ErroDoBancoDaSuite, prepararBancoDaSuite } = await import(
    "../suite/banco.ts"
  );
  let banco: string;
  try {
    banco = conferirBancoDeTestes(process.env);
  } catch (erro) {
    if (erro instanceof ErroDoBancoDaSuite) {
      process.stderr.write(`${erro.message}\n`);
      return 2;
    }
    throw erro;
  }
  // Cópia de antes da troca: a trava do preparo compara as URLs de teste com as de verdade.
  const envOriginal = { ...process.env };
  // Tudo o que a aplicação lê (pool, cofre) passa a apontar para o banco de testes.
  process.env.DATABASE_URL_APP = process.env.DATABASE_URL_APP_TESTE ?? "";
  process.env.DATABASE_URL_OWNER = process.env.DATABASE_URL_OWNER_TESTE ?? "";
  // O banco é zerado a cada rodada: uma chave mestra nova por rodada basta.
  process.env.CHAVE_MESTRA ||= randomBytes(32).toString("base64");

  process.stdout.write(`Preparando o banco de testes "${banco}" (zerado e migrado do zero)...\n`);
  await prepararBancoDaSuite(envOriginal);

  const { criarModeloAnthropic } = await import("../src/secretaria/modelo-anthropic.ts");
  const { abrirAmbiente, fecharAmbiente } = await import("../test/ajudantes/agenda.ts");
  const { secretariaDe } = await import("../test/ajudantes/secretaria.ts");
  const { rodarSuiteDono, variantesDono } = await import("../suite/dono/rodar-dono.ts");

  const variantes = variantesDono(args).length;
  process.stdout.write(
    `${variantes * args.repeticoes * args.roteiros.length} conversa(s) reais: ${variantes} variante(s) x ${args.repeticoes} repetição(ões) x ${args.roteiros.length} roteiro(s).\n`,
  );

  const { texto } = await rodarSuiteDono(args, {
    abrirAmbiente: async () => {
      const a = await abrirAmbiente(4);
      return { a, s: secretariaDe(a), fechar: () => fecharAmbiente(a) };
    },
    modelo: criarModeloAnthropic({ chave }),
    banco,
    aoTerminar: (e, feitas, de) => {
      const falhas = e.aprovado ? "" : `  ${e.falhas.join("; ")}`;
      process.stdout.write(
        `[${feitas}/${de}] ${e.aprovado ? "ok   " : "FALHA"} ${e.roteiro}${falhas}\n`,
      );
    },
  });
  process.stdout.write(`\n${texto}`);
  if (args.saida !== null) {
    process.stdout.write(`Relatório em Markdown: ${args.saida}\n`);
  }
  return 0;
}

main().then(
  (codigo) => {
    process.exitCode = codigo;
    // O pool do cofre (src/db/pool) pode manter o processo vivo.
    setTimeout(() => process.exit(codigo), 200).unref();
  },
  (erro: unknown) => {
    // Só o nome do erro: a mensagem poderia levar texto da conversa.
    process.stderr.write(
      `A suíte falhou: ${erro instanceof Error ? erro.name : "erro desconhecido"}\n`,
    );
    process.exit(1);
  },
);
