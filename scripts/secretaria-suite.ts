/**
 * Suíte de conversas reais da secretária (plano 13): roda os roteiros contra a API da Anthropic, com
 * o banco de testes, e imprime o relatório. Custa dinheiro de verdade e NUNCA roda no CI. O conjunto
 * `padrao` são os 22 roteiros de sempre; `--conjunto orcamentos` roda os 8 da fatia de orçamentos e
 * `--conjunto respostas` os 4 da fatia de respostas; `--conjunto todos` os 34.
 *
 * Uso: `pnpm secretaria:suite [--conjunto ...] [--modo ...] [--roteiro ...] [--saida arquivo.md]
 * [--esforco ...] [--aviso ...]` (veja `--ajuda`). Sem `ANTHROPIC_API_KEY` a suíte é pulada e o código de saída é 0.
 * A chave nunca é impressa; o relatório e a tela nunca levam texto de cliente nem resposta inteira da
 * secretária (só um trecho curto, de exemplo, de cada padrão de frase barrado pela guarda).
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

  const { AJUDA, ErroDeArgumento, lerArgumentos } = await import("../suite/argumentos.ts");
  let args: ReturnType<typeof lerArgumentos>;
  try {
    args = lerArgumentos(process.argv.slice(2));
  } catch (erro) {
    if (erro instanceof ErroDeArgumento) {
      process.stderr.write(`${erro.message}\n`);
      return 2;
    }
    throw erro;
  }
  if (args.ajuda || !chave) {
    process.stdout.write(`${AJUDA}\n`);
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
  // Cópia de antes da troca: a trava do preparo compara as URLs de teste com as de verdade, e depois
  // da troca abaixo elas seriam iguais (a suíte recusava rodar).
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
  const { linhaDeProgresso, rodarSuite } = await import("../suite/rodar.ts");
  const { variantesDe } = await import("../suite/argumentos.ts");

  const total = variantesDe(args).length * args.roteiros.length;
  process.stdout.write(
    `${total} conversa(s) reais: ${variantesDe(args).length} variante(s) x ${args.roteiros.length} roteiro(s) (conjunto ${args.conjunto}).\n`,
  );

  const { texto } = await rodarSuite(args, {
    abrirAmbiente: async () => {
      const a = await abrirAmbiente(4);
      return { a, s: secretariaDe(a), fechar: () => fecharAmbiente(a) };
    },
    modelo: criarModeloAnthropic({ chave }),
    banco,
    aoTerminar: (e, feitas, de) => {
      process.stdout.write(`${linhaDeProgresso(e, feitas, de)}\n`);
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
