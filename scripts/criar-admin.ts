/**
 * Cria a conta de administrador Axiordos (papel `admin_axiordos`, sem empresa).
 *
 * Uso: `pnpm admin:criar`. Conecta como `zapat_owner` (DATABASE_URL_OWNER), pede e-mail, nome e
 * senha (a senha não aparece na tela) e grava só o hash Argon2id. Nunca roda em migração e nunca
 * recebe a senha por argumento ou variável de ambiente (apareceria no histórico e na lista de
 * processos). Sem terminal (entrada redirecionada), lê três linhas: e-mail, nome e senha.
 */
import pg from "pg";
import { normalizarEmail, parseEmail } from "../src/dominio/email.ts";
import { validarSenha } from "../src/dominio/senha.ts";
import { hashSenha } from "../src/seguranca/senha-hash.ts";

class Cancelado extends Error {}

/** Leitor de linhas: com terminal lê tecla a tecla (e oculta a senha); sem terminal lê as linhas da entrada. */
function criarLeitor(): {
  perguntar(texto: string, oculto: boolean): Promise<string>;
  fechar(): void;
} {
  const entrada = process.stdin;
  if (!entrada.isTTY) {
    let lido: Promise<string[]> | undefined;
    const linhas = (): Promise<string[]> => {
      lido ??= (async () => {
        let tudo = "";
        for await (const pedaco of entrada) {
          tudo += String(pedaco);
        }
        return tudo.split(/\r?\n/);
      })();
      return lido;
    };
    return {
      async perguntar(texto) {
        process.stdout.write(texto);
        const todas = await linhas();
        const linha = todas.shift();
        process.stdout.write("\n");
        if (linha === undefined) {
          throw new Cancelado("A entrada acabou antes de todas as respostas.");
        }
        return linha;
      },
      fechar() {},
    };
  }

  entrada.setRawMode(true);
  entrada.resume();
  entrada.setEncoding("utf8");
  return {
    perguntar(texto, oculto) {
      process.stdout.write(texto);
      return new Promise<string>((resolver, rejeitar) => {
        let digitado = "";
        const aoReceber = (dados: string): void => {
          for (const c of dados) {
            if (c === "\r" || c === "\n") {
              entrada.off("data", aoReceber);
              process.stdout.write("\n");
              resolver(digitado);
              return;
            }
            if (c === "\u0003") {
              entrada.off("data", aoReceber);
              process.stdout.write("\n");
              rejeitar(new Cancelado("Cancelado."));
              return;
            }
            if (c === "\u007f" || c === "\b") {
              digitado = Array.from(digitado).slice(0, -1).join("");
            } else if (c >= " ") {
              digitado += c;
              if (!oculto) {
                process.stdout.write(c);
              }
            }
          }
        };
        entrada.on("data", aoReceber);
      });
    },
    fechar() {
      entrada.setRawMode(false);
      entrada.pause();
    },
  };
}

async function principal(): Promise<number> {
  const url = process.env.DATABASE_URL_OWNER?.trim();
  if (!url) {
    process.stderr.write("DATABASE_URL_OWNER não definida (veja o .env.example).\n");
    return 1;
  }

  const leitor = criarLeitor();
  let email: string;
  let nome: string;
  let hash: string;
  try {
    const bruto = await leitor.perguntar("E-mail do administrador: ", false);
    const analisado = parseEmail(bruto);
    if (analisado === null) {
      process.stderr.write("Este e-mail não parece certo.\n");
      return 1;
    }
    email = analisado;

    nome = (await leitor.perguntar("Nome: ", false)).trim();
    if (nome === "" || nome.length > 200) {
      process.stderr.write("Informe um nome de até 200 letras.\n");
      return 1;
    }

    const senha = await leitor.perguntar("Senha (não aparece na tela): ", true);
    const validada = validarSenha(senha);
    if (!validada.ok) {
      process.stderr.write(`${validada.mensagem}\n`);
      return 1;
    }
    const repetida = await leitor.perguntar("Repita a senha: ", true);
    if (repetida.normalize("NFKC") !== validada.senha) {
      process.stderr.write("As duas senhas não são iguais.\n");
      return 1;
    }
    hash = await hashSenha(validada.senha);
  } catch (erro) {
    if (erro instanceof Cancelado) {
      process.stderr.write(`${erro.message}\n`);
      return 1;
    }
    throw erro;
  } finally {
    leitor.fechar();
  }

  const cliente = new pg.Client({ connectionString: url });
  await cliente.connect();
  try {
    await cliente.query("BEGIN");
    const { rows } = await cliente.query<{ id: string }>(
      `INSERT INTO plataforma.contas (email, nome, papel, senha_hash, senha_alterada_em)
       VALUES ($1, $2, 'admin_axiordos', $3, now()) RETURNING id`,
      [normalizarEmail(email), nome, hash],
    );
    await cliente.query(
      "INSERT INTO plataforma.eventos_acesso (tipo, conta_id, detalhe) VALUES ('admin_criado', $1, '{}'::jsonb)",
      [rows[0]?.id],
    );
    await cliente.query("COMMIT");
  } catch (erro) {
    await cliente.query("ROLLBACK").catch(() => {});
    const codigo = (erro as { code?: string; constraint?: string }).code;
    if (codigo === "23505") {
      process.stderr.write("Já existe uma conta com este e-mail.\n");
      return 1;
    }
    throw erro;
  } finally {
    await cliente.end();
  }

  process.stdout.write(`Administrador criado: ${email}\nAgora entre em /entrar.\n`);
  return 0;
}

process.exitCode = await principal();
