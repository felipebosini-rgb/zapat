# Banco de dados: papéis, RLS e armadilhas

Regra R2 (premissas): uma empresa nunca vê nem altera dado de outra. A garantia vive no PostgreSQL (row-level security), além do filtro no código.

## Papéis

| Papel | Para quê | O que pode |
| --- | --- | --- |
| `postgres` (superusuário do container) | Só o bootstrap (`db/bootstrap/01-papeis-e-bancos.sh`) | Criar papéis e bancos. A aplicação nunca usa. |
| `zapat_owner` | Dono dos schemas e das tabelas; roda as migrações | DDL. `NOSUPERUSER NOBYPASSRLS`: também está sujeito à RLS (veja FORCE abaixo). |
| `zapat_app` | Aplicação em execução | Só `USAGE` nos schemas e `GRANT` de DML por tabela. `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`; não é dono de nada nem membro de `zapat_owner`; `idle_in_transaction_session_timeout = 30s`. |

Bancos: `zapat` (real) e `zapat_teste` (testes), ambos de `zapat_owner`. `PUBLIC` não tem acesso a nada: só os dois papéis conectam e ninguém cria objetos em `public` por herança. Por isso `zapat_app` também não cria tabelas temporárias.

As senhas vêm das variáveis `ZAPAT_OWNER_PASSWORD` e `ZAPAT_APP_PASSWORD` (`.env` local, segredos do CI, OCI Vault em produção). Nunca no repositório.

## Como o isolamento funciona

1. `app.empresa_atual()` devolve o UUID de `current_setting('app.empresa_id', true)`. Sem contexto devolve `NULL`; UUID inválido dá erro.
2. `comEmpresa(empresaId, fn)` (em `src/db/com-empresa.ts`) faz `BEGIN`, `SELECT set_config('app.empresa_id', $1, true)` (o `true` limita à transação), roda `fn`, `COMMIT`. Em erro faz `ROLLBACK` e destrói a conexão (`release(true)`) em vez de devolvê-la ao pool. Nunca usa `SET` de sessão.
3. Cada tabela de dado de empresa tem `ENABLE` + `FORCE ROW LEVEL SECURITY` e a política `isolamento_empresa` (`USING` e `WITH CHECK` com `empresa_id = (SELECT app.empresa_atual())`). A tabela `empresas` usa `id` no lugar de `empresa_id`.
4. Fora de `comEmpresa` a aplicação vê 0 linhas e não grava nada.

## Como criar uma tabela nova com RLS

Numa migração (roda como `zapat_owner`):

```sql
-- migrate:up
CREATE TABLE public.servicos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  nome text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

SELECT app.aplicar_rls_empresa('public.servicos');   -- ENABLE + FORCE + política isolamento_empresa

-- Só o DML necessário. Sem DELETE onde a regra proíbe (R10).
GRANT SELECT, INSERT, UPDATE ON public.servicos TO zapat_app;

-- migrate:down
-- Migrações só para frente.
```

Checklist:

- A coluna se chama `empresa_id`, é `NOT NULL` e vem na criação (a função recusa tabela sem ela).
- Nada de `GRANT ... ON ALL TABLES` nem `ALTER DEFAULT PRIVILEGES`: um `GRANT` por tabela, só o que a regra permite.
- Índices começam por `empresa_id` quando a consulta é por empresa.
- O teste de catálogo (`test/catalogo.test.ts`) falha se alguma tabela com `empresa_id` ficar sem `ENABLE` + `FORCE` + política. Não desligue esse teste.
- Teste de isolamento da tabela nova, no mesmo molde de `test/isolamento.test.ts`.

## Criar empresa e migrar dados

`empresas` também tem `FORCE RLS`, com a política `id = empresa_atual()`. Nem o dono insere sem contexto. Para criar uma empresa (testes, implantação), gere o id antes e defina o contexto:

```sql
SELECT uuidv7();                                        -- id
BEGIN;
SELECT set_config('app.empresa_id', '<id>', true);
INSERT INTO public.empresas (id, nome) VALUES ('<id>', 'Salão da Ju');
COMMIT;
```

Migração com dados (backfill, correção) também é filtrada pela RLS: `UPDATE`/`DELETE` sem contexto afetam 0 linhas, em silêncio. Faça por empresa, com `set_config` local a cada uma, ou documente na migração por que um caminho diferente é seguro. Não conceda `BYPASSRLS` ao dono para contornar isso.

## Armadilhas

- **Views.** Sem `security_invoker`, a view avalia permissões e RLS como o dono dela, não como quem consulta. Como nossas políticas dependem do contexto da transação (e `FORCE` sujeita o dono), o isolamento ainda valeria, mas os privilégios da app (por exemplo, sem `DELETE`) deixariam de ser respeitados e uma view criada por superusuário ou papel com `BYPASSRLS` ignoraria tudo. Crie sempre com `WITH (security_invoker = true)` (PostgreSQL 15+).
- **`SECURITY DEFINER`.** A função roda como o dono. Se ele estiver sujeito à RLS (está, por causa do `FORCE`), o resultado depende do contexto; e uma função definer mal escrita pode abrir dado de outra empresa. Evite. Se for inevitável: `SET search_path = pg_catalog`, nomes sempre qualificados, `REVOKE ALL ... FROM PUBLIC`, `GRANT EXECUTE` só a `zapat_app` e teste de isolamento.
- **Chaves estrangeiras não passam pela RLS.** O PostgreSQL verifica a FK ignorando a política: uma linha da empresa A pode referenciar o `id` de uma linha da empresa B e a FK simples aceita. Na fatia 1.3 (agenda) use FKs compostas: `UNIQUE (empresa_id, id)` na tabela pai e `FOREIGN KEY (empresa_id, pai_id) REFERENCES pai (empresa_id, id)` na filha. A FK de `servicos.empresa_id` para `empresas(id)` acima é simples porque `empresas` é a própria raiz do isolamento.
- **Restrições únicas e de exclusão** são verificadas sem RLS: uma `UNIQUE (nome)` global deixa uma empresa descobrir, pelo erro, que a outra tem aquele nome. Sempre inclua `empresa_id` nelas (`UNIQUE (empresa_id, nome)`); o mesmo vale para a restrição de exclusão da agenda (R1).
- **Triggers e funções de dono** executam com as permissões de quem dispara, salvo `SECURITY DEFINER`.
- **Pool.** `set_config(..., false)` ou `SET` de sessão vazam o contexto para o próximo usuário da conexão. Só `comEmpresa`. O pool (`pg`) é importado apenas dentro de `src/db` (regra `noRestrictedImports` do Biome, que também barra `**/db/pool` fora de `src/db`; desligada só em `src/db`, `test` e `vitest.config.ts`).
- **Limite da RLS por contexto.** `app.empresa_id` é uma variável comum que qualquer SQL executado como `zapat_app` pode alterar (`SELECT set_config(...)`). A RLS protege contra consulta sem filtro e contra bug de código, não contra SQL arbitrário: nunca monte SQL por concatenação (use parâmetros `$1`) e nunca execute SQL vindo de usuário ou do LLM.
- **Dump e restauração** feitos por superusuário ignoram RLS; trate backups como dado de todas as empresas.

## Migrações

[dbmate](https://github.com/amacneil/dbmate) (pacote npm `dbmate`), SQL puro em `db/migracoes/`, só para frente (o bloco `-- migrate:down` existe vazio porque o dbmate o exige). Cada arquivo roda numa transação. Comando: `pnpm db:migrate` (usa `DATABASE_URL_OWNER`). Em produção só por implantação versionada, nunca à mão (premissas, seção 5).
