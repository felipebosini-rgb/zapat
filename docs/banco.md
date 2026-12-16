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
2. `comEmpresa(empresaId, fn, { atorId })` (em `src/db/com-empresa.ts`) faz `BEGIN`, `SELECT set_config('app.empresa_id', $1, true)` (o `true` limita à transação) e, se vier `atorId`, também `set_config('app.ator_id', $1, true)` (quem está mudando, para a auditoria), roda `fn`, `COMMIT`. Em erro faz `ROLLBACK` e destrói a conexão (`release(true)`) em vez de devolvê-la ao pool. Nunca usa `SET` de sessão.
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
- Mudança de configuração fica na auditoria: crie `CREATE TRIGGER x_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.x FOR EACH ROW EXECUTE FUNCTION app.auditar();` (veja "Auditoria" abaixo) e, se a tabela tem `atualizado_em`, `BEFORE UPDATE ... EXECUTE FUNCTION app.tocar_atualizado_em()`. A aplicação grava com `comEmpresa(id, fn, { atorId })`.
- O teste de catálogo (`test/catalogo.test.ts`) falha se alguma tabela com `empresa_id` ficar sem `ENABLE` + `FORCE` + política. Não desligue esse teste.
- Teste de isolamento da tabela nova, no mesmo molde de `test/isolamento.test.ts`.

## Auditoria (`public.auditoria`)

Fatia 1.2b. Premissas, seção 6: toda ação que muda configuração fica registrada com quem, quando e o quê.

- **Tabela:** `id`, `empresa_id` (RLS padrão), `ator_id` (conta que fez a mudança; `NULL` se não veio de uma pessoa; sem FK, para o histórico sobreviver), `tabela`, `registro_id`, `acao` (`inserir`, `alterar` ou `apagar`), `antes` e `depois` (`jsonb` com a linha inteira) e `criado_em`.
- **Imutável para a aplicação:** `zapat_app` só tem `SELECT` e `INSERT`. `UPDATE`, `DELETE` e `TRUNCATE` dão `permission denied` (teste C5). Só o dono do banco, em migração, mexe nela.
- **Trigger genérico `app.auditar()`:** `AFTER INSERT OR UPDATE OR DELETE ... FOR EACH ROW`, `SECURITY INVOKER` (roda com as permissões e a RLS de quem faz a mudança, então só grava na auditoria da própria empresa), `SET search_path = pg_catalog`, nomes qualificados. Argumento opcional: a coluna que guarda a empresa (padrão `empresa_id`; em `empresas` é `id`, por isso `app.auditar('id')`). Está ligado em `empresas`, `servicos` e `horarios_funcionamento`.
- **Ator:** `nullif(current_setting('app.ator_id', true), '')::uuid`. Quem define é `comEmpresa(empresaId, fn, { atorId })`, com `set_config(..., true)` na mesma transação; some no `COMMIT`/`ROLLBACK` e o `RESET ALL` ao devolver a conexão garante que não vaza para o próximo uso do pool (teste "atorId em comEmpresa"). UUID inválido faz a mudança inteira falhar. Sem `atorId`, o ator é `NULL`. Quando o administrador Axiordos atua numa empresa, o ator é a conta do administrador, não a do dono.
- **Mudança e registro andam juntos:** estão na mesma transação; se uma desfaz, a outra também.
- **`UPDATE` que não muda nada** (além de `atualizado_em`) não gera linha, para salvar um formulário sem alterar nada não encher o histórico.
- **Limite:** como `app.empresa_id`, `app.ator_id` é uma variável que SQL arbitrário rodando como `zapat_app` poderia trocar (e a aplicação pode inserir linhas "de auditoria" na própria empresa). A auditoria protege contra esquecimento e bug de código, não contra aplicação comprometida (mesma regra da seção "Limite da RLS por contexto").
- **Empresa criada pelo administrador** (`plataforma.criar_empresa`, função `SECURITY DEFINER` da 1.2a) grava a linha de auditoria `inserir` em `empresas` sem ator; quem criou fica em `plataforma.eventos_acesso` (`empresa_criada`).

`app.tocar_atualizado_em()` (trigger `BEFORE UPDATE`) mantém `atualizado_em` correto sem depender da aplicação.

## Tabelas de configuração (fatia 1.2b)

| Tabela | Privilégios de `zapat_app` | Observações |
| --- | --- | --- |
| `empresas` (+ `endereco`) | `SELECT`, `UPDATE` só em `id`, `nome`, `endereco`, `fuso_horario` | `GRANT` por coluna: `ativo` e `criado_em` ficam fora do alcance do app. `id` fica na lista de propósito, para a RLS (`WITH CHECK`) continuar sendo quem recusa a troca de empresa (teste 7 de isolamento). |
| `servicos` | `SELECT`, `INSERT`, `UPDATE` (sem `DELETE`) | Serviço nunca se apaga, só `ativo = false`. `UNIQUE (empresa_id, id)` para as FKs compostas da agenda. Nome único por empresa sem diferenciar maiúsculas (`UNIQUE (empresa_id, lower(nome))`, inclui os desativados). `CHECK`: duração de 5 a 720 minutos, preço de 0 a 100.000.000 centavos, nome e descrição sem espaços nas pontas. Preço é `integer` em **centavos** (R13). |
| `horarios_funcionamento` | `SELECT`, `INSERT`, `DELETE` (sem `UPDATE`) | `dia_semana` 0 a 6 (0 = domingo), `inicio < fim` por `CHECK`. A semana é substituída por `DELETE` + `INSERT` numa transação, que antes trava a linha da empresa (`SELECT ... FOR UPDATE`) para dois salvamentos simultâneos não se misturarem. O trigger `app.horarios_sem_sobreposicao()` recusa (`23P01`) dois intervalos que se sobrepõem no mesmo dia; intervalos que só se encostam (12:00 e 12:00) são aceitos. |
| `auditoria` | `SELECT`, `INSERT` | Veja acima. |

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

## Schema `plataforma` (contas, sessões, acesso)

Fatia 1.2a. Dados **globais** de acesso: contas, sessões, tokens de redefinição, tentativas de login e eventos de acesso. Ficam **fora da RLS por empresa** de propósito: a conta existe antes de haver empresa no contexto (login) e o administrador Axiordos não pertence a nenhuma. É a única exceção à regra "toda tabela com `empresa_id` tem RLS": o teste de catálogo 20 (`test/catalogo.test.ts`) exclui só o schema `plataforma`, e os testes C2, C3 e C4 (`test/plataforma-catalogo.test.ts`) compensam.

Regras do schema:

- `zapat_app` tem só `USAGE` no schema: **nenhum** privilégio de tabela, coluna ou sequência, e `PUBLIC` nada. `SELECT` em `plataforma.contas` como `zapat_app` dá `permission denied` (C3).
- A aplicação só chama funções `SECURITY DEFINER` estreitas. O código TypeScript fica em `src/db/plataforma.ts` (uma função por função SQL, tipada); não há consulta genérica ao schema.
- Dados de empresa continuam em `public.*` com RLS e `comEmpresa()`. As funções de `plataforma` rodam **fora** de `comEmpresa`.
- Todo token (sessão, redefinição) e toda chave de tentativa chega como **hash SHA-256** (`bytea`, 32 bytes, com `CHECK octet_length = 32`: um token em claro de 43 caracteres é recusado). Senha só como hash Argon2id (R9): o `CHECK contas_senha_hash_argon2id` exige o formato PHC `$argon2id$v=19$m=..,t=..,p=..$sal$hash` e vale também para `zapat_owner` (teste R9.2).
- Tabelas: `contas` (e-mail único normalizado, `papel` em `admin_axiordos|dono|funcionario`, `empresa_id` NULL se e só se admin, `senha_hash` NULL = convite pendente), `empresas` (espelho com `nome_cadastro`, para a lista do admin: todas as criadas por `criar_empresa`), `sessoes`, `tokens_redefinicao` (`CHECK expira_em <= criado_em + 30 min`), `tentativas_login` (`id` aleatório, chave, ip, momento: cada linha é uma tentativa reservada), `eventos_acesso` (sem segredo, nem e-mail de conta inexistente).

### Regras das funções `SECURITY DEFINER`

Toda função do schema (as de interface e as internas) segue, e o teste C2 confere o catálogo:

1. Dono `zapat_owner`, `SECURITY DEFINER`, `SET search_path = pg_catalog`, nomes sempre qualificados (`plataforma.`, `public.`).
2. `REVOKE ALL ... FROM PUBLIC`; `GRANT EXECUTE` só a `zapat_app` e **só nas funções de interface** (lista exata, com a assinatura completa, no teste C2d). As internas (`limites_sessao`, `sessao_valida`, `admin_da_sessao`, `empresa_existe`) não têm EXECUTE para a aplicação.
3. Funções de administração (`criar_empresa`, `listar_empresas`, `criar_conta`, `atuar_em_empresa`) recebem o **hash da sessão** e conferem no banco, a cada chamada, que a sessão é válida (não revogada, dentro dos limites) e de `admin_axiordos`. Senão: erro `42501` (`ErroSemPermissao` no TS). Nunca confiam em papel vindo da aplicação.
4. Nada de SQL dinâmico com entrada de usuário; entradas por parâmetro.
5. `app.empresa_id`: a função que precisa de contexto de empresa (as que tocam `public.empresas`, que tem `FORCE RLS` até para o dono: `criar_empresa`, `empresa_existe`) guarda o valor anterior, define o da empresa só durante a chamada e **restaura** antes de sair (teste C4). Não dá para usar `SET app.empresa_id = ''` na definição da função: o PostgreSQL recusa parâmetro personalizado ali para quem não é superusuário (`permission denied to set parameter`). Se a função falhar, a transação (ou o savepoint) desfaz o contexto também.
6. Erros previstos usam SQLSTATE fixos, traduzidos em `src/db/plataforma.ts`: `42501` sem permissão, `P0002` empresa inexistente, `22023`/`23514` dado inválido, `23505` em `contas_email_key` e-mail repetido.

Funções de interface (assinaturas em `src/db/plataforma.ts`; a lista exata, com os tipos dos argumentos, está no teste C2d): `credencial_para_login`, `reservar_tentativa_login`, `registrar_falha_login`, `abrir_sessao`, `sessao_por_token`, `encerrar_sessao`, `pedir_redefinicao`, `redefinir_senha`, `criar_empresa`, `listar_empresas`, `criar_conta`, `atuar_em_empresa`.

### O que as funções `SECURITY DEFINER` protegem (e o que não)

Elas protegem contra **bug da aplicação e contra leitura direta das tabelas**: a app não lê `senha_hash` em massa, não lista contas, não abre sessão sem passar pela regra do banco (conta ativa, com senha, hash conferido). **Não protegem contra aplicação comprometida**: quem consegue executar SQL arbitrário como `zapat_app` (por exemplo, por injeção de SQL) chama as mesmas funções e, com `abrir_sessao`, pode abrir sessão de qualquer conta que tenha senha (a função confia que a app conferiu a senha; ela só confere que o hash não mudou desde então). O mesmo vale para o `app.empresa_id` do RLS (seção "Limite da RLS por contexto").

Regra de revisão que decorre disso: **todo SQL da aplicação é parametrizado (`$1`, `$2`…), nunca montado por concatenação ou template com entrada de usuário, e nunca vem do LLM**. Um `pull request` que monte SQL com texto variável não passa na revisão. As defesas em profundidade (limite de tentativas, tokens só como hash, sessão com expiração) reduzem o dano de um vazamento de dados, não substituem essa regra.

### Tempos de sessão (um só lugar: `plataforma.limites_sessao(papel)`)

| Papel | Sem uso (ocioso) | Total |
| --- | --- | --- |
| `dono`, `funcionario` | 3 dias | 14 dias |
| `admin_axiordos` | 2 horas | 12 horas |

O total é gravado em `sessoes.expira_em` ao abrir a sessão (`abrir_sessao` não recebe tempo da aplicação). O ocioso é calculado na leitura (`ultimo_uso_em + ocioso`), então mudar a função vale para sessões já abertas. `sessao_por_token` só atualiza `ultimo_uso_em` se passaram mais de 5 minutos. Sessão revogada, expirada, ociosa ou de conta inativa não volta, e nunca é "ressuscitada" por uso.

### Limites e janelas (no SQL, não na aplicação)

- Login (limite **atômico**): a aplicação chama `reservar_tentativa_login(chave, ip)` **antes** de conferir a senha. A função, numa só transação, toma `pg_advisory_xact_lock` por chave (SHA-256 do e-mail normalizado) e por IP (sempre nessa ordem, sem deadlock), conta as tentativas dos últimos 15 minutos e só insere a nova se couber: até **10 por e-mail** e **30 por IP**. Devolve o id da reserva, ou `NULL` se bloqueado (a senha **não** é conferida). Como a reserva é gravada antes do Argon2, 30 pedidos simultâneos para o mesmo e-mail resultam em no máximo 10 conferências de senha (os outros recebem 429); a versão antiga (consultar o bloqueio, conferir, só então registrar a falha) deixava a rajada inteira passar. A reserva **já conta como falha**: se o pedido cair no meio, vale como falha (falha fechada). Se a senha confere, `abrir_sessao(..., p_tentativa_id)` apaga a reserva na mesma transação, e o login certo não gasta tentativa. `registrar_falha_login(tentativa, conta)` só grava o evento `login_falhou`. IP ausente ou inválido (`NULL`) também devolve `NULL`: sem IP não há limite por IP, então não há tentativa (a aplicação normaliza `req.ip` com `normalizarIp` e trata o que não é IP como ausente). Linhas com mais de 1 dia são apagadas a cada reserva (índice em `momento`).
- Corrida login x redefinição: `abrir_sessao` recebe o hash contra o qual a senha foi conferida (`p_hash_verificado`) e, sob `FOR UPDATE` da conta, só abre a sessão (e só faz o rehash) se o `senha_hash` gravado ainda for exatamente esse. Se a senha foi redefinida entre a conferência e a abertura, nada é aberto nem gravado; e se a abertura ganhar a corrida, `redefinir_senha` revoga a sessão logo em seguida (ela revoga todas as da conta).
- Redefinição: token de uso único, 30 minutos; pedido aceito invalida os anteriores; no máximo 3 pedidos por conta e 10 por IP por hora (acima disso `pedir_redefinicao` não devolve nada, e a resposta ao usuário deve ser a mesma de e-mail inexistente). `redefinir_senha` consome o token de forma atômica (um `UPDATE ... WHERE usado_em IS NULL ...`: dois consumos simultâneos dão um sucesso), grava o hash, revoga todas as sessões da conta e invalida os outros tokens, tudo numa transação.
- `pedir_redefinicao` recusa **IP ausente** (`NULL`): não devolve nada e não gera token (falha fechada, nunca "sem limite por IP").
- Convite do admin: o token de "definir senha" nasce **dentro de `criar_conta`** (parâmetro `p_convite_token_hash`), na mesma transação da conta, sempre sob `admin_da_sessao` (sessão válida de administrador). Não passa por `pedir_redefinicao`: o limite de 10 pedidos por IP é para pedidos anônimos e não deve barrar o admin autenticado que cria várias contas seguidas; e, por ser a única via sem IP, ela exige a prova de que quem chama é admin.
- O e-mail é normalizado no banco com `lower(btrim(...))` (só espaços; outros brancos são com a camada TypeScript).

### Para testes

`test/global-setup.ts` derruba também o schema `plataforma` antes de migrar. `reiniciarDados()` faz `TRUNCATE ... CASCADE` das tabelas novas. `criarConta()` (`test/ajudantes/banco.ts`) insere direto como dono, com `HASH_EXEMPLO` (hash literal, nunca uma senha). Para envelhecer linhas (janelas de 15 min, 30 min, dias), faça `UPDATE` como dono: essas tabelas não têm RLS.

## Migrações

[dbmate](https://github.com/amacneil/dbmate) (pacote npm `dbmate`), SQL puro em `db/migracoes/`, só para frente (o bloco `-- migrate:down` existe vazio porque o dbmate o exige). Cada arquivo roda numa transação. Comando: `pnpm db:migrate` (usa `DATABASE_URL_OWNER`). Em produção só por implantação versionada, nunca à mão (premissas, seção 5).
