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

## Agenda (fatia 1.3a)

Premissas, seção 13. Migrações `20261219000001_agenda_preparo` e `20261219000002_agenda`.

### Preparo

- **`btree_gist`** (extensão "trusted", criada pelo `zapat_owner` em `public`): necessária para comparar `uuid` com `=` dentro da restrição de exclusão. O preparo dos testes faz `DROP SCHEMA public CASCADE`, que leva a extensão junto; a migração a recria (testado: o `global-setup` roda quantas vezes for preciso).
- **Fuso válido:** trigger `app.validar_fuso()` em `empresas` (`BEFORE INSERT OR UPDATE OF fuso_horario`) confere `pg_timezone_names` e recusa com `fuso_invalido` (SQLSTATE `22023`).
- **`empresas.antecedencia_min`:** inteiro de 0 a 10080, padrão 60, com `GRANT UPDATE (antecedencia_min)` ao app.
- **`empresas.estilo` e `empresas.cor_principal`** (migração `20270101000001_aparencia`, fatia A1): `estilo` é `firme` ou `delicado` (padrão `firme`); `cor_principal` é `#rrggbb` minúsculo ou nula (nula = cor padrão do estilo). Ambas com CHECK e `GRANT UPDATE (estilo, cor_principal)` ao app. A auditoria pega as colunas sozinha (`to_jsonb`). Formato e derivação da paleta: `src/dominio/aparencia.ts`.
- **`app.exigir_ator()`:** trigger que recusa INSERT, UPDATE e DELETE sem `app.ator_id` (`ator_obrigatorio`, `42501`; UUID inválido também falha). Ligado só nas 4 tabelas novas: nas antigas mudaria testes e o fluxo `plataforma.criar_empresa`. Quem grava nessas tabelas **precisa** usar `comEmpresa(..., { atorId })`; no teste, o dono do banco também.

### Tabelas

| Tabela | Privilégios de `zapat_app` | Observações |
| --- | --- | --- |
| `profissionais` | `SELECT`, `INSERT`, `UPDATE (nome, ativo)` | Nunca se apaga: `ativo = false`. Nome único por empresa sem diferenciar maiúsculas. |
| `profissionais_servicos` | `SELECT`, `INSERT`, `DELETE` | Quem faz o quê. A lista é substituída por `DELETE` + `INSERT`. FKs compostas. |
| `agendamentos` | `SELECT`, `INSERT`; `UPDATE` só de `(status, motivo_cancelamento)` | Sem `DELETE`. `periodo tstzrange [)`, minuto inteiro, finito, de 5 min a 12 h. `status` confirmado, cancelado ou remarcado; `proposto` e `expirado` existem desde a B1 (ver "Cobrança na reserva"). `preco_centavos integer` (cópia do preço do serviço). `origem = 'painel'`. |
| `bloqueios` | `SELECT`, `INSERT`, `DELETE` | Compromisso pessoal. `periodo` de 5 min a 62 dias. `titulo` e `descricao` são privados (R12). |

Todas têm `ENABLE` + `FORCE RLS`, política `isolamento_empresa`, e os triggers `exigir_ator` e `auditar` (`profissionais` e `agendamentos` também têm `tocar_atualizado_em`; as outras duas não têm `UPDATE`, então não têm `atualizado_em`). Todas as referências usam **FK composta** `(empresa_id, id)`, então uma linha nunca aponta para outra empresa (`23503`).

### R1: restrição de exclusão

```sql
CONSTRAINT agendamentos_sem_sobreposicao EXCLUDE USING gist (
  empresa_id WITH =, profissional_id WITH =, periodo WITH &&
) WHERE (status IN ('proposto', 'confirmado'))
```

`periodo` é `[)`: encostar (fim de um = início do outro) é permitido. A empresa entra na chave porque restrições de exclusão ignoram a RLS (veja "Armadilhas"). O teste de catálogo confere a definição exata. Sobreposição dá `23P01` (com `constraint = agendamentos_sem_sobreposicao`); o detalhe do erro tem ids e horários e **nunca** vai para a tela (a camada TS devolve resultados tipados).

### Funções (SECURITY INVOKER, `search_path = pg_catalog`, `REVOKE ALL FROM PUBLIC`)

`EXECUTE` para `zapat_app` só nas 4 de leitura:

- `app.janelas_funcionamento(p_dia date)`: intervalos de funcionamento do dia local, já em instantes (`(dia + hora) AT TIME ZONE fuso`).
- `app.ocupacao(p_profissional, p_janela tstzrange, p_ignorar uuid)`: devolve **só** `periodo tstzrange` (agendamentos ativos e compromissos pessoais). É a fronteira da R12 para o link público: nada de título, descrição, cliente, motivo nem id. O teste confere o tipo de retorno e procura textos semeados nas saídas.
- `app.horarios_livres(p_profissional, p_duracao_min, p_dia, p_ignorar, p_agora, p_passo_min = 15)`: `(inicio timestamptz, rotulo 'HH24:MI' no fuso da empresa)`. Horário livre: profissional ativo; `[t, t+d)` cabe inteiro num intervalo de funcionamento (sem atravessar a pausa); `t` na grade a partir do início do intervalo **ou** no fim de uma ocupação dentro do intervalo (encaixe colado); `t >= agora + antecedência`; sem sobreposição com agendamento ativo (exceto `p_ignorar`) nem com compromisso pessoal.
- `app.motivo_fora_da_agenda(p_profissional, p_periodo, p_ignorar)`: `NULL`, `profissional_inativo`, `fora_do_funcionamento`, `sobre_bloqueio` ou `ocupado`. **VOLATILE de propósito:** cada chamada tira um retrato novo do banco; depois de obter a trava do profissional, enxerga o que a transação concorrente acabou de gravar (uma função STABLE usaria o retrato de antes da trava).

As funções de trigger (`agendamento_antes_de_inserir`, `agendamento_transicao`, `agendamento_sem_apagar`, `bloqueio_valido`, `profissional_desativar_valido`, `exigir_ator`, `validar_fuso`) não têm `EXECUTE` para o app.

### Triggers e travas

- **Antes de inserir agendamento:** trava `empresas` (`FOR SHARE`), depois o profissional (`FOR UPDATE`); se há `remarcado_de_id`, exige a origem em `remarcado` e os mesmos serviço, cliente, preço e duração; chama `motivo_fora_da_agenda`: `profissional_inativo` e `fora_do_funcionamento` dão `23514`, `sobre_bloqueio` dá `23P01`, `ocupado` fica com a restrição de exclusão. Só nasce agendamento `confirmado`.
- **UPDATE:** só de ativo para `cancelado` ou `remarcado`; nenhuma outra coluna muda (conferido por `to_jsonb` sem `status`, `motivo_cancelamento`, `encerrado_em`, `atualizado_em`); senão `agendamento_imutavel` (`23514`), até para o dono do banco. O trigger preenche `encerrado_em`.
- **DELETE** em `agendamentos`: sempre recusado (`agendamento_nao_apagavel`, `42501`), até para o dono. Sem `TRUNCATE` para o app.
- **Compromisso pessoal:** trava o profissional e recusa com `bloqueio_sobre_agendamento` (`23P01`) se cobrir um agendamento ativo.
- **Desativar profissional** com agendamento ativo que ainda não terminou: `profissional_com_agendamento_futuro` (`23P01`).
- **Ordem fixa das travas** (evita deadlock): empresa, profissional de destino, linha do agendamento. "Substituir horários" trava a empresa `FOR UPDATE`, então espera as marcações em curso e as seguintes enxergam a semana nova inteira. As FKs também seguram o profissional e a empresa (`KEY SHARE`), o que reforça a espera.
- **`cancelar` (`src/db/agenda.ts`) trava só a linha do agendamento (`FOR UPDATE`), como primeira coisa da transação.** Status, início e cobrança são lidos depois da trava, e a situação de agora é comparada com `visto` (B2a PR E): se for outra, nada é gravado (`acabou_de_pagar` ou `situacao_mudou`). Não toma trava de pagamento nem de devolução. O `FOR UPDATE` também segura quem insere linha que aponta para o atendimento por chave estrangeira (`KEY SHARE`), por exemplo a proposta da secretária para cancelar ou remarcar; o `UPDATE` de antes não segurava. Medido na revisão 1 da PR E: a espera dá `55P03` com limite de 200 ms. Não há ciclo: `remarcar` usa a mesma trava, e o gatilho que solta o orçamento só toca proposta `confirmada`.
- **Os triggers `BEFORE` rodam antes dos `CHECK`:** um período vazio ou infinito é recusado antes pela função de conferência (`22023 periodo_invalido`), e o `CHECK` de formato é a rede de baixo.

### Hora local e horário de verão

Toda conversão entre hora local e instante acontece **só no PostgreSQL**, com `AT TIME ZONE` e `empresas.fuso_horario`. Em hora que não existe (salto de verão) ou que se repete, vale o comportamento do PostgreSQL, fixado em `test/agenda-regras.test.ts`: hora inexistente usa o deslocamento de antes do salto (ex.: `02:00` em Nova York em 14/03/2027 vira `03:00` EDT) e hora repetida usa o segundo deslocamento (`01:00` em 07/11/2027 vira `01:00` EST). O intervalo de funcionamento que cruza um salto tem mais ou menos horas reais; os rótulos de horários livres mostram a hora local de verdade (pula `02:xx`, repete `01:xx`).

### O que o banco não garante (fica no backend, `src/db/agenda.ts`)

Antecedência mínima, passado e horizonte de 180 dias dependem de "agora"; "o profissional faz o serviço" e "serviço ativo" também. `marcar` e `remarcar` conferem tudo isso **na mesma transação, depois das travas**, e devolvem resultado tipado (`ocupado`, `antecedencia`, `ja_alterado`...). Trocar o fuso da empresa com agendamento ativo que ainda não terminou é recusado (`salvarEmpresa`, `fuso_com_agendamentos`).

### Limites conhecidos e regras para a 1.3b

- **TRUNCATE continua possível para o dono do banco** (`zapat_owner`): o trigger de DELETE não pega `TRUNCATE`. O app (`zapat_app`) não tem esse privilégio (testado). Quem opera com o papel dono em produção é o único risco; fica só em migração e manutenção.
- **A garantia depende de `READ COMMITTED`** (o padrão). Em `REPEATABLE READ` a conferência não enxergaria o que a transação concorrente acabou de gravar; nesse caso a falha é **fechada**: a restrição de exclusão (R1) e as travas recusam com erro (`40001` ou `23P01`) em vez de gravar sobreposição (análise do desenho, ainda sem teste automatizado). Não mude o nível de isolamento da conexão do app.
- **VOLATILE é "cinto e suspensório":** o plpgsql já tira retrato novo a cada comando, mas a marcação explícita impede que alguém, no futuro, a troque por STABLE ou a transforme em `LANGUAGE sql` inline com retrato antigo.
- **Colunas novas em `agendamentos` nascem protegidas:** a conferência do trigger compara `to_jsonb(NEW)` com `to_jsonb(OLD)` menos as 4 colunas livres, e o app só tem `UPDATE` por coluna. Um teste (`test/agenda-historico.test.ts`) adiciona uma coluna dentro de `BEGIN ... ROLLBACK` e prova o `agendamento_imutavel`. Os arquivos de teste rodam um por vez (`fileParallelism: false`), então o DDL não atrapalha outros testes.
- **`profissionais`:** `UPDATE` só nas colunas `nome` e `ativo` (`empresa_id` e `criado_em` dão `permission denied`). Diferente de `empresas`, `id` não precisou entrar: o `WITH CHECK` da RLS de `profissionais` olha só `empresa_id`.
- **Relógio injetável (`{ agora }`)** existe só para teste: com `AMBIENTE=producao`, `marcar`, `remarcar` e `cancelar` lançam `ErroAgenda("relogio_injetado_em_producao")`.
- **Regras para a 1.3b (link público):**
  1. nunca expor `p_ignorar` vindo do usuário (`horarios_livres`, `ocupacao`, `motivo_fora_da_agenda`): ele serve só para a remarcação interna, e do lado de fora revelaria quem ocupa o horário;
  2. nunca expor `motivo_fora_da_agenda` (separa "compromisso pessoal" de "ocupado", o que vaza R12);
  3. nunca importar `src/db/agenda.ts` no código do link público: lá só entram as funções de `src/db/disponibilidade.ts` (que também guarda `diaDeHoje`, `instanteLocal` e `agoraDoBanco`; a função pura `ehHoraLocal` fica em `src/dominio/agenda.ts`).
- **Remarcar com o mesmo profissional que deixou de fazer o serviço é permitido** (só trocar de profissional exige que o novo faça o serviço). Revisar com o Felipe.
- **Compromisso de dia inteiro não se move quando o fuso muda:** o período é guardado em instantes; ao trocar o fuso da empresa (só possível sem agendamento futuro ativo) um compromisso "o dia todo" continua cobrindo os mesmos instantes, que passam a ser outras horas locais.

### Para testes

`reiniciarDados()` já limpa as tabelas novas (`TRUNCATE public.empresas ... CASCADE`). Quem insere nas tabelas da agenda como dono precisa definir também `app.ator_id` (veja `comoDonoAtor` em `test/ajudantes/agenda.ts`). Para provar espera entre transações, `esperarBloqueioPor` consulta `pg_blocking_pids` de uma conexão separada antes do `COMMIT`.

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
- **`INSERT ... SELECT` sob RLS não dá erro.** Uma linha de outra empresa copiada por `SELECT` entra com zero linhas, porque a RLS filtra o `SELECT`. Para provar a recusa de uma escrita alheia em teste, use `VALUES`. Origem: PR A de "responda assim sempre", etapa 1, 23/12/2026.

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
2. `REVOKE ALL ... FROM PUBLIC`; `GRANT EXECUTE` só a `zapat_app` e **só nas funções de interface** (lista exata, com a assinatura completa, no teste C2d). As internas (`limites_sessao`, `sessao_valida`, `admin_da_sessao`, `empresa_existe`, `gestor_da_sessao`) não têm EXECUTE para a aplicação.
3. Funções de administração (`criar_empresa`, `listar_empresas`, `criar_conta`, `atuar_em_empresa`) recebem o **hash da sessão** e conferem no banco, a cada chamada, que a sessão é válida (não revogada, dentro dos limites) e de `admin_axiordos`. Senão: erro `42501` (`ErroSemPermissao` no TS). Nunca confiam em papel vindo da aplicação.
4. Nada de SQL dinâmico com entrada de usuário; entradas por parâmetro.
5. `app.empresa_id`: a função que precisa de contexto de empresa (as que tocam `public.empresas` ou `public.auditoria`, que têm `FORCE RLS` até para o dono: `criar_empresa`, `empresa_existe` e, desde a 1.3b, `empresa_do_link`, `gerar_link`, `definir_link_ativo`, `definir_precos_link`) guarda o valor anterior, define o da empresa só durante a chamada e **restaura** antes de sair (teste C4). Não dá para usar `SET app.empresa_id = ''` na definição da função: o PostgreSQL recusa parâmetro personalizado ali para quem não é superusuário (`permission denied to set parameter`). Se a função falhar, a transação (ou o savepoint) desfaz o contexto também.
6. Erros previstos usam SQLSTATE fixos, traduzidos em `src/db/plataforma.ts`: `42501` sem permissão, `P0002` empresa inexistente, `22023`/`23514` dado inválido, `23505` em `contas_email_key` e-mail repetido.

Funções de interface (assinaturas em `src/db/plataforma.ts`; a lista exata, com os tipos dos argumentos, está no teste C2d): `credencial_para_login`, `reservar_tentativa_login`, `registrar_falha_login`, `registrar_senha_de_novo`, `abrir_sessao`, `sessao_por_token`, `encerrar_sessao`, `pedir_redefinicao`, `redefinir_senha`, `criar_empresa`, `listar_empresas`, `criar_conta`, `atuar_em_empresa` e, desde a 1.3b, as do link público (seção abaixo). `registrar_senha_de_novo` (B2a) grava `senha_de_novo_ok` ou `senha_de_novo_falhou`, com a conta e a empresa da sessão e o IP da tentativa reservada, não o da sessão. Sessão inválida ou tentativa inexistente não grava nada.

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

### Link público de horários: `plataforma.links_agendamento` (fatia 1.3b)

Uma requisição sem sessão precisa achar a empresa pelo código do link antes de saber qual é a empresa. Por isso a tabela mora no schema `plataforma`, fora da RLS por empresa, no mesmo padrão do login. Migração `20261220000001_link_agendamento`.

- **Tabela:** `empresa_id` (chave primária, um link por empresa), `codigo` (`UNIQUE`, `CHECK ~ '^[A-Za-z0-9_-]{22}$'`: 16 bytes aleatórios em base64url, 128 bits, gerados no Node por `gerarCodigoLink()`), `ativo` (padrão `true`), `mostrar_precos` (padrão `false`), `criado_em`, `atualizado_em`. `zapat_app` e `PUBLIC` não têm nenhum privilégio nela (teste C2a).
- **D1:** o código fica **em claro**, na tabela que o app não lê: o endereço é feito para ser publicado e só com ele em claro o dono pode copiá-lo de novo. **D2:** religar volta o **mesmo** código; só `gerar_link` troca.
- **Funções** (regras 1 a 6 acima; `src/db/plataforma.ts`): `empresa_do_link(text)` (pública, sem sessão), `link_da_empresa(bytea)`, `gerar_link(bytea, text)`, `definir_link_ativo(bytea, boolean)` e `definir_precos_link(bytea, boolean)` (as quatro do painel recebem o hash da sessão), mais a interna `gestor_da_sessao(bytea)` (sem EXECUTE para o app): dono = a empresa dele; administrador = `empresa_atuacao_id`; funcionário, sessão inválida e administrador sem atuação dão `42501`.
- **`empresa_do_link`** devolve no máximo `(empresa_id, mostrar_precos)`, e só se o código existe, o link está ativo **e** a empresa está ativa. Inexistente, desligado, empresa inativa e código antigo seguem o mesmo caminho de comandos (procura, guarda o contexto, define o contexto com o id achado ou com um UUID nulo fixo, lê `empresas.ativo`, restaura). `empresaDoLink` no TypeScript devolve `null` sem ir ao banco se o formato não bate.
- **Auditoria:** as funções do painel gravam em `public.auditoria` (`tabela = 'links_agendamento'`, `registro_id` = a empresa) com o ator da sessão; `antes`/`depois` = `{ativo, mostrar_precos, codigo_trocado}`, **nunca o código**. Criar o link é `inserir`; trocar, ligar/desligar e mudar preços são `alterar`; salvar sem mudar nada não gera linha.
- **Horizonte:** o link mostra `DIAS_LINK_PUBLICO = 60` dias (de hoje a hoje + 59, no fuso da empresa, relógio do banco). Só mostra horários; não marca.
- **R12 no código:** `gradeDoDia` (`src/db/disponibilidade.ts`) devolve só `{inicio, rotulo, livre}` e nunca recebe `ignorar`, `agora`, duração nem passo; `src/db/link-publico.ts` (vitrine: nome, serviços, profissionais do serviço, dias) só importa `com-empresa.ts`, `disponibilidade.ts` e `dominio/*`, lista as colunas dos `SELECT` e nunca importa `src/db/agenda.ts`. Os testes são `test/link-banco.test.ts` (comportamento) e `test/link-fronteira.test.ts` (leitura do código-fonte: imports e termos proibidos).
- **Limite conhecido:** o banco confere só o formato do código, não a entropia. Uma aplicação comprometida poderia gravar um código fraco (`aaaa...`); o código forte depende de `gerarCodigoLink()` (`randomBytes(16)`).
- **Camada web (PR 1.3b-web):** `GET /agendar/:codigo` (`src/web/rotas/link-publico.ts`) acha a empresa só por `plataforma.empresaDoLink(codigo)` e, daí em diante, usa `src/db/link-publico.ts` (`comEmpresa`, RLS normal). A rota não lê nem cria cookie, não importa `guardas.ts`, `sessao.ts`, `protecao.ts`, `db/agenda.ts` nem `db/configuracao.ts` (o teste F1 percorre o grafo de imports estáticos), e só lê da URL `servico`, `profissional`, `dia` e `semana`: ids que não são da empresa, inativos, fora dos 60 dias ou repetidos são ignorados, sem erro. `ignorar`, `agora`, `passo` e `duracao` não existem para a rota (teste W4). A tela do dono é `src/web/rotas/link-painel.ts` (`/painel/link`), que chama as funções do banco com o hash da sessão.
- **Limite por IP:** `src/web/limite-ip.ts`, janela fixa de 60 pedidos a cada 5 minutos por IP (IPv6 por /64, IPv4 mapeado como IPv4), em memória e por processo (com réplicas, passa para o proxy), no máximo 10 mil chaves (sai primeiro a janela vencida, depois a mais antiga), relógio injetável. Conta **antes** de procurar o código (formato errado também gasta); recusa com 429, `Retry-After` e a mesma página para qualquer código. Com `TRUST_PROXY`, o IP é o de `req.ip`.
- **Respostas do link:** código inexistente, desligado, de empresa inativa, antigo ou fora do formato dão o **mesmo 404 do resto do sistema** (`reply.callNotFound()`). `X-Robots-Tag: noindex, nofollow` vai em **todas** as respostas do servidor (assim o 404 do link continua igual ao 404 global), a página leva também `<meta name="robots">`, `Cache-Control: no-store`, a CSP de sempre (sem script, sem recurso de fora) e nenhum `Set-Cookie`. Só `GET` existe: `POST`, `PUT`, `PATCH` e `DELETE` dão 4xx e não mudam nada (W7).
- **Log:** o serializador de requisição troca tudo depois de `/agendar/` por `[codigo]`; a query (serviço, profissional, dia) nunca vai ao log. Erro inesperado na rota pública vira uma página genérica 500 e o log leva só o tipo e o `code` do erro, nunca a mensagem (que, num erro do banco, pode trazer dado da agenda).
- **Testes da camada web:** `test/link-publico.test.ts` (W1 a W8), `test/link-r12.test.ts` (varredura de marcadores em corpo, cabeçalhos e log de todas as respostas, incluindo 404, 429 e 500, e a prova de resposta idêntica para compromisso pessoal e agendamento), `test/link-painel.test.ts` (P1 a P5), `test/web-limite-ip.test.ts` (L1) e `test/link-fronteira.test.ts` (F1 e F2). O lint recusa importar `db/agenda` nos arquivos do link por uma regra `noRestrictedImports` em `biome.json`.
- **Custo da grade:** `gradeDoDia` chamando `app.horarios_livres` por dia escolhido custava ~600 ms (e `horarios_livres` ~270 ms contra ~5 ms) por causa do JIT do PostgreSQL: o planejador estima 1000 linhas por função de tabela, o custo passa de `jit_above_cost` e a compilação JIT domina o tempo. Correção: o pool do app (`src/db/pool.ts`) abre toda conexão com `options: "-c jit=off"` (cobre também as funções do schema `plataforma` e consultas fora de `comEmpresa`); a grade cai para ~6 ms. Teste: `test/pool-jit.test.ts` (`SHOW jit` = off). O limite por IP continua como defesa contra uso abusivo.

## Criptografia por campo (fatia 1.3c)

Premissas, seções 6 e 15. Migrações `20261221000001_cofre_chaves_e_clientes` (PR A) e `20261221000002_agendamentos_cifrados` (PR B). Código: `src/seguranca/cifra.ts` (formato, AES-256-GCM, índice cego), `src/seguranca/chave-mestra.ts` (chave mestra), `src/db/chaves.ts` (cofre), `src/db/clientes.ts` e `src/db/agenda.ts`.

**O que fica cifrado (coluna `bytea`):** `agendamentos.cliente_nome`, `agendamentos.observacao`, `agendamentos.motivo_cancelamento`, `clientes.nome` e `clientes.telefone`. O telefone ainda tem um índice cego (`clientes.telefone_indice`, 32 bytes) para achar o cliente sem decifrar nada. **Continua em claro, por decisão ou por ser de outra fatia:** nomes de empresa, serviço e profissional, título e descrição de compromisso pessoal (`bloqueios`), e tudo que ainda não existe (conversas, orçamentos).

### Formato do texto cifrado

```
byte 0          formato = 0x01 (AES-256-GCM, nonce de 12 bytes, tag de 16)
bytes 1..4      versão da chave da empresa (uint32 big-endian; hoje 1)
bytes 5..16     nonce (12 bytes aleatórios, um novo a cada cifra)
bytes 17..n-17  texto cifrado (UTF-8)
últimos 16      tag de autenticação
```

- Sobrecarga de **33 bytes**; menor valor possível: 34 (texto vazio nunca é cifrado; o backend recusa antes).
- **AAD** (não gravado): `"zapat:campo:v1" 0x00` + `empresa_id` (16 bytes) + nome do campo (UTF-8) + `0x00` + cabeçalho (bytes 0 a 4). Copiar o valor para outra empresa, outro campo ou outra versão faz a autenticação falhar. O campo é um tipo fechado (`CampoCifrado`).
- O banco só confere o **formato**: primeiro byte `0x01` e tamanho. `agendamentos_cliente_cifrado` (34 a 633 bytes = 33 + 3 × 200), `agendamentos_observacao_cifrada` (34 a 3033 = 33 + 3 × 1000, ou `NULL`) e `agendamentos_motivo_so_cancelado` (só em agendamento `cancelado`, 34 a 1533 = 33 + 3 × 500). O fator 3 vem de o backend limitar por `length()` do JavaScript (unidades UTF-16: no máximo 3 bytes de UTF-8 por unidade). `clientes`: `nome` até 633, `telefone` até 81 (33 + 48).
- **A validação de conteúdo continua no backend** (`lerTextoObrigatorio` e `lerTextoOpcional`: sem espaço nas pontas, não vazio, sem caractere de controle, comprimento em caracteres, inclusive o motivo de cancelamento). O banco não enxerga mais o texto, então não tem como conferir isso.
- Erros: `ErroCifra` com código fixo (`formato_invalido`, `versao_desconhecida`, `autenticacao_falhou`, `chave_mestra_desconhecida`). Nenhum erro, mensagem ou log leva chave, texto em claro ou bytes.

### Hierarquia de chaves

```
Chave mestra (32 bytes; variável de ambiente agora, OCI Vault na 1.6)
  ├─ HKDF-SHA256(info "zapat/v1/embrulho") → chave que embrulha as DEKs
  └─ HKDF-SHA256(info "zapat/v1/id") → 8 bytes → mestra_id = "env:<hex>"
DEK da empresa (32 bytes aleatórios, versão 1), guardada embrulhada em plataforma.chaves_empresa
  (AES-256-GCM, AAD = "zapat:dek:v1" + empresa_id + versão)
  ├─ HKDF-SHA256(DEK, sal = empresa_id, info "zapat/v1/campo") → cifra dos campos
  └─ HKDF-SHA256(DEK, sal = empresa_id, info "zapat/v1/indice-cego") → HMAC do índice cego
```

- `CHAVE_MESTRA` é base64 padrão de exatamente 32 bytes (`openssl rand -base64 32`), obrigatória: `src/main.ts` não sobe sem ela, em qualquer ambiente. Lixo, base64url e tamanho errado são recusados. A chave **nunca** entra em `ConfigPainel` nem no repositório (`.env.example` só tem a instrução, sem valor).
- `CHAVE_MESTRA_ANTERIOR` é opcional, só existe durante a rotação, só desembrulha e tem de ser diferente da atual. `mestra_id` identifica qual chave embrulhou cada DEK e nunca contém a chave.

### Cofre no banco (`plataforma.chaves_empresa`)

Tabela no schema `plataforma` (fora da RLS por empresa, no mesmo padrão do login), com `empresa_id`, `versao`, `chave_cifrada`, `mestra_id`, `criada_em` e `recifrada_em`. `zapat_app` e `PUBLIC` **não têm nenhum privilégio** nela: a aplicação só chama duas funções `SECURITY DEFINER` (regras 1 a 6 de "Schema `plataforma`"; o teste C2 confere o catálogo):

- `plataforma.chaves_da_empresa(p_empresa)`: devolve todas as versões da DEK embrulhada da empresa.
- `plataforma.criar_chave_empresa(p_empresa, p_chave_cifrada, p_mestra_id)`: cria a versão 1 se ainda não existe (`INSERT ... ON CONFLICT DO NOTHING`) e **devolve a que ficou gravada**; quem chama usa sempre a linha devolvida, nunca a que gerou. Duas chamadas simultâneas terminam com uma chave só. Se criou, registra `chave_empresa_criada` em `plataforma.eventos_acesso` (sem chave). Empresa inexistente: erro `23503` (`ErroEmpresaInexistente`).

A aplicação nunca atualiza nem apaga chave. A rotação da chave mestra usa o papel dono.

### Cofre em memória e a regra "cofre antes de `comEmpresa`"

`obterCofre().daEmpresa(empresaId)` (`src/db/chaves.ts`) devolve o `CifradorEmpresa` (`cifrar`, `decifrar` e `indiceTelefone`, todos síncronos; nunca expõe a DEK). Cache de 15 minutos, no máximo 1000 empresas (sai a mais antiga), uma só ida ao banco por empresa mesmo com chamadas simultâneas, sem cache negativo. **A leitura também cria a chave** se a empresa ainda não tem (um primeiro `marcar` recusado por `ocupado` deixa a chave criada).

> **REGRA: chame `daEmpresa` ANTES de `comEmpresa`, nunca dentro dele.**
> - As funções do cofre rodam em autocommit no pool. Se rodassem dentro da transação do chamador e esta desse `ROLLBACK`, a chave sumiria do banco mas continuaria no cache: tudo cifrado depois ficaria **ilegível para sempre**.
> - Dentro de `comEmpresa` a conexão já está ocupada; esperar outra conexão para o cofre pode **travar o pool** (todas as conexões presas em transações que esperam o cofre).

Padrão em `agenda.ts` e `clientes.ts`: valida a entrada, `const cifrador = await cofre.daEmpresa(empresa)`, cifra, e só então abre `comEmpresa`. Leituras: busca as linhas cifradas dentro da transação e **decifra depois**, fora dela (uma linha ilegível não derruba nem destrói a conexão).

### Como a agenda usa

- `marcar` e `cancelar` (com motivo) cifram antes de `comEmpresa`. `remarcar` **copia os bytes** do agendamento antigo sem decifrar (o trigger de inserção compara `cliente_nome` com `<>`, que em `bytea` compara bytes: o nome do novo tem de ser idêntico ao da origem).
- `lerAgendamento`, `detalheAgendamento` e `agendaDoDia` decifram. Dado que não decifra (copiado de outra empresa ou campo, adulterado, ou chave errada): `ErroAgenda("dado_ilegivel", { cause })`, com a causa (sem texto) só em `cause`.
- Os triggers não mudaram: `agendamento_transicao` compara `to_jsonb` sem as colunas livres (bytea vira texto hexadecimal, igual nos dois lados), `app.auditar()` guarda o **hexadecimal do cifrado** (nunca o texto) e a imutabilidade (R10) segue valendo.
- `src/web/rotas/agenda.ts` não mudou: o tipo `Agendamento` continua com `clienteNome: string`.
- O link público (R12) não importa cifra, chave mestra, cofre nem clientes (`test/cifra-fronteira.test.ts`, K19). Só `cifra.ts` e `chave-mestra.ts` usam `createCipheriv` e `createDecipheriv`.

### Clientes e índice cego do telefone

`public.clientes` (`nome` e `telefone` cifrados, `telefone_indice`, RLS padrão, só `SELECT` e `INSERT`, `exigir_ator` e auditoria). O telefone é normalizado para E.164 (`normalizarTelefone`) antes de cifrar e indexar. Índice: `HMAC-SHA256(chave_indice, "telefone:v1:" + e164)`, 32 bytes, chave por empresa. `UNIQUE (empresa_id, telefone_indice)` e `acharOuCriarCliente` (`INSERT ... ON CONFLICT DO NOTHING`) garantem um cliente só por telefone, mesmo com chamadas simultâneas.

### Migração que exige tabela vazia

Converter texto em claro para bytea cifrado exige a chave mestra, que não está no banco. Por isso `20261221000002` **recusa rodar** se `agendamentos` ou a auditoria deles tiverem linhas (`agendamentos_com_dados`), e hoje só há dados de teste. Em testes o `test/global-setup.ts` já recria tudo do zero. Em desenvolvimento, recrie o banco de desenvolvimento e rode `pnpm db:migrate`. A conferência desliga `FORCE ROW LEVEL SECURITY` só durante a checagem (sem contexto de empresa o dono enxergaria 0 linhas e a conferência passaria em falso) e o liga de volta, na mesma transação (teste K20).

### Rotação da chave mestra, passo a passo

A aplicação sabe ler duas chaves mestras durante a troca; os **dados cifrados não mudam**, só o embrulho das DEKs.

1. Gere a nova: `openssl rand -base64 32`. Guarde-a no cofre de segredos (OCI Vault) antes de usar.
2. Configure a aplicação com `CHAVE_MESTRA` = nova e `CHAVE_MESTRA_ANTERIOR` = a que está em uso, e reinicie. A partir daí a aplicação desembrulha com as duas e embrulha só com a nova.
3. Rode `pnpm chave:rotacionar` (conecta como `zapat_owner`, `DATABASE_URL_OWNER`; mesmas duas variáveis). Reembrulha em lotes, cada um numa transação; é retomável e idempotente; pode rodar com a aplicação no ar. Imprime só contagens (`rotadas` e `restantes`), nunca chave.
4. Quando `restantes` for 0, retire `CHAVE_MESTRA_ANTERIOR` e reinicie. **Guarde a chave antiga** até todo backup anterior à rotação sair da retenção: um backup antigo só abre com a chave que o embrulhou.
5. Se `restantes` for maior que 0: há DEK embrulhada por uma chave que este processo não conhece (falta a chave certa em `CHAVE_MESTRA_ANTERIOR`) ou escrita por quem ainda usa a antiga. Corrija e rode de novo.

Não troque `CHAVE_MESTRA` sem passar por este procedimento: sem a chave que embrulhou as DEKs, `daEmpresa` falha com `chave_mestra_desconhecida` e nenhum dado cifrado se lê.

### Limites conhecidos

- **Perder a chave mestra é perder os dados cifrados.** Não há recuperação. Até a 1.6 ela vive em variável de ambiente (premissas, seção 6 prevê o OCI Vault); a cópia segura da chave, separada do backup do banco, é pendência para a 1.6 e para o checklist de produção.
- **O tamanho não é escondido:** o comprimento do texto cifrado revela o comprimento do texto (AES-GCM não preenche).
- **O id do registro não entra no AAD.** `remarcar` copia os bytes para outra linha, então amarrar ao id impediria isso. Risco residual: quem escreve no banco pode copiar um valor cifrado para outra linha da **mesma empresa e do mesmo campo**, e ele decifra. Empresa e campo diferentes falham (testes K3 e K4).
- **`zapat_app` lê a DEK embrulhada de qualquer empresa** (`chaves_da_empresa` recebe o id) e pode, **para uma empresa que ainda não tem chave**, gravar via `criar_chave_empresa` uma chave inválida. Efeito: **negação de serviço** para aquela empresa (a chave não desembrulha, `dado_ilegivel` ou erro do cofre), **não vazamento**: a DEK embrulhada não serve sem a chave mestra, que não está no banco. Uma aplicação comprometida já teria a chave mestra do ambiente, então esse limite não muda o pior caso (mesma regra da seção "Limite da RLS por contexto").
- **O índice cego usa sempre a DEK de menor versão** (a primeira), para o índice não mudar se um dia houver rotação da DEK. Consequência: a DEK da versão 1 nunca pode ser descartada.
- **Destruir uma chave não apaga backups antigos.** Apagar a chave de uma empresa torna ilegíveis os dados dela no banco **e nos backups** que a contenham, mas um backup que guarde a chave (ou a chave mestra) continua abrindo tudo. O prazo de retenção do backup é o prazo real de esquecimento.
- **Dado cifrado não se busca nem se ordena** pelo banco (só o telefone, pelo índice cego). Não existe busca por nome de cliente hoje.
- **A auditoria guarda o hexadecimal do cifrado**, não o texto: o histórico mostra que mudou, não o que mudou.

### Para testes

`prepararCifra(empresa)` (em `test/ajudantes/agenda.ts`, chamado por `semearEmpresa`) obtém o cifrador da empresa no mesmo cofre da aplicação e o guarda num Map do teste; `cifradoDeTeste(empresa, campo, texto)` e `decifradoDeTeste(...)` cifram e decifram de forma síncrona. Quem insere em `agendamentos` ou `clientes` direto no banco **precisa** cifrar (as restrições recusam texto em claro). `semearEmpresa(a, { semCifra: true })` não cria a chave (testes do primeiro uso). `test/cifra-varredura.test.ts` (K16) lê todas as tabelas como dono, sem RLS, e procura qualquer texto em claro ou material de chave.

## Marcar pelo link (fatia 1.3d)

Migração `20261222000001_marcar_pelo_link.sql`. Código: `src/db/link-marcacao.ts` (marcar, conferir horário, ler e cancelar e remarcar pelo código de gestão) e `src/db/link-resumo.ts` (contagem do dia para a tela do dono). Nenhum dos dois importa `agenda.ts`, `configuracao.ts`, `pool.ts` nem `pg` (override do biome e teste F3), e nenhum decifra (K21).

### Atores de sistema

`ATOR_LINK_PUBLICO = 00000000-0000-4000-8000-000000000001` (`src/dominio/atores.ts`). Não é uma conta: é o `app.ator_id` de toda gravação feita pelo link público, para a auditoria saber que veio do link. O `...0002` é o ator da secretária (seção "Secretária (fatia 1.5a)"). O trigger `agendamentos_1_ator_link` (BEFORE INSERT OR UPDATE, depois de `agendamentos_0_exigir_ator`) tem uma regra por operação, todas com SQLSTATE 42501:

- **INSERT, regra (a):** o ator do link só insere agendamento com `origem = 'link'` (`ator_link_fora_do_link`).
- **INSERT, regra (b):** `origem = 'link'` sem `remarcado_de_id` (uma marcação nova "pelo link") só é inserida pelo ator do link (`origem_link_sem_ator_link`). A remarcação feita no painel (com `remarcado_de_id`) passa, e a origem dela tem de ser igual à do original (`remarcacao_inconsistente`, em `app.agendamento_antes_de_inserir`). Assim um agendamento do link remarcado no painel continua "pelo link" e continua contando no limite do telefone.
- **UPDATE:** o ator do link só altera (cancela, remarca) linha cuja origem ATUAL é `link` (`ator_link_fora_do_link`). Qualquer outro ator altera (status e motivo) como sempre; a regra (b) não se aplica ao UPDATE. Nenhum ator muda `origem` nem `cliente_id` de um agendamento existente: `agendamento_transicao` (comparação do `to_jsonb` sem as colunas livres) recusa com `agendamento_imutavel`, até para o dono do banco (teste M19).

O trigger roda antes das CHECK (gatilhos BEFORE vêm primeiro), por isso uma origem inválida gravada pelo ator do link dá 42501, não 23514.

`ATOR_AVISOS = 00000000-0000-4000-8000-000000000003` (`src/dominio/atores.ts`, D21). É o ator de quem atualiza a fila `avisos_email` (reserva do envio e resultado). O banco não o conhece: nenhuma migração cita esse valor, e `app.exigir_ator()` só exige que exista um ator. A fronteira é o teste estático `test/avisos-fronteira.test.ts` (AV-F): o literal e `ATOR_AVISOS` só aparecem em `src/dominio/atores.ts` e `src/db/avisos-email.ts`. Uma migração futura pode fechar isso.

### Colunas e tabelas novas

| Objeto | O que é |
| --- | --- |
| `plataforma.links_agendamento.permitir_marcar` | `boolean NOT NULL DEFAULT false`. Desligada por padrão: o link só mostra horários até o dono ligar |
| `plataforma.links_agendamento.gestao_valida_desde` | `timestamptz NOT NULL DEFAULT now()`. Só avança (`clock_timestamp()`, trigger `links_agendamento_invalidar_gestao`, função `app.link_invalidar_gestao`) quando o código é trocado (`gerar_link`), o link passa de ligado para desligado ou `permitir_marcar` passa de ligado para desligado. Religar não o move. Ver "Invalidação dos links de gestão" |
| `agendamentos.origem` | CHECK `agendamentos_origem_valida` passou a aceitar `'painel'` e `'link'` |
| `agendamentos.cliente_id` | `uuid`, FK composta `agendamentos_cliente_fk (empresa_id, cliente_id)` para `clientes(empresa_id, id)`. CHECK `agendamentos_link_tem_cliente`: `origem = 'link'` exige `cliente_id` |
| Índices | `agendamentos_cliente_idx` (limite de futuros por telefone) e `agendamentos_link_criado_idx` (contagem do dia) |
| `public.agendamentos_gestao` | Uma linha por agendamento marcado pelo link: `agendamento_id` (PK), `empresa_id`, `token_hash bytea` (SHA-256, 32 bytes, `UNIQUE (empresa_id, token_hash)`). RLS e FORCE RLS. `GRANT SELECT, INSERT` apenas: não se altera nem se apaga. **Sem auditoria** (a linha é segredo derivado; o agendamento já é auditado). Trigger `agendamentos_gestao_valida` recusa (23514 `gestao_invalida`) quem não é o ator do link ou aponta agendamento que não seja `origem = 'link'` e `confirmado` |
| Remarcação | `app.agendamento_antes_de_inserir()` agora também trata como inconsistente a cópia que muda `cliente_id` ou `origem` do agendamento de origem (`remarcacao_inconsistente`) |

### Código de gestão

128 bits aleatórios (`gerarCodigoLink`, 22 caracteres base64url). Só o SHA-256 (`hashToken`) vai ao banco; o código em claro existe só na resposta da marcação e na URL do cliente. Cada remarcação gera um código novo (o antigo passa a valer como "remarcado"). A gestão **depende** do endereço do link e da opção: gerar novo endereço, desligar o link ou desligar "permitir marcar" invalida os códigos (a leitura passa por `plataforma.marcacao_do_link`, que exige link ligado e `permitir_marcar`).

### Invalidação dos links de gestão (`gestao_valida_desde`)

Decisão aprovada pelo Felipe: gerar endereço novo, desligar o link e desligar "permitir marcar" matam **de vez** todos os códigos de gestão que já existem, e religar **não** os revive. Como funciona:

- `plataforma.links_agendamento.gestao_valida_desde` guarda o instante da última invalidação (relógio do banco). Um trigger `BEFORE UPDATE` (`links_agendamento_invalidar_gestao`) o atualiza com `clock_timestamp()` quando o código muda, quando `ativo` vai de `true` para `false` ou quando `permitir_marcar` vai de `true` para `false`. Por ser trigger, vale também para `gerar_link`, `definir_link_ativo`, `definir_marcar_link` e para uma alteração feita direto no banco.
- `plataforma.marcacao_do_link` devolve o instante junto com `empresa_id` e `mostrar_precos` (`MarcacaoDoLink.gestaoValidaDesde`). Ele é **texto opaco** (`timestamptz::text`, com microssegundos): a rota o repassa SEM conversão. Passar por `Date` perderia os microssegundos e deixaria a comparação frouxa.
- `gestaoPorToken(empresa, token, mostrarPrecos, gestaoValidaDesde)`, `cancelarPeloLink(empresa, token, gestaoValidaDesde)` e `remarcarPeloLink(empresa, token, destino, tokenNovo, gestaoValidaDesde)` só aceitam o registro de `agendamentos_gestao` com `criado_em > gestaoValidaDesde` (o `criado_em` é o `now()` do banco). Token mais velho é tratado como inexistente (`null`, a rota responde 404), igual a token desconhecido, de outra empresa ou fora do formato. Instante ilegível também dá `null`.
- A comparação é **estrita**: se os dois instantes coincidirem, a invalidação vence.
- Religar o link ou "permitir marcar" não move o instante: o token antigo continua morto; o criado depois da religação vale. Preços, salvar o mesmo valor e ligar o que já está ligado não invalidam.
- `marcarPeloLink` não recebe o instante (repetir um token já gravado devolve `repetido: true` sem dado novo; a página de gestão desse token responderá 404). `remarcarPeloLink` repete a regra no atalho do duplo clique: com o token antigo invalidado, o resultado é `null`, nunca "repetido".
- A janela de corrida (uma marcação que já passou pela rota no instante exato em que o dono invalida) é aceita: o token dela nasce depois do instante e vale, e o agendamento é legítimo.

### Funções em `plataforma` (SECURITY DEFINER, regras 1 a 6)

| Função | Para que serve |
| --- | --- |
| `marcacao_do_link(p_codigo text)` | Como `empresa_do_link`, mas só devolve o link com `permitir_marcar`. Devolve `empresa_id`, `mostrar_precos` e `gestao_valida_desde` |
| `permite_marcar_link(p_sessao_hash bytea)` | Estado da opção para a tela do dono (NULL sem link). Usa `gestor_da_sessao` |
| `definir_marcar_link(p_sessao_hash bytea, p_permitir boolean)` | Liga ou desliga a opção. Audita `{permitir_marcar}` em `public.auditoria`; mesmo valor não grava linha; parâmetro NULL dá 22023 |

### Como marcar com segurança (resumo)

Tudo numa transação de `comEmpresa(..., { atorId: ATOR_LINK_PUBLICO })`, depois de obter o cofre (cofre antes de `comEmpresa`):

1. Idempotência: se o hash do código já existe, devolve o agendamento já feito (`repetido: true`).
2. Empresa ativa (`FOR SHARE`, confere ativa). Depois vem a **1ª conferência da condição**: o serviço é lido sem trava e comparado com o que a página mostrou (`visto`: a condição e se a empresa mostra preços). Se mudou, trava o profissional (`FOR UPDATE`), relê a idempotência (se o pedido já foi gravado, `repetido`) e recusa com `condicao_mudou`. Ela vem antes de qualquer consulta por telefone e antes do SAVEPOINT: a recusa de condição não depende do telefone, e a resposta não pode dizer se o WhatsApp já tem agendamentos. A espera na trava do profissional existe para o clique gêmeo que já passou por esta conferência e ainda não gravou: sem ela, este clique leria "nada foi reservado" com a reserva feita.
3. `SAVEPOINT marcacao_link`: numa recusa, `ROLLBACK TO SAVEPOINT` desfaz o cliente novo ou a remarcação pela metade sem destruir a conexão; depois repete-se a checagem de idempotência (clique duplo simultâneo devolve o mesmo resultado, não recusa).
4. Dentro do SAVEPOINT, nesta ordem: cliente (achar ou criar, com `pg_advisory_xact_lock(7301, hashtext(cliente_id))`); limite de futuros (agendamentos de origem `link` futuros do cliente; ao chegar em `LIMITE_FUTUROS_LINK_POR_TELEFONE` (2), recusa) e, se o serviço cobra online, limite de propostos (`LIMITE_PROPOSTOS_POR_CLIENTE`, 2); conexão do Mercado Pago (`FOR SHARE`, só se cobra online); profissional (`FOR UPDATE`). Na releitura do serviço, já com o profissional travado, vem a **2ª conferência**, sobre a linha cujo preço vai ao INSERT e à cobrança: se mudou, desfaz o SAVEPOINT (cliente novo inclusive), relê a idempotência e devolve `condicao_mudou`. A ordem das travas é a do código (empresa, cliente, conexão do Mercado Pago se cobra online, profissional; em remarcar, empresa, profissional e linha do agendamento); a 1ª conferência só toma a empresa e o profissional e não toma nada depois, então não há ciclo.
5. Horário: o mesmo predicado da grade pública, `app.horarios_livres(prof, duração, dia, NULL, clock_timestamp(), 15)` com `inicio` igual ao pedido e dia entre hoje e hoje + 59, **da empresa ativa** (empresa inativa não tem dia, então nunca há horário livre); antes de ir ao banco, `inicio` fora da janela sã (agora menos 1 dia até agora mais 62 dias) é recusado com a recusa neutra nas três operações (`marcarPeloLink`, `horarioLivreNoLink`, `remarcarPeloLink`); depois o INSERT, onde R1 (`agendamentos_sem_sobreposicao`) é a barreira final.
6. O módulo nunca lê `e.message`: só `code` e `constraint`. 23P01 e 23514 sem constraint viram recusa; 23514 com constraint é bug (`ErroLinkMarcacao("erro_interno")`). Em `marcarPeloLink`, a única recusa com motivo é `condicao_mudou` (as duas conferências); toda outra é `{ ok: false }` sem motivo (R12 colapsado na estrutura do tipo).

A cifra (`prepararCliente` e o nome do agendamento) roda dentro do mesmo tratamento de erro do módulo: qualquer falha vira `ErroLinkMarcacao("erro_interno")`, sem texto em claro. `remarcarPeloLink` com token fora do formato devolve `null` (como cancelar e a gestão); o token novo ruim ou igual ao atual é recusa neutra. `gestaoPorToken` devolve também `servicoId` e `profissionalId` (não são segredo: já aparecem na URL da grade pública), para a tela de remarcar montar a grade.

Cancelar é um UPDATE atômico (status `cancelado`, sem motivo; `motivo_cancelamento` fica NULL). Remarcar exige o mesmo serviço e a mesma duração, e cria a linha nova copiando os bytes cifrados do nome, `cliente_id`, `origem` e preço (nada é decifrado).

### Leitura da agenda do painel

`Agendamento` (em `src/db/agenda.ts`) ganhou `origem` e `clienteTelefone` (decifrado do cliente ligado; falha vira `dado_ilegivel`). `remarcar` do painel copia `cliente_id` e `origem`.

### Rotas públicas (PR B)

As rotas em `src/web/rotas/link-marcacao.ts` chamam só `plataforma.marcacaoDoLink(codigo)` (a empresa, se mostra preços e `gestaoValidaDesde`, que segue sem conversão para `gestaoPorToken`, `cancelarPeloLink` e `remarcarPeloLink`) e as funções de `db/link-marcacao.ts`; nada de SQL novo. A hora e o dia da revisão vêm de `gradeDoDia` (o horário só aparece se for um candidato livre da grade do dia pedido). A contagem do painel usa `contarMarcacoesDoLinkHoje`. Nenhuma função nova no banco; `semTokenCsrf` (em `contexto.ts` e `protecao.ts`) é só da camada web.

### Reversão

A migração só adiciona (coluna com valor padrão, tabela nova, funções, trigger, constraints) e não exige tabela vazia. O bloco `down` é vazio, como nas demais: reverter é recriar o banco de desenvolvimento. **Não reverter o código mantendo o esquema novo**: o código antigo não conhece `cliente_id` obrigatório para `origem = 'link'` nem o trigger do ator do link.

### Para testes

`test/ajudantes/link-marcacao.ts` (`mundoLink`, `permitirMarcar`, `semearAgendamentoDoLink`, `agendamentosDe`, `clientesDe`, `gestoesDe`, `auditoriaDe`). `test/link-marcacao-banco.test.ts` (M1 a M19; `linkDe(a)` aceita o instante da invalidação como último argumento opcional e, sem ele, usa o atual do link da empresa; os testes de M17 passam o instante explícito), `test/link-marcacao-concorrencia.test.ts` (MC1 a MC10: inclui remarcar×remarcar no mesmo horário, link×painel no mesmo agendamento, remarcar×marcar e marcar×marcar no mesmo horário; usa `DB_POOL_MAX=30`) e `test/link-marcacao-fronteira.test.ts` (F3 a F5).

## Secretária (fatia 1.5a)

Migração `20261223000001_secretaria.sql`. Código: `src/db/secretaria-agenda.ts` (o que a secretária faz com a agenda), `src/db/secretaria-conversas.ts` (conversa, mensagens, vez do turno, histórico do modelo, custo, chamar o dono) e `src/db/secretaria-config.ts` (configuração da atendente), mais `src/dominio/secretaria.ts` (limites, listas fechadas, custo em inteiros). Esta é a parte "banco e regras": o laço do modelo, as ferramentas e as telas vêm depois (PRs B e C), sem tocar no que está aqui.

### Ator de sistema da secretária

`ATOR_SECRETARIA = 00000000-0000-4000-8000-000000000002` (`src/dominio/atores.ts`). Passa a valer o que a seção "Atores de sistema" acima chamava de reservado. Todo gravar da secretária usa `comEmpresa(..., { atorId: ATOR_SECRETARIA })`, qualquer que seja o canal (simulador ou WhatsApp): a origem do agendamento diz **quem** marcou (`'secretaria'`), não por onde a conversa chegou. Não é conta, não existe em `plataforma.contas`. O trigger `agendamentos_2_ator_secretaria` (depois de `agendamentos_1_ator_link`; função `app.agendamento_ator_secretaria`) tem três regras, todas 42501:

- **INSERT:** o ator da secretária só insere `origem = 'secretaria'`, exceto a remarcação (com `remarcado_de_id`), que mantém a origem do original (`ator_secretaria_fora_da_secretaria`).
- **INSERT:** `origem = 'secretaria'` sem `remarcado_de_id` só é inserida por esse ator (`origem_secretaria_sem_ator`).
- **UPDATE:** o ator da secretária só altera agendamento que tem `cliente_id` (`ator_secretaria_sem_cliente`): nunca um compromisso sem cliente nem um agendamento "solto" do painel.

`agendamentos.origem` passou a aceitar `'painel'`, `'link'` e `'secretaria'` (CHECK `agendamentos_origem_valida`); `'secretaria'` exige `cliente_id` (CHECK `agendamentos_secretaria_tem_cliente`). Na leitura (`src/db/agenda.ts`) só mudou o tipo de `origem`.

### Tabelas novas (todas com RLS + FORCE e `app.exigir_ator()`)

Toda gravação exige ator (sem ator: 42501 `ator_obrigatorio`). Nenhuma tabela tem `DELETE`.

| Tabela | O que guarda | Privilégios do app |
| --- | --- | --- |
| `secretaria_config` | Uma linha por empresa: `nome_atendente` (letras, espaço, apóstrofo e hífen, até 40), `tom` (`formal` ou `informal`), `informar_precos`, `informacoes_negocio` (até 4.000, em claro: não é dado pessoal), `versao`. Sobe de versão só quando algo muda de verdade (`app.secretaria_config_versao`) e tem auditoria. O ator da secretária é recusado (`secretaria_nao_configura_a_si`, `app.secretaria_config_ator`) | SELECT, INSERT, UPDATE nas 4 colunas editáveis |
| `conversas` | Uma por telefone e canal dentro de uma janela de 24 horas (`janela_fim = aberta_em + 24 h`, CHECK). Telefone cifrado (`conversas.telefone`) mais índice cego (`telefone_indice`, o mesmo de `clientes`), modelo atual, motivo e momento da subida de modelo, contadores, custo (nano-USD e microcentavo), `conta_na_cota` e `excedente`, estado (`ativa` ou `precisa_do_dono`), vez do turno (`turno_id`, `turno_desde`), `desfecho` | SELECT, INSERT, UPDATE em 16 colunas (estado, vez, contadores, custo, modelo, cliente, desfecho, alerta) |
| `mensagens` | O que foi dito: `seq` por conversa, autor (`cliente` ou `secretaria`), texto cifrado (`mensagens.texto`), `id_externo` (id da Meta, `UNIQUE (empresa_id, id_externo)`: base da R6), `processada_em` | SELECT, INSERT, UPDATE só em `processada_em` (e só uma vez) |
| `historico_modelo` | O que vai para a API, cifrado (`historico_modelo.blocos`, até 256 KB): `seq`, papel (`user`, `assistant` ou `system`; ver "Aviso das guardas como mensagem de sistema") | SELECT, INSERT (só cresce) |
| `propostas_agendamento` | R5: a proposta de marcar, remarcar ou cancelar. Vale 15 minutos (CHECK `propostas_validade_15min`), **não ocupa a agenda** (o status `proposto` de `agendamentos` é da cobrança na reserva, não da proposta), uma aberta por conversa (índice único parcial `propostas_uma_aberta_idx`). Nome do cliente cifrado (`propostas_agendamento.cliente_nome`). Estados: `aberta`, `confirmada`, `substituida`, `vencida`, `indisponivel` | SELECT, INSERT, UPDATE em `estado`, `agendamento_id` e `resolvida_em` |
| `chamadas_modelo` | Uma linha por chamada ao modelo: modelo, esforço, motivo, tokens, custo (`custo_nano_usd`, câmbio, `custo_microcentavos`), `stop_reason`, `erro` (só `[a-z_]{1,40}`), duração. CHECK `chamadas_modelo_custo_coerente`: `micro = teto(nano * câmbio / 1000)` | SELECT, INSERT (só cresce) |
| `avisos_dono` | `precisa_do_dono` (com motivo e resumo cifrado `avisos_dono.resumo`), `cota_80` e `cota_100` (por mês, sem dado pessoal). Um aviso de cota por tipo e mês (`avisos_dono_cota_mes_idx`) e um `precisa_do_dono` aberto por conversa (`avisos_dono_um_aberto_idx`). Com auditoria | SELECT, INSERT, UPDATE em `resolvido_em` e `resolvido_por` |

`empresas.cota_conversas_mes` (`integer`, CHECK maior que zero, `NULL` = sem cota) é definida só por quem dá o plano: o app **não** tem UPDATE nela.

Triggers de transição (23514 sem constraint, mesmo para o dono do banco): conversa (o modelo muda uma vez, com `subiu_em`; custo, `mensagens_cliente` e `excedente` só crescem; `cliente_id` não troca depois de definido; o alerta de custo e o desfecho não se desfazem), proposta (só sai de `aberta`, nunca volta; confirmar depois dos 15 minutos vira `proposta_vencida`; `vencida` só depois do prazo; o resto da linha é imutável), mensagem (nasce não tratada; tratada não muda) e aviso (resolvido uma vez).

### Fronteira da secretária (R12)

`secretaria-agenda.ts` nunca sabe **por que** um horário não está livre. Importa só `com-empresa`, `chaves`, `clientes`, `disponibilidade` e `dominio/*` (o Biome proíbe `db/agenda`, `db/configuracao`, `db/pool` e `pg` em `src/db/secretaria-*.ts` e em `src/secretaria/**`, e o teste SF1 confere o grafo). Não usa `app.ocupacao`, `motivo_fora_da_agenda`, `p_ignorar`, título, descrição nem observação, e nunca lê `.message` de erro: só `code` e `constraint` (teste SF2). Os horários vêm de `gradeDoDia` (só os `livre`, no máximo 40) e a checagem de horário é `horarioLivreNaTransacao`, o **mesmo predicado** do link (movido de `link-marcacao.ts` para `disponibilidade.ts`, SQL idêntico; a secretária e o link nunca divergem). Toda recusa tem resultado tipado e fechado (`indisponivel`, `limite_agendamentos`, `nao_encontrado`...), igual para compromisso pessoal, agendamento, pausa, antecedência ou serviço que não cabe.

Nenhuma função recebe empresa, telefone ou cliente "vindos do modelo": tudo vem de `ContextoConversa` (montado pelo backend a partir da conversa). O cliente é **sempre** o do telefone da conversa, achado pelo índice cego; o `clienteId` do contexto é ignorado (campo herdado; sua remoção é só de limpeza). As funções de agenda exigem a conversa `ativa` e com a janela aberta (R8: depois de chamar o dono, a secretária não mexe mais na agenda até o dono liberar). As **leituras** (`servicosDaSecretaria`, `horariosDaSecretaria`) conferem a mesma conversa (`conversaValida`) e a empresa ativa antes de listar: contexto forjado (conversa de outra empresa, inexistente, com outro telefone, fechada ou que já chamou o dono) ou empresa inativa devolve lista vazia.

**As gravações da agenda conferem a vez do turno.** `proporMarcacao`, `proporRemarcacao`, `proporCancelamento` e `confirmarProposta` recebem a `VezDoTurno` (mesma forma de `Vez` de `secretaria-conversas.ts`, redeclarada para não importar esse módulo: SF1) e, como **primeira** coisa da transação, conferem na linha da conversa que o `turno_id` ainda é o dela, que `turno_desde` tem menos de 3 minutos (relógio do banco) e que `estado = 'ativa'`, com `FOR NO KEY UPDATE` na linha (a mesma trava de `comVez`). Vez de outra conversa ou empresa, com turno que não é uuid, trocada, vencida ou conversa que virou `precisa_do_dono` (inclui a corrida com `chamarDono`, R8): `ErroSecretariaAgenda("vez_perdida")` e nada é gravado (sem proposta, agendamento nem cliente novo). Entrada inválida ainda devolve `dado_invalido` antes de qualquer consulta. Empresa inativa: `propor*` dá `dado_invalido` e `confirmarProposta` dá `indisponivel` (a proposta vira `indisponivel`, sem agendamento nem cliente novo).

**Remarcar pela secretária um agendamento que veio do link** mantém a origem `link`, mas **não cria** `agendamentos_gestao` para a linha nova (igual à remarcação do painel): o código de gestão antigo do cliente deixa de valer para ações (a linha a que ele aponta vira `remarcado`, e o link mostra só "remarcado") e o cliente não recebe link novo para a marcação nova; quem quiser mudar de novo fala com a secretária ou com o dono.

### Ordem de travas na confirmação

Conversa (`FOR NO KEY UPDATE`, a vez do turno), proposta (`FOR UPDATE`), empresa (`FOR SHARE`, ativa), `SAVEPOINT`, cliente (achar ou criar), trava consultiva `7301` do cliente (a mesma do link), profissional (`FOR UPDATE`), alvo da remarcação ou cancelamento (`FOR UPDATE`). O limite de 4 agendamentos futuros de origem `secretaria` por cliente é conferido sob a trava `7301`. Uma confirmação recusada desfaz o `SAVEPOINT` (sem cliente novo nem remarcação pela metade) e deixa a proposta `indisponivel`. Confirmar de novo uma proposta confirmada devolve o mesmo resultado (`repetido: true`).

Por que a conversa vem primeiro e é `FOR NO KEY UPDATE`: é a ordem de `comVez` (conversa antes de tudo), então nenhum fluxo pega a conversa depois de empresa, cliente, profissional ou agendamento, e propor e confirmar não se cruzam (os dois pegam conversa e só depois proposta). `FOR NO KEY UPDATE` conflita com o `UPDATE` do `estado` de `chamarDono` (que serializa a agenda com a chamada do dono) e com as outras gravações do turno, mas não com o `FOR KEY SHARE` das chaves estrangeiras (`propostas_agendamento`, `mensagens`) nem com a leitura; um `FOR KEY SHARE` não serviria, porque não conflita com esse `UPDATE` e deixaria a corrida aberta. O painel e o link não tocam na conversa. Teste: `S6b` (chamar o dono e confirmar ao mesmo tempo, sem impasse).

Classes de trava consultiva: `7301` cliente (compartilhada com o link), `7302` conversa (abrir conversa do mesmo telefone e `seq` de `mensagens` e `historico_modelo`), `7303` contagem da cota do mês da empresa. Ordem entre elas: `7302` e depois `7303`.

### Cifra dos campos novos

Campos novos em `CampoCifrado`: `conversas.telefone`, `mensagens.texto`, `historico_modelo.blocos`, `propostas_agendamento.cliente_nome` e `avisos_dono.resumo`. O cofre é obtido **antes** de `comEmpresa` e a decifragem acontece fora da transação. O campo entra na AAD, então bytes não se copiam de um campo para outro: na confirmação o módulo decifra o nome da proposta e o telefone da conversa e cifra de novo como `clientes.nome`, `clientes.telefone` e `agendamentos.cliente_nome`. Falha ao decifrar é o erro fechado `dado_ilegivel` (sem texto), e a confirmação não grava nada. Remarcar copia os bytes do nome do agendamento original (mesmo campo, nada é decifrado).

### Vez do turno

`conversas.turno_id` e `turno_desde` são uma concessão de 3 minutos (`pegarVez`). Toda escrita do turno (mensagem da secretária, histórico, chamada ao modelo, subida de modelo, contadores, chamar o dono, marcar mensagens como tratadas e, em `secretaria-agenda.ts`, propor e confirmar agendamentos) confere a vez dentro da transação, com `FOR NO KEY UPDATE` na linha da conversa (que não bloqueia a chegada de mensagens novas), e sem ela lança `ErroSecretaria("vez_perdida")` sem gravar nada.

### Cota de conversas (R11)

`empresas.cota_conversas_mes`. Conversa de teste (simulador, telefone `+99900` mais 8 dígitos) **nunca** conta (`conta_na_cota = NOT teste`, CHECK). A contagem é em TypeScript, sob a trava `7303`, no mês do fuso da empresa: `n > cota` marca `excedente` (segue atendendo; fica para a fatura seguinte); `n * 100 >= cota * 80` cria o aviso `cota_80` e `n >= cota` o `cota_100`, um de cada por mês (`ON CONFLICT DO NOTHING` no índice único). Sem cota (`NULL`), nada é contado nem avisado.

### Custo em inteiros (R13)

Nada de ponto flutuante: `custo_nano_usd` (bigint) e `custo_microcentavos` (bigint), `micro = teto(nano * câmbio / 1000)` em `BigInt` (`microcentavosDeNano`), com o câmbio (centavos por dólar) gravado na chamada. O CHECK do banco confere a mesma conta. As colunas bigint são lidas como texto e convertidas para `BigInt` (valores acima de 2^53 voltam exatos). A soma das chamadas é igual ao custo da conversa, e o custo só cresce.

No código da secretária (PR B) o custo de cada chamada sai de `custoNanoUsd(modelo, uso)` (`src/secretaria/precos.ts`): preço por token em nano-dólar (inteiro, bigint), com a faixa de prompt longo do Haiku (acima de 100 mil tokens, contando as leituras e escritas de cache). Uma chamada cuja vez já tinha acabado entra por `registrarChamadaTardia` (só números), para o custo nunca ficar fora do teto.

### Aviso das guardas como mensagem de sistema (PR C)

Migração `20261224000001_historico_papel_system.sql`: só troca o CHECK `historico_modelo_papel_valido` para aceitar também `'system'` (afrouxa; não converte dado nem muda privilégio, e a tabela segue só com SELECT e INSERT). O código anterior continua valendo (ele só grava `user` e `assistant`).

O aviso das guardas de saída (`AVISO_AO_MODELO`) deixa de ir como mensagem `user` com o prefixo "[aviso do sistema]" e vai como `{role: "system"}` dentro de `messages` (Haiku 5.5 e Sonnet 5.5, sem beta). Regras da API que o laço respeita: a mensagem de sistema vem logo depois de uma `user`, é a última ou é seguida por uma `assistant`, nunca é a primeira, só leva texto. Por isso a resposta que a guarda barrou **não entra no histórico** (o laço só grava a `assistant` depois das guardas): o histórico fica `[..., user, system, assistant(corrigida)]` e a chamada seguinte começa byte a byte com a anterior (só cresce). Se o turno acaba com o aviso por último (barrada duas vezes e o dono foi chamado, ou outra saída), o laço fecha o histórico com a mensagem fixa que o cliente recebeu, como `assistant`, para a próxima mensagem do cliente (depois de o dono liberar a conversa) não deixar `system` seguida de `user` (400 na API). Se o processo caiu ou a vez venceu com o aviso por último, o turno seguinte fecha com o texto neutro `TEXTO_RESPOSTA_NAO_ENVIADA` ("(resposta anterior não enviada)"), porque o cliente não recebeu nada. O parâmetro `avisoDasGuardas` (`system`, padrão, ou `user`, o comportamento do PR B) existe só para a suíte comparar os dois.

Suíte de conversas reais: `pnpm secretaria:suite` (`scripts/secretaria-suite.ts`, `suite/**`). Chama a API de verdade (custa dinheiro; nunca roda no CI) e usa só o banco de testes (nome termina em `_teste`), zerado e migrado de novo a cada rodada. Sem `ANTHROPIC_API_KEY` imprime "Suíte pulada: ANTHROPIC_API_KEY não definida." e sai com 0. Testes: `test/secretaria-sistema.test.ts` e `test/secretaria-suite.test.ts`.

### Telas do painel (PR C)

Rotas em `src/web/rotas/secretaria.ts` (configuração, avisos, custos) e `src/web/rotas/secretaria-simulador.ts` (simulador), com peças comuns em `src/web/secretaria-comum.ts`. Leituras novas do painel em `src/db/secretaria-painel.ts` (avisos pendentes, contagem do início do painel, aviso de cota, conversas recentes com custo, agendamentos vindos do simulador); todas por `comEmpresa` (RLS) e com `empresa_id` da sessão. Um aviso cujo resumo ou telefone não decifra aparece como "resumo indisponível" ou "telefone indisponível", sem derrubar a lista. `liberarConversa`, `custoDaConversa` e `usoDoMes` não conferem papel: as rotas conferem antes (dono ou administrador atuando; custo só administrador atuando). Testes: `test/secretaria-painel-config.test.ts`, `test/secretaria-painel-simulador.test.ts`, `test/secretaria-painel-avisos.test.ts`.

### Para testes

Telefone de teste do simulador: `novoTelefoneDeTeste()` (prefixo `+99900`). `test/ajudantes/secretaria.ts` (`secretariaDe`, `mundoSecretaria`, `abrirConversa`, `vezDe` (a vez do turno guardada por conversa, exigida por propor e confirmar), `guardarVez`, `propor`, `confirmar`, `proporEConfirmar`, `marcarPelaSecretaria`, `inserirConversaDireta`, `definirCota`, `envelhecerProposta`, `envelhecerVez`, `deslocarJanela`...). Arquivos: `test/secretaria-banco.test.ts` (catálogo, isolamento, ator e propostas), `test/secretaria-agenda.test.ts` (grade, R2, R8, R10, limite de 4, R12, cifra), `test/secretaria-conversas.test.ts` (cota, conversa, mensagens, vez, histórico, chamar o dono, custo, cifra, configuração), `test/secretaria-concorrencia.test.ts` (usa `DB_POOL_MAX=30`), `test/secretaria-dominio.test.ts` e `test/secretaria-fronteira.test.ts` (SF1 a SF4). O PR B acrescentou `test/secretaria-modelo.test.ts` (preços e adaptador com `fetch` falso), `test/secretaria-regras.test.ts` (regras puras), `test/secretaria-ferramentas.test.ts`, `test/secretaria-laco.test.ts` e `test/secretaria-modelo-laco.test.ts` (o laço com o modelo falso) e `test/secretaria-laco-banco.test.ts` (`seqsDasMensagens`, `registrarChamadaTardia`, `lerDadosDaEmpresa`).

### Reversão

A migração só adiciona (coluna com valor padrão, tabelas novas, funções, triggers, constraints) e não exige tabela vazia; o bloco `down` é vazio, como nas demais. **Não reverter o código mantendo o esquema novo**, nem o contrário: o código antigo não conhece `origem = 'secretaria'` nem o trigger do ator da secretária.

## Financeiro (fatia 2.5a)

Migração `20261225000001_financeiro.sql`. Código: `src/dominio/dinheiro.ts` (soma, rateio, porcentagem em pontos-base, formatação), `src/dominio/financeiro.ts` (listas fechadas, categorias prontas, limites, `Solicitante`), `src/db/financeiro.ts` (lançar, receber atendimento, pagar conta, desfazer, balanço, atendimentos do dia) e `src/db/financeiro-cadastros.ts` (categorias do dono, contas fixas, contas avulsas, taxas). Só "banco e regras": rotas e telas são da 2.5b.

### Tabelas (todas com RLS + FORCE, `app.exigir_ator()`, auditoria e chave estrangeira composta `(empresa_id, x_id)`)

| Tabela | O que guarda | O app pode |
| --- | --- | --- |
| `lancamentos` | cada entrada e saída de dinheiro, em centavos inteiros (1 a 100.000.000) | só SELECT e INSERT (R14) |
| `categorias_financeiras` | categorias criadas pelo dono (as prontas são chaves no código e no CHECK) | SELECT, INSERT, UPDATE de `nome` e `ativa` |
| `contas_fixas` | molde da conta que se repete todo mês (nada é gravado antes do "Paguei") | SELECT, INSERT, UPDATE das colunas editáveis |
| `contas_avulsas` | conta única a pagar, com descrição cifrada; a situação (aberta, atrasada, paga, cancelada) é derivada dos lançamentos | SELECT, INSERT, UPDATE de dados e `cancelada_em` |
| `financeiro_config` | taxa do cartão de débito e de crédito em pontos-base (1,99 % = 199) | SELECT, INSERT, UPDATE das taxas |

### Lançamento é só INSERT (R14)

O trigger `lancamentos_3_imutavel` recusa UPDATE e DELETE (constraint `lancamento_imutavel`) até para o dono do banco; o app também nem tem o privilégio. Errou? **Desfazer** grava uma linha com `estorno_de` apontando o original. O trigger `lancamentos_2_inserir` copia tudo do original (tipo, valor, **data**, forma, categoria, vínculos, `vez`), então o estorno cai no mesmo dia e no mesmo grupo e o balanço soma original mais estorno igual a zero em todo recorte. O que o app informa no estorno é só o original e o motivo (cifrado). Regras do banco:

- um original só é desfeito uma vez (`lancamentos_estorno_de_key`);
- não se desfaz um desfazer (`lancamentos_estorno_de_original`);
- a taxa do cartão não se desfaz sozinha (`lancamentos_taxa_com_a_entrada`); desfazer a entrada desfaz a taxa na mesma transação (trigger `lancamentos_estornar_taxa`, o serviço devolve `taxaEstornoId`).

### Coluna `vez` e "um pagamento ativo"

`vez` é calculada pelo trigger (quantos lançamentos não estorno o vínculo já teve, mais 1) e só existe para lançamento com vínculo (atendimento, conta fixa com mês, conta avulsa). Índices únicos parciais (`lancamentos_atendimento_vez_key`, `lancamentos_conta_fixa_vez_key`, `lancamentos_conta_avulsa_vez_key`) mais a checagem `lancamentos_vinculo_ativo` (23505) garantem **um só pagamento ativo** por atendimento, por conta fixa e mês e por conta avulsa, inclusive com dois cliques ao mesmo tempo. Desfazer libera: o pagamento seguinte é a vez 2. A conta avulsa é travada com `FOR SHARE` e o trigger `contas_avulsas_3_sem_pagamento` fecha a corrida entre pagar e cancelar (`contas_avulsas_paga`, `lancamentos_conta_indisponivel`).

### Taxa do cartão

Entrada em débito ou crédito com taxa configurada grava, na mesma transação, uma saída `taxa_cartao` ligada à entrada (`taxa_de`, `taxa_bp`). O banco confere o valor (`lancamentos_taxa_exata`): `(valor * bp + 5000) / 10000` em inteiro, a mesma conta de `pct` no TypeScript (arredonda a metade para cima). Taxa em branco, zero ou que arredonda a zero não grava nada. O lançamento antigo guarda a taxa que valia; mudar a configuração não mexe nele.

### Mapa constraint para motivo (o serviço só olha `code` e `constraint`, nunca `.message`)

| Constraint | Código | Motivo devolvido |
| --- | --- | --- |
| `lancamentos_vinculo_ativo`, `lancamentos_atendimento_vez_key` | 23505 | `ja_recebido` (atendimento) ou `ja_pago` (conta) |
| `lancamentos_conta_fixa_vez_key`, `lancamentos_conta_avulsa_vez_key` | 23505 | `ja_pago` |
| `lancamentos_conta_indisponivel` | 23514 | `conta_cancelada` |
| `lancamentos_pedido_key` (2.5b-1) | 23505 | `ja_lancado` |
| `lancamentos_categoria_fk` | 23503 | `categoria` |
| `lancamentos_agendamento_fk`, `lancamentos_conta_fixa_fk`, `lancamentos_conta_avulsa_fk` | 23503 | `nao_encontrado` |
| `lancamentos_estorno_de_key` | 23505 | desfazer: `ja_desfeito` |
| `lancamentos_estorno_de_original` | 23514 | desfazer: `e_um_desfazer` |
| `lancamentos_taxa_com_a_entrada` | 23514 | desfazer: `desfaca_a_entrada` |
| `lancamentos_estorno_de_fk` | 23503 | desfazer: `nao_encontrado` |
| qualquer outra | | `ErroFinanceiro("erro_interno")` com a causa só em `cause` |

### R15: o financeiro é do dono

O banco não conhece o papel (ele não está no contexto da transação). A trava é o serviço: toda função recebe um `Solicitante` (`contaId`, `papel`, `empresaId`) e `exigirAcesso` lança `ErroFinanceiro("sem_acesso")` **antes** de qualquer consulta, cofre ou chamada ao simulador, para funcionário, administrador sem empresa em atuação e papel desconhecido (falha fechada). A 2.5b-1 liga a rota e a guarda a esse serviço: `exigirFinanceiro` (`src/web/guarda-financeiro.ts`), com o 404 igual ao do sistema para quem não pode (subseção abaixo). Os atores de sistema (link público, secretária) são barrados no banco (`app.financeiro_ator_pessoa`): só conta de pessoa grava. Testes: `test/financeiro-papel.test.ts`.

**Regra para quem escrever telas depois:** toda leitura de `public.auditoria` para funcionário precisa filtrar as cinco tabelas do financeiro, senão a auditoria vaza valores.

### Cifra

`lancamentos.descricao` (e o motivo do desfazer) e `contas_avulsas.descricao` são `bytea` cifrados (`CampoCifrado` novos; versão 1; 34 a 633 bytes nos lançamentos, 34 a 393 nas contas). Nomes de categoria e de conta fixa ficam em claro. O cofre é chamado **antes** de `comEmpresa`, cifra-se antes de abrir a transação e decifra-se depois de fechá-la; descrição que não decifra vira `ErroFinanceiro("dado_ilegivel")`.

### Balanço

Sempre calculado, nunca guardado. Regime de caixa: vale a `data` do lançamento (dia local da empresa, até 366 dias para trás e nunca no futuro); o mês é o do fuso da empresa. O estorno entra com sinal trocado no mesmo grupo do original. "Saiu" não inclui a retirada do dono (que aparece à parte e abate de "ficou"). Conta fixa paga no mês seguinte aparece como paga no mês da conta, com a data em que o dinheiro saiu. O saldo é somado em `bigint` e convertido com checagem de inteiro seguro.

### Limites conhecidos

- A R15 não é regra do banco (acima); o `app.ator_id` pode ser forjado por SQL arbitrário e o dono do banco pode desligar triggers ou dar TRUNCATE, como já aceito nas fatias 1.2b e 1.3a.
- Atendimento recebido e depois remarcado: o agendamento novo tem outro id e poderia ser recebido de novo (raro; a 2.5b pode avisar).
- Taxa do cartão gravada por SQL direto, em transação separada da entrada, enquanto outra transação desfaz a entrada: a cascata não vê a taxa ainda não confirmada e ela fica ativa (pode ser desfeita à mão). O serviço sempre grava entrada e taxa juntas, então só SQL arbitrário chega aqui.
- Leitura do balanço: o agrupamento de lançamentos é uma só consulta, mas contas fixas e avulsas são consultas à parte (READ COMMITTED).
- Atendimento do simulador aparece com o selo "teste" e **não** pode ser recebido (`agendamento_de_teste`).

### Para testes

`test/ajudantes/financeiro.ts` (`servicosDe`, `donoDe`, `manual`, `desfazendo`, `inserirLancamento`, `inserirEntradaComTaxa`, `lancamentosDe`, `somaLiquidaPorSql`, `semearCategoria`, `semearContaFixa`, `semearContaAvulsa`, `semearAtendimento`, `auditoriaDe`, `instrumentar`, `mesDe`). Arquivos: `test/financeiro-dinheiro.test.ts` (DN1 a DN8), `test/financeiro-banco.test.ts` (FB1 a FB14), `test/financeiro-servico.test.ts` e `test/financeiro-balanco.test.ts` (FS1 a FS15, R2, cifra), `test/financeiro-concorrencia.test.ts` (FC1 a FC5, pool de 8) e `test/financeiro-papel.test.ts` (FP1 a FP6).

### Reversão

A migração só adiciona (tabelas, funções, triggers). O bloco `down` é vazio, como nas demais. Não reverter o código mantendo o esquema novo: o código antigo não conhece os campos cifrados novos.

### Financeiro, telas do dia a dia (fatia 2.5b-1)

Migração `20261227000001_financeiro_pedido.sql` (só acrescenta). Código novo ou alterado: `src/db/financeiro.ts` (ajustes e motivos), `src/db/financeiro-dia.ts`, `src/dominio/financeiro.ts` (`somarMeses`), `src/web/guarda-financeiro.ts` e `src/web/financeiro-comum.ts` (peças das telas), `src/web/rotas/financeiro*.ts` (as 15 rotas). Decisões e regras de negócio: `docs/decisoes.md`, seção 20.

**Coluna `pedido` e índice único.** `lancamentos.pedido` (uuid, anulável) guarda o número único que cada formulário de "Entrou dinheiro" e "Saiu dinheiro" leva. O CHECK `lancamentos_pedido_so_manual` só aceita `pedido` em lançamento manual que não seja estorno; o índice único parcial `lancamentos_pedido_key (empresa_id, pedido) WHERE pedido IS NOT NULL` recusa o segundo toque (23505). O serviço devolve `ja_lancado` (a tela mostra "foi guardado uma vez só"); um `pedido` que não é UUID devolve o motivo `pedido`; sem `pedido` (campo opcional no serviço) não há proteção contra toque duplo, e a tela sempre o envia. O estorno não copia o `pedido`. Não muda nenhum privilégio: o `GRANT SELECT, INSERT` da tabela já cobre a coluna, e a tabela segue sem UPDATE. O código antigo continua valendo (deixa a coluna nula).

**Motivos novos de `MotivoLancar` e a mensagem que a tela mostra** (em `MENSAGEM_DO_MOTIVO`, que o tipo obriga a cobrir; o serviço continua olhando só `code` e `constraint`, nunca `.message`):

| Motivo | Quando | Mensagem na tela | HTTP |
| --- | --- | --- | --- |
| `conta_desativada` | `pagarContaFixa` em conta com `ativa = false` | "Você parou de cobrar esta conta. Para pagar, ative de novo em Ajustes." | 409 |
| `conta_nao_comecou` | mês pago anterior ao `inicio_mes` da conta | "Esta conta só começa em {mês}." (com o ano se não for o atual) | 409 |
| `mes_adiantado` | mês pago além do mês atual + 1 | "Só dá para pagar esta conta até o mês que vem." | 409 |
| `antes_do_atendimento` | `receberAtendimento` com data anterior ao dia do atendimento | "O dia do recebimento não pode ser antes do dia do atendimento ({dd/mm})." | 409 (erro no campo data) |
| `pedido` | `pedido` informado que não é UUID | "Não deu para confirmar este envio. Volte e tente de novo." | 400 |
| `ja_lancado` | `lancamentos_pedido_key` (23505): mesmo pedido de novo | não é erro: 303 para o início com "Você tocou duas vezes, mas foi guardado uma vez só." | 303 |

Também viram aviso calmo, não erro (303 com aviso informativo): `ja_recebido`, `ja_pago` e, no desfazer, `ja_desfeito`. A linha `lancamentos_pedido_key` (23505, `ja_lancado`) já consta na tabela "Mapa constraint para motivo" acima.

**`FOR SHARE` em `pagarContaFixa`.** O molde da conta é lido com `FOR SHARE`, junto de `ativa` e `inicio_mes` (texto `AAAA-MM-DD`). Se "parar de cobrar" está em andamento, o pagamento espera, relê a linha já com `ativa = false` e é recusado (`conta_desativada`); se o pagamento trava primeiro, desativar espera e o pagamento fica registrado com a conta ativa. Pagamentos simultâneos da mesma conta continuam compatíveis entre si (trava compartilhada); quem decide é o índice `lancamentos_conta_fixa_vez_key`. Depois de validar valor, forma e formato da data, a ordem das recusas é: conta não achada, desativada, data fora do limite, antes do início, mês adiantado. O mês atual vem de `lerDiaDaEmpresa` na mesma transação do INSERT (fuso da empresa), nunca de `new Date()`.

**`financeiro-dia.ts`.** `hojeDoFinanceiro(quem)` devolve `{ hoje, fuso }` com `clock_timestamp() AT TIME ZONE fuso_horario` lido do banco. Fica fora de `criarFinanceiro` porque o teste FP5 fixa a lista exata das funções desse objeto. A primeira linha é `exigirAcesso(quem)` (R15, antes de qualquer consulta); qualquer outro erro vira `ErroFinanceiro("erro_interno")` com a causa só em `cause`. A tela usa para "ver outro dia", "ontem", vencidas, "isto muda o resultado de dezembro", hora do atendimento e "desfeito em".

**Guarda.** `exigirFinanceiro` e `solicitanteDaRequisicao` estão em `src/web/guarda-financeiro.ts` (e não em `guardas.ts`) por causa do teste FP6, que proíbe o domínio do financeiro em tudo que o link público e a secretária importam. Ordem: sem sessão, 303 `/entrar`; administrador sem empresa em atuação, 303 `/admin`; sem empresa do financeiro (funcionário, papel desconhecido, dono sem empresa), o 404 de `paginaNaoEncontrada()`, sem consulta ao banco. O CSRF roda antes do guarda, então POST sem `_csrf` recebe 403 em qualquer rota. O teste G1 (`test/financeiro-guarda.test.ts`) coleta toda rota registrada (`aoRegistrarRota`) e confere o `preHandler` de cada uma.

**Limite R4: anotação ilegível.** `lancamentosDoMes` decifra todas as anotações de uma vez e lança `dado_ilegivel` se uma não decifra (por exemplo, chave trocada). A lista do mês, o resultado e o desfazer ficam então com a página 500 "Algo deu errado" (sem o texto do erro). Correção futura no serviço: ler linha a linha, como a lista de avisos da 1.5a.

**Outros limites registrados.** Se a taxa da maquininha mudar entre a conferência e o Confirmar, o banco grava a vigente no Confirmar (a mensagem final é genérica). Atendimento remarcado depois de recebido segue podendo ser recebido de novo (limite da 2.5a; o aviso fica para a 2.5b-2).

**Limites conhecidos das rotas (revisão de segurança).** (a) Para o funcionário, um POST com tipo de corpo não aceito (JSON, multipart) numa rota do financeiro dá 415, em vez do 403 de um endereço inexistente: revela só que a rota existe, sem dado nenhum; corrigir exigiria mudar o tratamento global de corpos (decisão futura). (b) Pedido repetido com conteúdo diferente (a resposta se perdeu e o dono mudou o valor na mesma página) é tratado como toque duplo: o índice único de `pedido` mantém o valor do primeiro envio e a tela avisa "guardado uma vez só".

**Para testes.** `test/ajudantes/financeiro-web.ts` (`abrirAmbienteFinanceiroWeb`, `recomecarFinanceiroWeb`, `fecharAmbienteFinanceiroWeb`, `textoVisivel`, `valorDoCampo`, `opcaoMarcada`, `avisosDe`, `palavraProibidaEm`). Arquivos: `test/financeiro-servico-limites.test.ts` (FL1 a FL7), `test/financeiro-guarda.test.ts` (G1 a G7), `test/financeiro-painel-{inicio,receber,lancar,pagar,mes,resultado}.test.ts` e `test/financeiro-textos.test.ts` (funções puras e a varredura de palavras proibidas, `<script` e `style="` em todas as telas, com banco).

**Reversão.** Sem conversão de dados. Reverter o código deixa a coluna e o índice (anuláveis, inofensivos, ignorados pelo código anterior); os ajustes do Paguei e do Recebido voltam ao comportamento da 2.5a.

### Financeiro, Ajustes (fatia 2.5b-2)

Migração `20261228000001_contas_avulsas_pedido.sql` (só acrescenta). Código novo ou alterado: `src/db/financeiro-cadastros.ts` (`pedido`, `repetida`, `comeca`), `src/db/financeiro-dia.ts` (`contarEsperandoRecebido`), `src/web/rotas/financeiro-ajustes.ts` (A1 a A7), `src/web/rotas/financeiro-ajustes-tipos.ts` (A8 a A12), `src/web/financeiro-comum.ts` (caminhos, frases, campos), `src/web/rotas/painel.ts` (aviso) e o CSS do cadeado. Decisões: `docs/decisoes.md`, seção 22.

**Coluna `contas_avulsas.pedido` e índice único.** `pedido` (uuid, anulável) guarda o número único que o formulário "Cadastrar conta para pagar" leva. O índice único parcial `contas_avulsas_pedido_key (empresa_id, pedido) WHERE pedido IS NOT NULL` recusa o segundo toque (23505). `criarContaAvulsa` trata esse erro como sucesso: lê o id da conta que já existe (consulta própria, fora da transação abortada) e devolve `{ ok: true, id, repetida: true }`; a tela mostra "foi guardado uma vez só". `pedido` que não é UUID devolve o motivo `pedido`; sem `pedido` não há proteção (a tela sempre o envia); `editarContaAvulsa` ignora o campo. Nenhum privilégio novo (o `GRANT INSERT` da tabela já cobre a coluna; segue sem `UPDATE` nela). O código antigo continua valendo (deixa a coluna nula).

**Começo da conta fixa (`comeca`).** `DadosContaFixa.comeca` aceita `este_mes` (padrão) ou `mes_que_vem`; outro valor devolve o motivo `comeca`. O INSERT grava `inicio_mes` no próprio banco: dia 1 do mês de hoje no fuso da empresa (mais um mês com `mes_que_vem`). A edição não tem o campo (o `GRANT UPDATE` nunca incluiu `inicio_mes`), então o começo não muda depois. O balanço e o `pagarContaFixa` já respeitavam `inicio_mes` (`conta_nao_comecou`).

**`contarEsperandoRecebido(quem)`** (em `financeiro-dia.ts`, fora de `criarFinanceiro` por causa do FP5): `exigirAcesso` primeiro; conta os agendamentos `confirmado` de hoje (no fuso da empresa) que já começaram e não têm recebimento ativo (mesmo `ATIVO_SEM_ESTORNO` de `atendimentosDoDia`), sem os do simulador. Não decifra nada (sem cofre).

**Rotas** (todas com `{ preHandler: exigirFinanceiro }`, PRG com `?ok=`): 8 GET e 10 POST em `/painel/financeiro/ajustes*`, no total 17 GET e 16 POST (33). A1 painel; A2 e A3 conta fixa (criar e mudar); A4 parar e voltar (`ativa=sim|nao`); A5 e A6 conta para pagar; A7 cancelar e desfazer o cancelamento (`cancelar=sim|nao`); A8 a A11 tipos; A12 taxa. Parar de cobrar, cancelar e parar de usar não pedem confirmação: o aviso de sucesso traz o botão contrário (o id vai no `?conta=` ou `?tipo=` e é conferido na lista da própria empresa). Conta paga ou cancelada abre só leitura; editar paga devolve 409 (`conta_paga`). Taxa: "1,99" vira 199, "3,5 %" vira 350, em branco vira `null`; acima de 20 % ou negativa é recusada com frase; salvar igual avisa `taxa_igual`.

**Aviso no painel principal.** `avisoDoFinanceiro` em `painel.ts`: só dono e administrador atuando, com `try/catch` e `req.log.warn({ tipo })` (nunca dado); com 0 não mostra nada. O `painel.ts` importa `financeiro-dia.ts` (o FP6 não o inclui).

**Para testes.** `test/financeiro-cadastros-pedido.test.ts`, `test/financeiro-dia-aviso.test.ts`, `test/financeiro-painel-ajustes.test.ts`, `test/financeiro-painel-tipos-taxa.test.ts`, `test/painel-aviso-financeiro.test.ts`; G1 (`financeiro-guarda.test.ts`) com as 33 rotas; `financeiro-textos.test.ts` varre as telas de Ajustes.

**Reversão.** Sem conversão de dados. Reverter o código deixa a coluna `pedido` e o índice (anuláveis, ignorados pelo código anterior).

## Orçamentos (fatia 2.1a)

Migração `db/migracoes/20261226000001_orcamentos.sql` (depois do financeiro). Só acrescenta; nada é apagado nem renomeado. A secretária pode pedir orçamento de serviço "a partir de" ou "sob orçamento", dar desconto pela regra do dono e marcar horário com o valor de um orçamento aceito; o dono aprova, não orça ou cancela pelo painel.

### Tabelas e privilégios (todas com RLS + FORCE, `app.exigir_ator()` e chave estrangeira composta `(empresa_id, x_id)`)

| Tabela | O app tem | Observação |
|---|---|---|
| `regras_orcamento` (uma linha por empresa) | `SELECT`, `INSERT`, `UPDATE` em `desconto_maximo_pct`, `limite_dono_centavos`, `validade_dias` | sem linha = padrão (0 %, sem limite, 7 dias); a secretária nunca grava (`secretaria_config_ator`); auditada |
| `orcamentos` | `SELECT`, `INSERT`, `UPDATE` só nas 11 colunas de estado, valor, validade, envio, aprovação, entrega, resposta e cancelamento | nunca `DELETE` (nem para o dono do banco: o trigger recusa); linha inteira auditada |
| `fotos_orcamento` | `SELECT`, `INSERT`, `UPDATE (orcamento_id)` | só liga a um orçamento, uma vez; sem `DELETE`; sem auditoria (volume) |

Colunas novas: `servicos.tipo_preco` (`fixo` por padrão, `a_partir_de`, `sob_orcamento`), `servicos.desconto_maximo_pct` (nulo = usa o da empresa), `servicos.perguntas_orcamento` (até 5, em claro: é texto do negócio); `conversas.orcamentos_ligados` (congelado na abertura, sem `UPDATE` para o app); `propostas_agendamento.orcamento_id` (só em `marcar`, definido na criação, imutável); `avisos_dono.orcamento_id`.

### Transições (`app.orcamentos_transicao`, SECURITY INVOKER, `search_path = pg_catalog`)

Quem faz é sempre o ator da sessão: o link (`...0001`) nunca; a secretária (`...0002`); "pessoa" é qualquer outro (o dono ou o administrador atuando, sempre por si).

| De | Para | Quem | Recusa |
|---|---|---|---|
| (nasce) | `esperando_dono` | secretária | pessoa e link: `42501` |
| (nasce) | `enviado` | secretária, só desconto dentro da regra (o banco confere de novo: serviço ativo, fixo, mesmo preço, percentual até o máximo efetivo, valor até o limite, validade no futuro) | `23514 desconto_fora_da_regra` |
| `esperando_dono` | `enviado` | só pessoa, com `aprovado_por` = ela mesma | secretária `42501 so_uma_pessoa_aprova`; validade no passado `23514` |
| `esperando_dono` | `cancelado` ("não vou orçar") | só pessoa | secretária `42501` |
| `enviado` | `aceito` ou `recusado` | só a secretária (é o cliente respondendo) | pessoa `42501`; aceitar depois do prazo `23514 orcamento_vencido` |
| `enviado` | `vencido` | qualquer ator menos o link, só depois do prazo | antes: `23514 orcamento_ainda_valido` |
| `enviado` ou `aceito` | `cancelado` | pessoa; a secretária só no desconto pela regra que está sendo substituído, sem motivo | `42501 so_uma_pessoa_cancela` |

`recusado`, `vencido` e `cancelado` são finais (`23514 orcamento_estado_final`); repetir o estado é `orcamento_sem_transicao`; o resto da linha (serviço, telefone, descrição, preço de tabela, origem) é imutável (`orcamento_imutavel`); valor, validade, envio e aprovação só mudam na passagem para `enviado` (`orcamento_so_muda_ao_enviar`). Recusa por "quem" é `42501`; por "o que", `23514`. O trigger grava `enviado_em`, `respondido_em` e `cancelado_em` com o relógio do banco.

CHECK que compara coluna anulável traz `IS NOT NULL` explícito (um CHECK que dá `NULL` passa). `orcamentos_desconto_coerente`: `valor = preço - piso(preço × percentual / 100)` em `bigint` (R$ 1.000.000,00 com 100 % não estoura).

### Aviso novo para o dono: `avisos_dono.tipo = 'orcamento'`

Não reaproveita `precisa_do_dono` porque esse tipo tem o índice "um aberto por conversa" e é resolvido em bloco por `liberarConversa`: um segundo orçamento na mesma conversa bateria no índice, e liberar a conversa resolveria o aviso sem o dono ter dado o valor. O tipo novo exige `conversa_id`, `orcamento_id` e motivo `orcamento` ou `desconto`; há um aviso por orçamento (`avisos_dono_um_por_orcamento_idx`). Os CHECK `avisos_dono_tipo_valido` e `avisos_dono_forma_do_tipo` foram recriados **com os mesmos nomes** (a ordem alfabética dos CHECK, que o teste S1 confere, não muda). A lista do painel de avisos filtra `tipo <> 'orcamento'`: orçamento tem a tela própria.

### Travas (ordem e por quê)

`7301` cliente, `7302` conversa (`mensagens:<conversa>`, `historico_modelo:<conversa>`: o `seq`), `7303` cota, **`7304` orçamentos do telefone** (`orc:<empresa>:<índice hex>`: o limite de 3 pedidos esperando o dono e a troca de desconto) e **`7306` mudanças da empresa** (`mudancas:<empresa>`: só põe em fila as mudanças e os desfazer, sem travar linha; D14) e **`7307` perguntas do telefone** (`perguntas:<empresa>:<telefone>`: o limite de 3 perguntas esperando por telefone; tomada só em `criarPergunta`, ver "Respostas guardadas"). Ordem do turno da secretária: linha da conversa (a vez, `FOR NO KEY UPDATE`), depois `7304`, depois as linhas de `orcamentos`. Aprovar, não orçar e cancelar pelo painel: linha do orçamento (`FOR UPDATE`) e só então `7302` (para o `seq` da mensagem ao cliente); nunca a linha da conversa nem a `7304`, e por isso não há ciclo. `proximoSeqNaTransacao` (em `secretaria-conversas.ts`) é a mesma conta e a mesma trava de sempre, exportada para o painel e para a mensagem com foto.

### Cifra

Campos novos em `CampoCifrado`: `orcamentos.descricao`, `orcamentos.respostas` (JSON com a pergunta copiada), `orcamentos.motivo_cancelamento` e `fotos_orcamento.arquivo`. A foto é cifrada **antes** de sair do processo, com `cifrarBytes`/`decifrarBytes` (mesmo formato: byte `0x01`, versão, nonce, tag, AES-256-GCM, o campo na AAD; 33 bytes a mais). Para não quebrar quem monta um `CifradorEmpresa` só de texto, os dois métodos ficam em `CifradorEmpresaComBytes` (o que `criarCifrador` devolve) e `exigirBytes(cifrador)` falha com `ErroCifra("formato_invalido")` se faltarem. O arquivo cifrado mora fora do banco, em `src/armazenamento/fotos.ts` (`<FOTOS_DIR>/<empresa>/<uuid>`; padrão `./dados/fotos` fora de produção, `dados/` no `.gitignore`; em produção sem `FOTOS_DIR` o armazenamento é `null` e a foto é recusada, até o Object Storage da 1.6 entrar atrás da mesma porta). Nome sempre UUID v4, nunca sobrescreve, permissão `0600`/`0700`. A linha do banco guarda tipo (conferido pelo conteúdo: JPEG, PNG ou WebP), tamanho (até 5 MB), 5 por conversa e `expira_em` = 12 meses depois (a leitura já recusa a foto vencida; a limpeza do arquivo vem depois).

### Vencimento e validade

Preguiçosos: nada roda em segundo plano. `enviado` com `valido_ate <= clock_timestamp()` é lido como `vencido` em toda consulta e é gravado como `vencido` por `vencerOrcamentos` (chamada pela lista do painel e antes de trocar um desconto). A validade é em **dias inteiros no fuso da empresa**, calculada só no PostgreSQL: `((clock_timestamp() AT TIME ZONE fuso)::date + dias + 1)::timestamp AT TIME ZONE fuso`, exclusivo (o primeiro instante em que **não** vale mais); o rótulo "DD/MM" é o último dia em que vale (`valido_ate - 1 dia`, no fuso). Aprovado em 17/12 com 7 dias vale até o fim de 24/12.

### Quem escreve o quê

`src/db/secretaria-orcamentos.ts` (secretária; sempre `ATOR_SECRETARIA`) e `src/db/orcamentos-painel.ts` (dono; sempre a conta da sessão; ator de sistema como conta é `ErroOrcamentosPainel("ator_invalido")`). Nenhum dos dois lê `.message` de erro do banco, usa `SELECT *`, escreve em log ou lê o ambiente. A guarda de valor (R4) é `valoresLiberados`: só valores de orçamento do **mesmo telefone** (lido do banco), da mesma empresa, `enviado` dentro do prazo ou `aceito`; percentual só de desconto dado pela regra.

### O cérebro (PR B): guarda da R4, bloco do sistema e as 4 ferramentas

- **Guarda da R4 com valores liberados** (`aplicarGuardas`, `src/secretaria/guardas-saida.ts`): a lista de valores que a secretária pode citar é montada pelo backend, por turno e só em conversa de orçamentos ligados (`entradaDasGuardas`, em `laco.ts`), a partir do banco: `valoresLiberados` (mesma empresa, mesmo telefone, `enviado` dentro do prazo ou `aceito`, na hora do turno). Nada vem do modelo. Valor liberado passa mesmo com preços desligados; percentual só passa se todos os percentuais do texto estiverem na lista de descontos dados pela regra e nenhum número estiver ligado a ele por "a", "ou", "até", "e", "mais" ou "-" (`percentuaisTodosLiberados`: "de 50 a 10%" barra). Só em conversa de orçamentos ligados (R18), o número solto logo depois de palavra de estimativa ("uns 400", "ficou em 400", "BRL 400") e o valor por extenso depois de palavra de preço ("fica quatrocentos") também contam como dinheiro (`orcamentosLigados` na entrada da guarda); hora, dia, quantidade e duração não: a faixa herda a unidade do segundo número ("30 a 40 minutos", "14 ou 15h", "2 ou 3 pessoas"), e entram os contornos do preço ("ficaria 400", "na faixa de 400", "entre 300 e 400", "até 400", "dá 400", "400 dólares"; número seguido DIRETO de palavra de 3+ letras é quantidade e passa — "uns 2 aparelhos", "1 notebook", "12000 BTUs", "tipo 50 polegadas" —, salvo uma lista curta de continuações de preço: "400 por visita", "400 cada", "400 no pix", "400 com instalação", "400 mais ou menos"; voltagem "110 ou 220", "220v" passa; horário sem unidade depois de "até", "entre", "de... a" ou "por volta de" passa quando todos os números são inteiros até 24 e a frase tem palavra de agenda ("vaga entre 14 e 16", "abertos até 18") e nenhuma de preço; quando a barra veio só da estimativa sem moeda, o aviso ao modelo acrescenta "se for horário, escreva com h (ex.: 14h); se for quantidade, diga a unidade". Também são barrados, sem moeda: o limite inferior ("mais de 400", "acima de 400", "pode chegar a 400", "lá pelos 400", "em torno dos 400"), a faixa de centenas ("300 ou 400", "300-400", "300/400", "de 1.000 a 1.500") e o verbo ou dois-pontos com 3 ou 4 algarismos ("a instalação é 400", "você paga 400", "vale 400", "instalação: 400"; não vale com protocolo, CEP, telefone, sala etc. logo antes). Ficam de fora e passam: a faixa com hífen de 4 algarismos ("1000-1500", parece telefone) e "em torno das 400" ("das" é hora). "É 220?" sem a palavra voltagem, tensão, tomada ou bivolt é barrado como preço. Ambíguos que sobram ("fica uns 20" sem palavra de agenda) são barrados e a secretária reescreve). O percentual liberado também não vale ligado a outro número por travessão, vírgula, parêntese, "ou mais" ou "outros N", e a soma de descontos ("10% e 10%") é barrada. Serviço "a partir de": o mínimo só pode ser dito depois de uma expressão como "a partir de" (`terminaEmAPartirDe`, `src/dominio/orcamentos.ts`); sem ela o motivo é `valor_minimo_sem_a_partir_de`. Preço fixo continua pela tabela. Sem o módulo de orçamentos, a guarda é a de antes; em conversa NÃO ligada, a falha da leitura das regras de preço (`regrasDePreco`) em `entradaDasGuardas` cai na entrada de sempre (log só com tipo e código), e em conversa ligada continua fechando.
- **Bloco do sistema**: aviso de foto e atualização de orçamento entram na mensagem ao modelo como blocos de texto próprios, fora das marcas `<mensagem_do_cliente>`; o texto do cliente tem `<` e `>` neutralizados, então ele não consegue forjar um bloco. O modelo nunca vê a foto: só sabe que ela existe e que vai ao responsável. A atualização usa as mudanças desde a última mensagem do cliente anterior às pendentes (aproximação: o histórico entregue ao modelo não traz horário por linha).
- **Ferramentas** (`DEFINICOES_ORCAMENTO`): `ver_orcamentos`, `pedir_orcamento`, `aplicar_desconto`, `responder_orcamento`. Nenhuma tem campo de empresa, telefone, cliente, preço, valor, desconto em centavos, ator ou conta; as 9 antigas não mudam. Aceite exige orçamento `enviado` e, como a confirmação de um horário (R5), uma mensagem da secretária NESTA conversa, depois do envio, com o valor em reais, seguida pelas primeiras mensagens do cliente, que têm de ser um "sim" claro; sem proposta de horário aberta, e um "sim" só se gasta uma vez por turno: ou aceita um orçamento (um só), ou confirma um horário, nunca os dois; se depois da mensagem da proposta a secretária entregou o valor de um orçamento (painel), o "sim" é ambíguo e não confirma o horário (`conferirAceite` e `conferirConfirmacao`, em `laco.ts`; a mensagem do valor entregue pelo dono é gravada milissegundos antes do carimbo `enviado_em`, por isso a folga de 30 s). Regra "sob orçamento exige aceite": o tipo do serviço vem do banco (`regrasDePreco`); serviço fora da lista fecha só em conversa com orçamentos ligados (sem eles, o caminho de sempre: a agenda decide, e uma falha ao ler as regras segue sem a regra, porque a confirmação reconfere); `propor_agendamento` de serviço `sob_orcamento` só passa com orçamento aceito, do mesmo telefone e serviço, ainda não usado (`exigeAceiteParaSobOrcamento`), numa conversa sem orçamentos ligados vai ao responsável, e `confirmar_agendamento` recusa proposta aberta de serviço `sob_orcamento` sem orçamento ligado (`propostaSobOrcamentoSemAceite`). `orcamentosDoCliente` lista os 20 mais recentes; o aceite e essa regra usam o filtro (`id`, serviço, estado, não usado), cortado no SQL antes do limite. Falha ao ler `orcamentosLigados` abre a conversa como desligada.
- Sem orçamentos ligados na conversa (decisão congelada na abertura), a conversa tem as 9 ferramentas e o mesmo pedido ao modelo de antes.

### Limites conhecidos

- A foto de 12 meses atrás deixa de ser servida, mas o arquivo só sai do armazenamento na rotina de limpeza (1.6).
- Orçamento aceito é usado por uma marcação confirmada só (índice único `propostas_orcamento_usado_idx`); duas confirmações simultâneas do mesmo orçamento em conversas diferentes do mesmo telefone batem nesse índice (`23505`). Desde a B1 PR C1 isso tem tratamento: a confirmação da secretária recusa com `orcamento_usado`, e a volta de uma reserva pelo `resolver` devolve o pagamento com motivo `orcamento_usado` (ver "Orçamento que volta e reserva da secretária"). Duas confirmações da secretária não chegam aqui (a conversa por telefone é única enquanto a janela está aberta), mas o Pix de uma reserva antiga que confirma antes do "sim" de uma nova chega.
- `servicosDaSecretaria` ainda devolve o preço interno de serviço "sob orçamento"; a tela e o modelo devem usar `regrasDePreco`, que nunca o expõe.
- O dono do banco pode desligar o trigger de transição (como nas fatias anteriores); os testes só o fazem para envelhecer um orçamento.

### Para testes

`test/ajudantes/orcamentos.ts` (`orcamentosDe`, `cenaOrcamentos`, `mundoOrcamentos`, `semearServicoOrc`, `definirRegras`, `definirConfig`, `semearPedido`, `aprovarComoDono`, `vencerPrazo`, `envelhecerOrcamento`, `auditoriaDe`, `mensagensDe`, `pngDe`, `rotuloDeHoje`). Arquivos: `test/orcamentos-dominio.test.ts` (OA24), `-banco` (OA1 a OA8), `-secretaria` (OA10 a OA16), `-painel-banco` (OA17 a OA21, pool de 12), `-cifra` (OA22), `-link` (OA23) e `-fronteira` (OA25).

### Reversão

A migração só adiciona; o bloco `down` é vazio. Não reverter o código mantendo orçamentos `enviado` ou `aceito`: o código antigo não conhece o tipo de aviso `orcamento` nem o preço vindo do orçamento. Em desenvolvimento, recriar o banco.

## Modo Dono (fatia 2.1b, PR A: banco e regras)

Migração `db/migracoes/20261229000001_modo_dono.sql` (depois de `20261228000001_contas_avulsas_pedido.sql`). Só acrescenta: sete tabelas novas, uma coluna anulável (`auditoria.canal`), um CHECK em `orcamentos`, duas funções `SECURITY DEFINER` no schema `app`, funções e gatilhos novos, e a troca do corpo de `app.auditar()`. O dono conversa com o sistema por texto (consultas e ações com resumo e "sim"); este PR é só o banco e os módulos de dados: o laço, o prompt e as ferramentas do modelo vêm no PR B (seção "O cérebro do dono") e as telas no PR C.

### Duas gavetas, dois cérebros

A conversa do dono mora em tabelas PRÓPRIAS (`conversas_dono`, `mensagens_dono`, `historico_dono`, `chamadas_dono`), nunca em `conversas`. Por construção ela não conta na cota do plano (R11: `conversas_cota_so_fora_de_teste` e as 31 consultas da secretária apontam só para `conversas`), não aparece na caixa de clientes e não é alcançada por nenhum módulo da secretária. Os módulos novos moram fora de `src/db/secretaria-*.ts` e `src/secretaria/**` (`src/db/modo-dono-*.ts`, futuramente `src/modo-dono/`), então os testes SF1 a SF4 não mudam.

### Tabelas e privilégios (todas com RLS + FORCE, `app.exigir_ator()` e chave estrangeira composta `(empresa_id, x_id)`)

| Tabela | O app tem | Observação |
|---|---|---|
| `telefones_dono` (até 2 ativos por empresa) | só `SELECT` | texto cifrado (`telefones_dono.telefone`) e índice cego (o mesmo HMAC de `clientes`); só conta ativa de papel `dono` DESTA empresa cadastra (vale também para o dono do banco); desligar vale uma vez e não volta; resto da linha imutável; auditada. A tela de cadastro (com código de 6 dígitos) é da 1.4: até lá os testes gravam como dono do banco |
| `conversas_dono` | `SELECT`, `INSERT`, `UPDATE` em 12 colunas (modelo, subida, contadores, custo, alerta, teto, vez) | a empresa, a pessoa (dono em qualquer canal; administrador ativo só no simulador; funcionário nunca), o canal, o telefone, a janela de 24 h e o contexto são imutáveis; o modelo sobe uma vez; custo e mensagens só crescem; alerta e teto uma vez só; sem auditoria (volume) |
| `mensagens_dono` | `SELECT`, `INSERT`, `UPDATE (processada_em)` | texto cifrado; `seq` sem buraco (`UNIQUE`); `id_externo` único por empresa (R6); `processada_em` só do dono e uma vez |
| `historico_dono` | `SELECT`, `INSERT` | blocos cifrados (até 256 KB); só cresce |
| `chamadas_dono` | `SELECT`, `INSERT` | mesmas CHECK de `chamadas_modelo`, inclusive `custo_coerente` (R13) |
| `referencias_dono` | `SELECT`, `INSERT` | códigos curtos (`P`, `S`, `A`, `B`, `O`, `C` e 1 a 999); a letra vem do tipo (CHECK); único por conversa e por alvo; sem chave estrangeira para o alvo (aponta para tabelas diferentes): a execução sempre RELÊ o alvo pela RLS |
| `acoes_dono` | `SELECT`, `INSERT`, `UPDATE (estado, resultado, alvo_id, resolvida_em)` | o pedido esperando o "sim" (R17); `dados` e `resumo` cifrados e imutáveis até para o dono do banco; auditada; desde a 2.1c-1, aceita também os 7 tipos de mudança por mensagem |

Nenhuma tem `DELETE` nem `TRUNCATE` para o app (R10). As sete recusam os atores de sistema (`...0001` link e `...0002` secretária) com `42501 ator_de_sistema_no_modo_dono` (`app.modo_dono_ator_pessoa`, mesmo molde de `financeiro_ator_pessoa`): o ator é sempre a conta da pessoa (o administrador atuando aparece como ele mesmo).

### Ações (`acoes_dono`, `app.acoes_dono_transicao`)

`aberta` vai para `executando`, `descartada` ou `vencida`; `executando` vai para `confirmada`, `falhou` ou `interrompida`; estado final não muda (`acao_ja_resolvida`). `expira_em = criada_em + 15 minutos` (CHECK). `executando` depois do prazo, pelo relógio do banco, é `acao_vencida`; `vencida` antes do prazo é `acao_ainda_valida`. Uma ativa (`aberta` ou `executando`) por conversa (índice único parcial): preparar de novo descarta a aberta anterior na mesma transação; uma `executando` não se troca. `resultado` é código fechado (`ok` ou o motivo da recusa), só no fim; `alvo_id` só na `confirmada`. `seq_resumo` é o `seq` REAL da mensagem do resumo: `preparar*` grava, na mesma transação da ação e sob a trava `mensagens_dono:<conversa>`, a mensagem da secretária com o texto do resumo, então uma mensagem do dono gravada em paralelo nunca o ocupa (o laço do PR B não grava o resumo de novo). Como a mensagem é da secretária, `preparar*` recebe a vez do turno (`VezDono`) e confere o `turno_id` e os 3 minutos na própria transação (`vez_perdida` sem a vez; nada é gravado). Uma ação nasce `aberta`: o gatilho `acoes_dono_2_nova` recusa INSERT já com outro estado, resultado, alvo ou `resolvida_em` (`acao_nova_invalida`, 23514) e força `criada_em` e `expira_em` para `now()` e `now() + 15 minutos`, ignorando o que o app mandou (o CHECK fica como segunda barreira). Preparar junto com o "sim" (a ação vira `executando` depois da conferência) esbarra no índice de uma ativa e volta como `acao_em_execucao`, sem gravar nada.

Tipos (CHECK `acoes_dono_tipo_valido`): os 8 de antes e os 7 de mudança por mensagem (`mudar_preco`, `criar_servico`, `mudar_servico`, `mudar_horario`, `mudar_desconto`, `mudar_informacao`, `mudar_atendimento`). Limites: `dados` até 20.000 caracteres de JSON (CHECK de 80.033 bytes cifrados) e `resumo` até 4.000 caracteres e 12.000 bytes (CHECK de 12.033 bytes), para todos os tipos. Para os 7 de mudança, `executarAcao` leva a mudança e o estado final na mesma transação (ver a seção Mudar por mensagem).

O módulo (`src/db/modo-dono-acoes.ts`) tem três partes: consultas (agenda, horários livres, serviços e equipe, pendências, resumo do dia; nunca devolvem telefone de cliente); `preparar*` (resolvem os códigos da conversa, releem os alvos, conferem as regras sem gravar e escrevem o resumo com dados do BANCO, nunca do modelo; a aprovação leva o texto exato de `textoValorAprovado`); e `executarAcao` (consome o "sim" uma vez, chama a função do painel com a conta como ator e grava `confirmada` ou `falhou`); o texto de sucesso de aprovar e recusar orçamento só diz "enviado" ou "avisado" quando o painel entregou a mensagem (`entregue`); com a conversa do cliente já encerrada a ação fica `confirmada` e o texto manda avisar o cliente por outro caminho, e o resumo diz "se a conversa do cliente ainda estiver aberta, ele vai receber". `acaoDaConversa` devolve `resumo` nulo quando o resumo não decifra, para o laço poder descartar ou vencer a ação. A fronteira R19: só ele importa a agenda interna, a configuração e os orçamentos do painel; nenhum módulo do Modo Dono importa `financeiro*` (Biome e teste DA22). Erro inesperado no meio da execução deixa a ação `interrompida` ("confira no painel").

### Auditoria com canal (`auditoria.canal`, V1)

Coluna `public.auditoria.canal text NULL`, CHECK `auditoria_canal_valido` (`canal IS NULL OR canal = 'modo_dono'`); nulo é o de sempre (painel, link, secretária). `app.auditar()` foi recriado com o mesmo nome, `SECURITY INVOKER` e `search_path`, e grava `nullif(current_setting('app.canal', true), '')`. Quem define `app.canal` é `comEmpresa`, lendo o contexto `AsyncLocalStorage` de `src/db/canal-auditoria.ts` (`comCanalDeAuditoria("modo_dono", fn)`), antes do primeiro `await`, com `set_config('app.canal', ..., true)` local à transação e só quando há canal. Sem contexto as consultas são exatamente as de antes (teste DA21). Contexto e não parâmetro porque as funções do painel (`marcar`, `criarBloqueio`, `aprovarOrcamento`, `liberarConversa`...) abrem as próprias transações e nenhuma assinatura precisou mudar. Toda gravação do `modo-dono-acoes.ts` (inclusive a da própria ação) leva o canal. Valor fora da lista faz o CHECK recusar e a mudança inteira falha.

### Funções `SECURITY DEFINER` (no schema `app`, nunca em `plataforma`)

`app.conta_pode_ser_dona(conta, empresa)` e `app.conta_pode_modo_dono(conta, empresa, canal)` leem `plataforma.contas` (que o app não lê, C3) sem SQL dinâmico e sem escrever. Regras do repositório: dono `zapat_owner`, `SET search_path = pg_catalog`, nomes qualificados, `REVOKE ALL FROM PUBLIC` e `GRANT EXECUTE` só para `zapat_app` (os gatilhos que as chamam são invoker e rodam como o app; `perfilDoRemetente` as chama direto, reconferindo a conta a cada mensagem). Por ficarem em `app`, o número e a lista de funções de `plataforma` (testes C2c e C2d) não mudam. As funções de gatilho novas são invoker, com `search_path` fixo e sem `EXECUTE` para `PUBLIC` nem para o app.

### Quem é o remetente (R16)

`perfilDoRemetente(empresaId, telefone)` (`src/db/modo-dono-telefones.ts`) decide pelo número, ANTES de qualquer chamada ao modelo: `dono` só se o telefone é um telefone ativo autorizado desta empresa e a conta dele ainda é uma conta `dono` ativa da empresa. Qualquer outra coisa (telefone inválido, de teste `+99900...`, desconhecido, de outra empresa, desligado, conta inativa ou de outro papel, erro de leitura) devolve `cliente`. Nunca devolve o telefone, nunca grava e só o tipo do erro vai para o aviso.

### Travas, custo e cifra

Classe de trava `7305` ("conversa do dono"): `dono:<empresa>:<conta>:<canal>` (abrir), `mensagens_dono:<conversa>` e `historico_dono:<conversa>` (o `seq`) e `ref:<conversa>` (numerar códigos). A vez do turno é a de sempre: 3 minutos (`turno_id`, `turno_desde`), `FOR NO KEY UPDATE`. Custo em inteiros: nano-dólar e microcentavo (teto de `nano × câmbio / 1000`), como na secretária. Campos cifrados novos em `CampoCifrado`: `telefones_dono.telefone`, `mensagens_dono.texto`, `historico_dono.blocos`, `acoes_dono.dados` e `acoes_dono.resumo`; o cofre é obtido ANTES de `comEmpresa`, a leitura é decifrada FORA da transação e dado que não decifra é erro fechado (`ErroModoDono("dado_ilegivel")`). Nenhum texto de conversa, resumo, dado de ação ou nome de cliente vai para log ou erro; nenhum erro do banco é lido por mensagem (só `code` e `constraint`).

### R$ 0 (D7)

`orcamentos_valor_valido_aprovado_positivo`: `aprovado_por IS NULL OR (valor_centavos IS NOT NULL AND valor_centavos > 0)`. Aprovar com R$ 0 deixa de existir para o painel e para o Modo Dono; desde a 2.1c-1 o desconto que zera o preço pela regra (sem `aprovado_por`) vai sempre ao dono (`descontoPrecisaDoDono` devolve `true` com valor `<= 0`) e o CHECK `orcamentos_valor_valido_regra_positivo` recusa a linha de R$ 0 nesse caso; a secretária nunca oferece de graça. `aprovarOrcamento` devolve `dado_invalido` para valor menor que 1 centavo antes da transação e a rota responde 400 com a mensagem; `lerValorCentavos` continua aceitando 0 (a leitura do valor é outra coisa). Em desenvolvimento, se a migração falhar por orçamento já aprovado com R$ 0, recriar o banco.

### Limites conhecidos

- Nenhum gatilho exige `conta_id` da conversa = ator da sessão: quem garante é o módulo (`ContextoDono` montado pelo backend a partir da conversa).
- A pré-conferência de horário livre (preparar marcar e remarcar) é só um aviso: a trava de verdade é a do banco na execução (R1), e o "sim" que perde a corrida recebe `ocupado`.
- O dono do banco pode desligar gatilhos (como nas fatias anteriores); os testes só o fazem para envelhecer uma ação ou uma janela.

### O cérebro do dono (fatia 2.1b, PR B: `src/modo-dono/`)

Sem migração: o cérebro só usa as tabelas e os módulos do PR A. Peças: `entrada.ts` (decide dono ou cliente pelo número, ANTES do modelo, via `perfilDoRemetente`; qualquer dúvida vai para a secretária de clientes, sem mudança, e o dono nunca passa pela dela), `laco-dono.ts` (o turno), `ferramentas-dono.ts` (as 25 ferramentas: as 14 de agenda e orçamento são estritas; as 11 de configuração são conferidas pelo Zod, sem `estrita`; na preparação, `preparar_servicos_iniciais` e `preparar_semana` entram no lugar de `preparar_servico_novo` e `preparar_horario`), `valor-do-dono.ts` (puro), `prompt-dono.ts`, `guardas-dono.ts`, `confirmacao-dono.ts` e `ambiente-dono.ts` (monta o laço do ambiente; sem `ANTHROPIC_API_KEY` devolve `null` e o adaptador real nunca é criado: o modelo vem de `modeloDoAmbiente` em `src/secretaria/canal.ts`, único arquivo que importa `modelo-anthropic.ts`, teste P15).

- **O "sim" é do sistema (R17).** No começo do turno, antes de qualquer chamada ao modelo, o laço olha a ação do banco (`acaoDaConversa`). Se as mensagens pendentes são as PRIMEIRAS do dono depois do resumo (`sucedeOResumo`), todas são um "sim" claro para o tipo da ação (`ehSimDoDono`: a lista fechada da R5 mais as palavras do tipo, como "aprova" ou "pode bloquear") e a ação não passou de 15 minutos, `executarAcao` roda e o dono recebe o texto do sistema: o modelo não é chamado. Qualquer outra resposta ("sim, mas às 15h", "não", pergunta, comando novo, mensagem do dono no meio) descarta a ação (vence, se já passou do prazo) e o modelo recebe, em bloco próprio e fora das marcas do dono, o aviso `[o resumo anterior foi descartado; nada foi gravado]`. Ação `executando` no começo do turno é `interrompida` (o processo caiu): o dono é avisado e o modelo não é chamado.
- **O resumo é do sistema.** Quando uma `preparar_` dá certo, o turno termina e o dono recebe o resumo que o próprio `preparar*` gravou (mesma transação da ação); texto que o modelo tenha escrito junto não é entregue. O laço não grava o resumo outra vez.
- **O valor é do dono (R18).** `preparar_aprovacao` recebe `valor_escrito_pelo_dono` (texto) e o backend só o aceita se o mesmo valor está, como número inteiro e isolado, nas mensagens do dono deste turno ("350" não aceita "3500" nem "35"; data, hora, porcentagem, "mil" e códigos como O1 não contam). Nenhuma ferramenta recebe empresa, conta, telefone nem valor em centavos do modelo; entrada com campo a mais é recusada.
- **Guarda "afirma que gravou".** Resposta que diz que bloqueou, marcou, cancelou, aprovou ou liberou (lista fechada em `dominio/modo-dono.ts`) é barrada: o modelo recebe um aviso `system` e reescreve; na segunda vez o dono recebe um texto fixo. Um verbo de ação em 1ª pessoa logo depois de "não", sem pontuação no meio, não é barrado ("Não, marquei." e "Não! Cancelei." são barrados, porque o sinal separa a negação do verbo); mas "já está ..." é sempre barrado, mesmo com "não" antes. A barrada nunca entra no histórico nem no log (só o termo da lista). A guarda é uma rede a mais: a garantia é o sistema só gravar depois do "sim" do dono (R17), e a resposta do modelo nunca é a prova de que algo foi gravado. As guardas de preço e de telefone da secretária de clientes não se aplicam.
- **Custo e limites.** Teto por conversa e alerta como na secretária (`SECRETARIA_TETO_CENTAVOS`, `SECRETARIA_ALERTA_CENTAVOS`, câmbio), conferidos antes de cada chamada; no teto o dono recebe o texto fixo com a hora em que volta (e o "sim" de uma ação já aberta ainda executa). M7: erro, recusa ou `max_tokens` do Haiku refaz uma vez no Sonnet (autenticação e requisição inválida não refazem). 8 chamadas, 12 ferramentas e 150 s por turno. O simulador do dono tem o limite diário próprio (`SECRETARIA_SIMULADOR_POR_DIA`, medido em `mensagens_dono`). Tudo reaproveita `roteamento.ts` e `precos.ts` sem mudança.
- **Log.** Só ids, códigos e números (`empresaId`, `conversaId`, `modelo`, `codigo`, `tipo`, `motivo`, `tentativa`, `ferramenta`, `estado`, `termo`); nunca texto da conversa, entrada de ferramenta, resumo, dados de ação ou nome de cliente, e nenhum erro do banco é lido por mensagem.
- **Testes.** `test/modo-dono-{valor,prompt,ferramentas,entrada,laco}.test.ts` (DB-V, DB-P, DB-F, DB-E, DB-L); o laço montado com modelo falso está em `montarLacoDono` (`test/ajudantes/modo-dono.ts`). A tela entrou no PR C (parágrafo abaixo).

**A tela e a suíte (fatia 2.1b, PR C).** `src/web/rotas/secretaria-dono.ts` (`/painel/secretaria/dono`) chama o laço direto com a conta da sessão; o canal é sempre o simulador e a empresa vem da sessão. A leitura `conversaAbertaDoDono` (`src/db/modo-dono-conversas.ts`) só lê, por conta e canal, na janela aberta, e não grava. O custo aparece só para o administrador atuando, conferido antes da leitura. A suíte `pnpm modo-dono:suite` (`scripts/modo-dono-suite.ts`) zera o banco de testes e só roda com `ANTHROPIC_API_KEY`; sem a chave ela pula.

### Para testes

`test/ajudantes/modo-dono.ts` (`modoDonoDe`, `mundoDono`, `cenaDono`, `montarLacoDono`, `semearConta`, `autorizarTelefone` como dono do banco com a conta como ator, `abrirConversaDono`, `envelhecerAcao`, `deslocarJanelaDono`, `codigoDe`, `auditoriaComCanal`). Arquivos: `test/modo-dono-banco.test.ts` (DA1 a DA9), `-conversas` (DA10 a DA14), `-telefones` (DA15), `-acoes` (DA16 a DA20), `-fronteira` (DA22 e V7), `test/canal-auditoria.test.ts` (DA21 e V1) e `test/orcamentos-zero.test.ts` (DA23). Nunca rodar a suíte em dois processos ao mesmo tempo (Postgres compartilhado).

### Reversão

A migração só acrescenta (e troca o corpo de `app.auditar()`, que continua gravando `NULL` em `canal` sem contexto); o bloco `down` é vazio. Reverter é recriar o banco de desenvolvimento.

## Mudar por mensagem (fatia 2.1c-1, PR A: banco e regras)

Migração `db/migracoes/20261230000001_mudancas_por_mensagem.sql` (depois de `20261229000001_modo_dono.sql`). Só acrescenta: duas tabelas (`mudancas_config`, `avisos_email`), duas funções `SECURITY DEFINER` no schema `app` (`donos_da_empresa()` e `empresas_para_avisos()`), a função de gatilho `app.mudancas_config_valida` e os gatilhos das tabelas novas; troca os CHECKs de tipo, `dados` e `resumo` de `acoes_dono` (ficam mais largos) e acrescenta `orcamentos_valor_valido_regra_positivo`.

### Tabelas e privilégios (RLS + FORCE, `app.exigir_ator()`, chave estrangeira composta)

| Tabela | O app tem | Observação |
|---|---|---|
| `mudancas_config` | `SELECT`, `INSERT` | uma linha por mudança (`origem` `modo_dono` ou `desfazer`); `itens` em JSON (até 20 itens, 90.000 bytes); `criado_em` é a hora do relógio do banco, em milissegundos (D18); sem `UPDATE` nem `DELETE` (nada se apaga); auditada com canal |
| `avisos_email` | `SELECT`, `INSERT`, `UPDATE (estado, tentativas, proxima_em, enviado_em, erro)` | fila do e-mail: uma linha por dono ativo e aviso, de três tipos: `mudanca` (mudança de dinheiro), `ligada` (primeira ligação da secretária) e `pagamento` (evento da conta do Mercado Pago, com a coluna `chave`); `chave` e `conteudo` não têm `UPDATE`; `tentativas` de 0 a 7; `erro` é código fechado (`^[a-z_]{1,40}$`); sem auditoria (fila não é decisão) |

`mudancas_config` recusa ator de sistema (`app.modo_dono_ator_pessoa`, como as tabelas do Modo Dono). `avisos_email` só tem `app.exigir_ator()`: quem atualiza a fila (o envio da PR B) grava com `ATOR_AVISOS`, que só existe no código (D21). Quem insere um aviso de `pagamento` é a conta do dono que confirma ou desliga, ou o ator de pagamento (`...0004`) quando a recusa ou a perda de acesso vem do Mercado Pago, sempre na mesma transação da mudança.

Migração `db/migracoes/20261231000001_empresas_para_avisos.sql` (PR B, D34): `CREATE OR REPLACE` de `app.empresas_para_avisos()` sem o filtro de conta ativa. A `20261230000001` não muda.

Migração `db/migracoes/20270116000001_avisos_pagamento.sql` (B2a, PR C, etapa 1). Só acrescenta: a coluna `chave` (nula nas linhas antigas), o tipo `pagamento` no CHECK `avisos_email_tipo_valido`, o CHECK `avisos_email_tipo_coerente` trocado (`pagamento` exige `conteudo` e `chave` e proíbe `mudanca_id`), o CHECK `avisos_email_chave_valida` (`^[a-z_]+:[0-9a-f-]{36}:[0-9a-z-]{1,40}$`) e o índice único parcial `avisos_email_pagamento_key` (empresa, conta e chave, só para `tipo = 'pagamento'`). Sem GRANT novo: `chave` e `conteudo` ficam sem `UPDATE` para o app, de propósito. Só para frente. Não reverter o programa com aviso `pagamento` pendente: a versão anterior o encerra como `falhou`, `mudanca_invalida`, e ele não volta.

### Gatilhos de `mudancas_config`

- `_0_exigir_ator` e `_1_ator_pessoa`, como no Modo Dono.
- `_2_valida` (`app.mudancas_config_valida`, SECURITY INVOKER, `search_path = pg_catalog`): a conta gravada é a do ator (`42501 mudanca_conta_diferente_do_ator`); a origem combina com o canal (`modo_dono` só com o canal `modo_dono`, `desfazer` sem canal: `23514 mudanca_canal_invalido`); um desfazer aponta para uma mudança do Modo Dono da mesma empresa (`23514 desfazer_invalido`); uma mudança do `modo_dono` só existe com o "sim" da ação (D17): a ação tem de ser desta empresa, estar `executando`, ser da mesma conta e do mesmo tipo, senão `23514 mudanca_sem_acao`; `criado_em` é `date_trunc('milliseconds', clock_timestamp())` (D18): a hora da gravação, não a do começo da transação, e truncada para a ordem da lista (`(criado_em, id)`) ser a da coluna que o índice tem.
- `_auditoria`: como as outras tabelas do Modo Dono.

### Funções `SECURITY DEFINER` (schema `app`)

- `app.donos_da_empresa()`: contas ativas de papel `dono` da empresa atual (id, nome e e-mail), em ordem de id. Lê `plataforma.contas`, por isso é função de definidor.
- `app.empresas_para_avisos()`: empresas que têm algum dono de papel `dono`, ativo ou não (D34; antes o filtro era de conta ativa). Uma empresa só com funcionário fica de fora. **Não filtra `public.empresas.ativo`**: `plataforma.empresas` não tem essa coluna e o RLS de `public.empresas` não deixa ler sem contexto. O envio visita uma empresa desativada e gasta uma consulta para descobrir; a conferência é de `reservarProximo`.

As duas: `REVOKE ALL FROM PUBLIC`, `EXECUTE` só para `zapat_app`, `search_path = pg_catalog`.

### CHECKs trocados e novos

- `acoes_dono_tipo_valido`: os 8 tipos de antes e os 7 de mudança.
- `acoes_dono_dados_cifrados` (até 80.033 bytes) e `acoes_dono_resumo_cifrado` (até 12.033 bytes): acompanham os limites de 20.000 caracteres de JSON e de 4.000 caracteres e 12.000 bytes do resumo.
- `orcamentos_valor_valido_regra_positivo`: `NOT (origem = 'desconto' AND aprovado_por IS NULL AND valor_centavos IS NOT NULL) OR valor_centavos > 0` (ver "R$ 0 (D7)").

### Ordem das travas (D14)

Classe de trava consultiva **`7306`** (mudanças e desfazer da empresa, `mudancas:<empresa>`): só põe em fila as mudanças e os desfazer da mesma empresa entre si. Não trava linha nenhuma. Nenhuma outra classe usa `7306`; a lista das classes está em "Travas (ordem e por quê)".

`aplicar` e `desfazer` (módulo `src/db/mudancas-config.ts`) seguem sempre esta ordem, e o desfazer toma a trava 1 **antes** de ler a mudança:

1. empresa existe (leitura simples, sem trava): senão `nao_encontrado`;
2. trava 1 (`pg_advisory_xact_lock(7306, hashtext('mudancas:<empresa>'))`);
3. `SAVEPOINT`;
4. as linhas de `servicos` com `antes`, numa consulta só, `ORDER BY id`, `FOR NO KEY UPDATE`;
5. `regras_orcamento` (`INSERT ... ON CONFLICT DO NOTHING` e depois `FOR NO KEY UPDATE`) e `secretaria_config`, do mesmo jeito, se o item as usa;
6. a linha de `empresas`, `FOR NO KEY UPDATE`, **só quando há item `horario` ou `empresa`**: por último, e só então horário e endereço são lidos;
7. conferência, gravação, histórico e avisos.

Por que a linha da empresa fica por último e com `FOR NO KEY UPDATE` (ruling D1, revisto na revisão 1 com carga medida): quem salva um serviço no painel segura a linha do serviço e, na auditoria, ainda toca a linha da empresa (a conferência de chave estrangeira). Se nós segurássemos a empresa enquanto esperamos o serviço, cada um espera o outro (`40P01`, 19 casos em 250 rodadas com o esquema anterior). Segurando a empresa só no fim, o círculo não fecha. `FOR NO KEY UPDATE` não barra a conferência de FK do painel e continua excluindo quem deve esperar: `substituirHorarios` e `salvarEmpresa` (`FOR UPDATE`), a agenda e a secretária (`FOR SHARE`) e outra mudança ou desfazer (a trava 1). Uma mudança de tom com endereço segura a secretária e espera a empresa: é a ordem certa (serviços, regras, secretária, empresa), e é ela que deixa a conta fechar sem ciclo.

Efeito no painel: uma mudança de horário aberta segura `FOR SHARE` da empresa (a agenda espera); uma mudança de preço aberta não segura a empresa; a inserção em `public.auditoria` nunca espera nenhuma das duas (MP-K6a e MP-K6b). Carga (MP-K8, 16 conexões, 20 s): cada rodada lê o preço e o sábado do banco antes de preparar; o painel (salvar empresa duas vezes, horários, serviço com descrição nova a cada rodada, regras do serviço com desconto máximo novo a cada rodada e regras do painel) muda valor, enquanto aplicar e desfazer rodam junto. Gravar o mesmo valor não gera linha de auditoria e não toca a empresa; por isso a carga tem de mudar valor para formar o impasse. Medido no esquema atual, três execuções: nenhum `40P01` em 400 rodadas (130, 129 e 141), com 65/65, 65/64 e 71/70 preços gravados e desfeitos. Medido no esquema antigo (empresa `FOR UPDATE` primeiro, sem a trava 7306), quatro execuções: `40P01` em todas, de 14 a 21 por execução (19 em 22 rodadas, 21 em 25, 17 em 32 e 14 em 26), mais erros sem código (5 numa execução). O MP-K8 é prova: falha com o esquema antigo e passa com o atual. Também falham com o esquema antigo (medido): MP-K6a, MP-K6b, MP-K9 e MP-T1. Desde a 2.1c-2 PR B, a linha dos profissionais mexidos também é travada, logo depois dos serviços (ver "Entrevista guiada").

### Comparar antes de gravar

Só os campos do item: cada chave de `antes` é comparada com o valor lido da linha travada (valores, nunca texto de JSON). Se qualquer item diverge: `ROLLBACK TO SAVEPOINT` e `ja_alterado`, sem gravar nada (nem as linhas padrão de regras e de secretária).

Preço zero (D15 em `aplicar` e D20 no desfazer, uma função só, `deixaPrecoZero`): depois da conferência, se o item mexe em `precoCentavos` ou `tipoPreco` e o resultado (o item sobre a linha do banco) seria preço 0 com forma diferente de `sob_orcamento`, a recusa é `dado_invalido` em `aplicar` e `preco_zerado` no desfazer; nada é gravado. Divergência tem precedência (`ja_alterado`). Um item que não mexe em preço nem em forma passa, mesmo com preço 0 no banco. O desfazer volta a 0 só quando a forma final é `sob_orcamento`. Serviço criado: não pode existir o `id` (`ja_alterado`) nem outro serviço com o mesmo `lower(nome)`, ativo ou não (`nome_repetido`). Corrida de nome: `23505` em `servicos_empresa_nome_idx` vira `nome_repetido`; `23503` no vínculo da equipe vira `nao_encontrado`. Só `code` e `constraint` do erro são lidos; nunca `.message`.

Limite conhecido: duas trocas de nome cruzadas na mesma mudança (A vira B e B vira A) batem no índice único e voltam `nome_repetido`.

### Cobrança na reserva e preço (B1)

Mudar preço ou forma num serviço com `cobrar_online` para algo que não seja preço fixo acima de zero acrescenta ao item `cobrarOnline` de `true` para `false`, com o serviço já travado. A versão, o e-mail e o desfazer usam esse item completo, então desfazer religa. Nenhum tipo de mudança aceita `cobrarOnline` vindo de fora.

Quem grava `servicos.cobrar_online` (B2a PR D, 28/12/2026): o painel liga e desliga, por `criarServico` e `alterarServico`. Ligar exige conta ligada do ambiente, preço fixo e preço acima de zero (`recusaAoPassarACobrar`); quem já cobra salva com a conta parada. Orçamentos e a mudança por mensagem só desligam. O desfazer religa, sem olhar a conta. Sem migração.

### Desfazer (uma vez, sem apagar)

- Uma vez só: a segunda tentativa é `ja_desfeita` (`UNIQUE` em `desfaz_id`). Desfazer um desfazer é `nao_e_mudanca`.
- Compara só o que vai gravar. Divergência: `ja_alterado` com a lista do que mudou depois (antes = o que a mudança deixou, depois = o que está no banco).
- Serviço criado é desativado (`ativo = false`), nunca apagado, e o vínculo com a equipe fica; a equipe não é comparada nem desfeita. Se o serviço foi editado no painel, as edições ficam (ruling D4).
- Desfazer não grava aviso de e-mail. Todos os itens voltam ou nenhum.
- O desfazer nunca deixa serviço a R$ 0,00 fora de sob orçamento (D20, substitui o P1 da rodada 3, que só olhava o item com `tipoPreco`). Depois da conferência, para cada serviço cujo item mexe em `precoCentavos` ou `tipoPreco`, o preço e a forma finais são calculados sobre a linha do banco. Preço 0 com forma diferente de `sob_orcamento` (fixa ou a partir de) recusa com `preco_zerado`; nada é gravado, nem os outros itens da lista. `lerItens` não muda: o histórico lê o zero. Caso que o painel causa: a mudança põe R$ 60,00 numa forma sob orçamento, o painel troca a forma para fixo, e o desfazer, que voltaria o preço a 0, é recusado (MP-U14).
- Custo aceito (D20): um serviço que era a R$ 0,00 numa forma fixa ou a partir de não volta pelo desfazer, mesmo quando o item só mexe na forma. O desfazer não sabe se o zero já existia antes da mudança (o item guarda só o que a mudança alterou). Quem desfaz vê `preco_zerado` e acerta no painel. Se o item só mexe na forma, o desfazer passa depois desse ajuste (MP-U14); se o item traz preço, o ajuste vira divergência e a resposta passa a ser `ja_alterado`.

### "Sim" e estado final na mesma transação

`executarAcao` consome o "sim" (`aberta` para `executando`) e, numa transação só, chama `aplicar` e leva a ação ao estado final (`confirmada` com `alvo_id`, ou `falhou` com o motivo). Se a transação cai, a ação é relida: `confirmada` ou `falhou` valem como gravados (o COMMIT pode ter ido e só a resposta se perdeu); ainda `executando` tenta virar `interrompida`. Se essa troca não vale (o COMMIT chegou antes dela), a ação é relida uma vez e vale o que está no banco (D16). Assim `executando` quer dizer que nada foi gravado. O laço e `interromperAcao` não mudaram (ruling D2). A mudança do `modo_dono` só existe com a ação `executando` (D17, `mudanca_sem_acao`): o banco não aceita mudança sem o "sim".

### Limites conhecidos

- Trocas de nome cruzadas: ver acima.
- Pode chegar repetido o e-mail de um aviso cujo registro de envio se perdeu, ou cujo envio saiu depois de 60 s (D24, D35; caso raro). Quem limita o total é o prazo de 60 s do aviso; o transporte SMTP só corta conexão morta, em 90 s (D35): servidor que confirma depois de 60 s ainda gera cópia. Se gravar o resultado der erro, o sistema tenta de novo na hora; se as duas gravações falham, o aviso fica `pendente` e volta depois da espera.
- Empresa cujo único dono está desativado: o aviso termina `falhou` com `destinatario_inativo` (D34), e a tela diz "Não conseguimos confirmar…".
- Aviso de empresa desativada não é enviado (D22): termina `falhou` com `empresa_inativa`, mesmo que a empresa volte a ser ativa.
- O banco não distingue `ATOR_AVISOS` de uma pessoa (D21): a fronteira é o teste AV-F.
- Número de tempo que ainda vira preço: "de 30 a 40 min" (30), "das 9 às 14" (9), "1 hora e 30" (30), "10 a 15 por cento" (10), "30 minutinhos" e "30 m" continuam valendo como preço (o leitor não sabe a faixa nem o horário; quem protege é o resumo). Efeito contrário: "aprova por 350 dia 20" deixou de valer (falha fechada, de propósito). Nas ferramentas de preço e de serviço novo (PR C), esses casos são recusados pela lista fechada da conferência (`numero_nao_e_preco`); a aprovação de orçamento segue como antes.

### Envio dos avisos e histórico (PR B)

- **Um aviso por vez (D25).** Cada passo é uma transação curta: a reserva (`FOR UPDATE OF avisos_email SKIP LOCKED`, que pula aviso travado por outra sessão), o envio fora de transação e o registro do resultado. Teto de 50 envios por chamada.
- **Vencido (D26).** `estado = 'pendente' AND (tentativas = 0 OR proxima_em <= agora)`, pela ordem `proxima_em, id`. A 1ª tentativa não depende do relógio do processo: a linha nasce com o relógio do banco.
- **Registro só vale para a tentativa atual (D24).** O resultado grava com `WHERE id = … AND estado = 'pendente' AND tentativas = n`. Um resultado atrasado não sobrescreve o mais novo; quando não bate, a linha fica como está e o log registra `registro_descartado`.
- **Prazo de 60 s por envio.** Passou disso, conta como falha `prazo`; o resultado que chegar depois é descartado. A chamada da empresa termina ali (D37): os outros avisos dela ficam para a próxima passada, e a rodada segue para a empresa seguinte.
- **Transporte SMTP (D35).** `src/email/smtp.ts` põe `connectionTimeout` 20 s, `greetingTimeout` 15 s e `socketTimeout` 90 s, com a URL na mesma opção (o padrão do nodemailer é 2 min e 10 min). Conectar e receber a saudação acontecem antes de a mensagem sair, então desistir ali não gera cópia. O `socketTimeout` corre também depois da entrega, à espera do "aceito": por isso fica acima dos 60 s do aviso e só fecha conexão morta. Vale também para os e-mails de senha.
- **Esperas.** Depois da falha das tentativas 1 a 6, a linha volta a `pendente` com `proxima_em` pela espera (5, 15, 60, 180, 360 e 720 min). A 7ª falha termina em `falhou`.
- **Códigos de `erro`** (`CodigoDeFalhaDeEnvio` e `CodigoDeEncerramento` em `src/dominio/avisos.ts`):

| `erro` | Quando | Estado final |
| --- | --- | --- |
| `falha_envio` | o envio falhou | `pendente` com espera; `falhou` na 7ª |
| `prazo` | o envio passou de 60 s | igual ao anterior |
| `empresa_inativa` | a empresa está desativada (D22) | `falhou`, sem tentativa |
| `sem_resposta` | a 7ª tentativa foi reservada e o resultado nunca chegou (D23); vale na visita seguinte | `falhou` |
| `destinatario_inativo` | o dono não é mais dono ativo da empresa, ou não tem e-mail | `falhou`, sem tentativa |
| `mudanca_invalida` | a mudança não existe mais ou os itens não leem; no aviso `pagamento`, o conteúdo não se lê ou a conexão não é da empresa | `falhou`, sem tentativa, se o conteúdo não se lê; `falhou`, sem e-mail e com a tentativa da reserva já contada, se a conexão é de outra empresa |
| `sem_efeito` | aviso de conta do Mercado Pago que não vale mais na hora do envio: conta religada, trocada ou desligada, ou sem problema | `falhou`, sem e-mail (a reserva já contou uma tentativa); não conta como enviado nem como falha no resumo; log `info` |

- **Empresa desativada.** Nenhum e-mail sai. `app.empresas_para_avisos()` não filtra `ativo`; a conferência é de `reservarProximo`, dentro de `comEmpresa` (termina `falhou`, `empresa_inativa`, D22).
- **Endereço.** Sai só de `app.donos_da_empresa()`, nunca de `avisos_email.conta_id` direto (o banco não confere que a conta é da empresa).
- **Log.** Só ids, códigos e contagens (`empresaId`, `avisoId`, `mudancaId`, `tentativa`, `codigo`). Nunca endereço, nome, assunto, linha da mudança, rótulo da conta do Mercado Pago nem mensagem de erro do servidor de e-mail.
- **Aviso de conta do Mercado Pago (B2a, PR C).** Para `tipo` `pagamento`, a conta é lida depois da reserva e fora de transação, pelo leitor injetado no envio (`contaDoAviso`); o nome da conta vem dele, e a fila não lê `mp_conexoes`. Sem leitor, ou com falha, o aviso sai sem o nome, só com o número. O encerramento `sem_efeito` sai dessa leitura (ver a tabela de códigos).
- **Desfazer.** A tela explica `preco_zerado` e manda ajustar o preço no painel: o desfazer não cria R$ 0,00 fora de sob orçamento (D20). A tela não promete "ajuste e desfaça de novo": se a mudança mexeu no preço, depois do ajuste a resposta é `ja_alterado`. A rota usa `exigirConfigurador`, com teste: funcionário e conta de outra empresa são recusados pela rota, não pelo módulo.

### Conversa (PR C)

- **Leituras novas.** `lerConfiguracao` (serviços ativos e desativados, profissionais ativos, horários, regras, texto e endereço; pela conexão da aplicação, com RLS, sem gravar) e `atendimentosFuturosNosDias` (confirmados futuros nos dias pedidos, sem nome de cliente). `verHorariosLivres` responde "serviço desativado" para serviço inativo (D41).
- **Equipe antes do "sim" (D39).** O "sim" de serviço novo confere quem da equipe ainda está ativo. Entre essa conferência e a gravação da equipe há uma corrida de milissegundos.
- **Fila de pedidos (D74 a D81).** A chave `fila` de `acoes_dono.dados` guarda os pedidos seguintes, em JSON cifrado e imutável, sem migração. Limites: 3 pedidos na fila (4 por mensagem), 9.000 caracteres de JSON e 3 s entre o resumo e o "sim" de um pedido da fila (`FILA_MAX_PEDIDOS`, `FILA_MAX_CARACTERES`, `ESPERA_DO_RESUMO_DA_FILA_MS`).
- **Aviso "ainda cita".** O resumo do texto de informações lê qualquer número do texto como dinheiro possível: um endereço "123" casa com um serviço de R$ 123,00. O aviso do dia só enxerga o nome do dia, não faixas: "de segunda a sábado" não cita a quarta.
- **Limites conhecidos.**
  - D58: se o painel muda a outra metade do preço do mesmo serviço nos 15 minutos entre o resumo e o "sim", o "Pronto" cita um preço que não vale. O painel não é sobrescrito, e o histórico registra o campo certo.
  - D73: aumento dito sem palavra da lista e sem sinal ("corte ganha 5 reais", "5 reais extras"); número solto no texto de informações ("Corte 50" para "Corte 55"); recusa numa resposta do modelo e preparo em outra. O dono vê o resumo com "de R$ 50,00 para R$ 5,00" antes do "sim".
  - Frases recusadas (D67, D68, D71; parecer 3, O4; parecer 4, O4). Limite com "pra cima" ("de 300 pra cima eu decido"), nome de serviço com palavra de aumento ("redução de medidas 150", "aumento de cílios 80"), preço final com verbo na mesma frase de uma palavra de aumento ("aumenta o corte até 55", "aumenta o corte, vai ser 55", "aumenta o corte, quero 55"; sem a palavra de aumento, "vai ser 55" e "quero 55" valem), duas ordens na mesma frase ("tira a escova e cadastra luzes 60 min 80 reais") e "adiciona" para cadastro de serviço com preço. A saída que sempre vale: "corte para 55", "desconto máximo para 15%", "cadastra ...", e para limite "acima de 300 eu decido".
  - Texto de informações (parecer 3, O5): a conferência conta os valores, não a que serviço pertencem. Tirar um pedaço de "Corte a R$ 50,00. Barba a R$ 40,00." pode deixar "Corte a R$ 40,00.", e isso é aceito. O resumo mostra o pedaço tirado.
  - (a) Se o modelo chamar só uma `preparar_` para uma mensagem com dois pedidos, o sistema não sabe do segundo e não avisa. Vale também a recusa numa resposta do modelo com preparo em outra (D73, c).
  - (b) Se o processo cair depois de gravar o primeiro e antes de mostrar o segundo, o dono fica sem o texto de resultado e sem o segundo resumo. Nada é gravado duas vezes; a vez se perde.
  - (c) Janela de 24 horas: se a conversa vira com o resumo aberto, a mensagem seguinte abre outra conversa, e nem o resumo nem a fila são avisados. Nada confirmado se perde, porque o dono não disse "sim".
  - Antes da 1.4 (WhatsApp real): se só o segundo resumo não chega, o dono vê "Pronto, mudança gravada", responde "ok" e grava o que não leu. Hoje não acontece, porque `main.ts` liga só o simulador. Com o WhatsApp, a entrega que falha tem de descartar a ação.

### Para testes

Arquivos novos: `test/mudancas-banco.test.ts` (MP-B: catálogo, privilégios, gatilhos, CHECKs), `test/mudancas-dominio.test.ts` (MP-D, puro), `test/mudancas-config.test.ts` (MP-A, MP-U, MP-L), `test/mudancas-acao.test.ts` (MP-E, MP-K), `test/mudancas-fronteira.test.ts` (MP-F, estático e pelas listas do banco), `test/modo-dono-porcentagem.test.ts` (MP-P) e `test/modo-dono-valor.test.ts` (MP-V, acréscimos). A ação de origem nos testes de dados é gravada direto em `acoes_dono`, no formato que `prepararMudanca` grava. Da PR B: `test/avisos-email.test.ts` (AV, fila e envio no banco real, com enviador de teste; AV-22a, AV-22c, AV-22d e AV-25 a AV-30 na rodada 2), `test/avisos-fronteira.test.ts` (AV-F, estático), `test/mudancas-web.test.ts` (AV-W e HW, rotas e cursor; AV-W4 e HW-25/HW-26 na rodada 2), `test/email.test.ts` (EM, acréscimos; EM-6 o transporte e EM-7 U+2028/U+2029) e o auxiliar `test/ajudantes/mudancas.ts`.

### Reversão

Só acrescenta. Os três CHECKs de `acoes_dono` ficam mais largos (voltar exige apagar as ações novas). Em desenvolvimento, recriar o banco.

## Ligar e desligar a secretária (fatia 2.1c-2, PR A, R20)

Migração `db/migracoes/20270105000001_ligar_secretaria.sql`. Só acrescenta.

- **`secretaria_config.ligada`** (`NOT NULL`, padrão `false`, `UPDATE` para o app) e **`primeira_ligacao_em`** (sem `UPDATE` para o app; quem grava é o gatilho, e o valor que vier num `INSERT` é ignorado).
- **As linhas existentes foram preenchidas com `ALTER COLUMN ... TYPE ... USING`**, não com `UPDATE`: na migração, com `FORCE ROW LEVEL SECURITY` e sem empresa no contexto, o `UPDATE` muda 0 linhas sem dar erro.
- **`app.minimo_da_secretaria()`** (`SECURITY INVOKER`): uma linha com `tem_nome`, `tem_servico`, `tem_horario`, `tem_profissional` da empresa do contexto. É a única definição do mínimo: gatilho, laço e telas usam esta.
- **Gatilho `secretaria_config_1b_ligar`**: ao passar para ligada sem o mínimo, `23514` com a restrição `secretaria_config_minimo`. Só confere na passagem: desativar o único serviço depois não desliga, e por isso a R20 confere `ligada` e o mínimo a cada mensagem (`lerSituacao`).
- **`avisos_email`** ganhou `tipo` (`mudanca` ou `ligada`) e `conteudo` (até 90.000 bytes). `mudanca` exige `mudanca_id` e proíbe `conteudo`; `ligada`, o contrário. Índice único: um aviso `ligada` por dono, uma vez na vida da empresa.
- **Travas:** `ligar` e `desligar` (`src/db/secretaria-ligar.ts`) começam pela trava consultiva 7306, a mesma das mudanças por mensagem, e só depois travam a linha de `secretaria_config`. O comando mora em `src/db/ligacao-comum.ts` e serve aos dois.
- **Para a 1.4:** com a secretária desligada, `receber` recusa com `nao_ligada` **antes** de gravar. A mensagem não fica no banco da conversa; quem a guarda é a fila do webhook (R6), que não deve tentar de novo nesse caso. Erro ao ler a situação sobe como exceção, e esse sim é para tentar de novo. Dois cuidados: a reentrega com o mesmo `idExterno` de uma mensagem que ficou pendente volta `duplicada` sem tratá-la (já era assim antes desta fatia), e aprovar orçamento no painel grava mensagem da secretária ao cliente mesmo com ela desligada (é ação do dono).
- **Pendentes ao ligar:** `ligar` marca como processadas as mensagens de cliente que sobraram pendentes em conversas `whatsapp` ativas.
- **Reversão:** o código antigo ignora `ligada` e volta a responder só pelo nome. Aviso `ligada` ainda na fila termina como `mudanca_invalida` no código antigo: esvazie a fila antes.

## Entrevista guiada (fatia 2.1c-2, PR B)

O banco e as regras (PR B); a conversa que usa isto está em "A conversa da entrevista (PR C)", abaixo. Migração `20270106000001_entrevista.sql` (só acrescenta; aplica também num banco que já tenha a `20270110000001`, medido sem dados).

### Tabela e colunas

- **`entrevista_config`**, uma linha por empresa: `SELECT`, `INSERT` e `UPDATE` só em `ramo`, `situacao`, `resolvidos`, `ofertas_de_ligar` e `teto_em`; sem `DELETE`; auditada; só pessoa grava (nunca ator de sistema). `resolvidos` guarda os assuntos opcionais já tratados (`contato`, `politicas`, `descontos`, `perguntas`), sem CHECK contra repetidos: quem evita é `src/db/entrevista.ts`. O que falta perguntar **não** é gravado: `proximoPasso` (`src/dominio/entrevista.ts`) calcula a partir do cadastro real, então o que o dono muda no painel conta sozinho.
- **`chamadas_dono.entrevista`**: separa o custo da entrevista.
- **`mudancas_config.aviso_na_ligacao`**: o e-mail desta mudança de dinheiro vai no da primeira ligação. O CHECK só aceita em mudança de dinheiro feita por mensagem.
- Tipos novos em `acoes_dono` e `mudancas_config`: `criar_servicos`, `mudar_equipe`, `mudar_perguntas`, `ligar_secretaria`. Os alvos novos são `profissional` e `servico_perguntas`, e `secretaria` ganhou o campo `ligada`.

Os modelos de ramo ficam em `src/dominio/ramos.ts`, no código, e `src/secretaria` não pode importá-los (teste `ramos-fronteira`, R20).

### Aplicar e desfazer

- **Ordem das travas** (estende a D14): 7306, serviços, profissionais, `regras_orcamento`, `secretaria_config`, `empresas`. Tudo sempre por id crescente. MP-K10 e MP-K10b rodam a carga contra o painel: nenhum `40P01`.
- **Um e-mail só:** com a entrevista em andamento e a secretária nunca ligada, a mudança de dinheiro não gera e-mail. Tudo sai no da primeira ligação, que por isso traz preços, descontos, o valor acima do qual o dono decide e a marca "pago na reserva". Campo de dinheiro novo tem de entrar também em `ConteudoLigada`, ou o adiado nunca chega.
- **Ligar por mensagem** usa os mesmos efeitos do painel (`efeitosDeLigar`). Sem o mínimo: `minimo_incompleto`.
- **Desfazer profissional criado** desativa. Com atendimento futuro `confirmado` ou `proposto`: `tem_agendamento`.
- **Mudança que esta versão não conhece** aparece no histórico sem detalhes e não se desfaz (`versao_nova`).
- Serviço criado nasce com a cobrança na reserva desligada.

### Limites conhecidos

- Um serviço desativado entre a leitura e a gravação ainda entra na lista do profissional. Inofensivo: só serviço ativo conta no mínimo e aparece para o cliente.
- `mudar_equipe` cabe de 60 a 130 vínculos, conforme o tamanho dos nomes: o resumo mostrado ao dono (4.000 caracteres) estoura antes dos dados da ação (20.000). A recusa tem texto próprio (PR C).
- Se alguém liga a secretária enquanto um desfazer ainda grava, a mudança desfeita mostra a nota "Primeira ligação" no histórico sem dever. O e-mail sai com o preço certo.

### A conversa da entrevista (PR C)

Sem migração. Peças: `src/dominio/entrevista.ts` (textos, próximo passo, `linhaDaEntrevista`), `src/modo-dono/laco-dono.ts` (`seguirEntrevista`, oferta, "pular", teto), `src/web/rotas/secretaria-comecar.ts` (página "Começar"). Decisões: `decisoes.md`, seção 27, "PR C".

- **Dois conjuntos de 27 ferramentas** e dois prompts, cada um com a sua versão. A conversa pode passar por ambos, por isso empresa com entrevista sempre pede à API que descarte o raciocínio antigo inválido.
- **Custo:** `custoDaEntrevista` (por empresa, contra o teto próprio) e `custoNaConversa` (descontado do teto e do alerta comuns). `conversas_dono` guarda o total cheio.
- **A linha da entrevista** entra por último na mensagem do turno, só com rótulos e textos fixos: nunca texto escrito pelo dono. Ela diz também em que ferramenta cada resposta é gravada; sem isso, o modelo real perdia a forma de pagamento em 3 de 8 conversas.
- **Sem linha em `entrevista_config`**, o Modo Dono é o de antes, com três ferramentas a mais.

## Cobrança na reserva (fatia B1, PRs A e B)

Migração `20270110000001_cobranca_na_reserva.sql`. Código: `src/dominio/pagamento.ts` (regras puras), `src/db/cobrancas.ts` (dentro da transação de quem marca), `src/db/pagamentos.ts` (resolver, liberar, checkout) e `src/pagamento/checkout.ts` (abre o pagamento, com a chamada ao Mercado Pago injetada). Decisões: `decisoes.md`, seção 26.

### Ator

`ATOR_PAGAMENTO = 00000000-0000-4000-8000-000000000004` (`src/dominio/atores.ts`). Confirma, libera e devolve, e vence a conta autorizada que ninguém confirmou (ver "Conversa com o Mercado Pago"). Não marca, não cancela, não remarca e não grava no financeiro.

### Transições de `agendamentos` (`app.agendamento_transicao`)

| De | Para | Quem | O gatilho confere |
| --- | --- | --- | --- |
| `proposto` | `confirmado` | só `...0004` | pagamento da cobrança com `confirmou`, `approved`, sem devolução e do valor do agendamento |
| `expirado` | `confirmado` | só `...0004` | o mesmo, mais `motivo_fora_da_agenda` com o profissional travado; R1 pela exclusão |
| `proposto` | `expirado` | só `...0004` | `reserva_ate` passou, ou a cobrança está `criando` |
| `proposto` | `cancelado` | todos menos `...0004` | nada |
| `confirmado` | `cancelado`, `remarcado` | todos menos `...0004` | como antes |

O resto é `agendamento_imutavel` (`proposto` nunca vira `remarcado`; `expirado` nunca vira `cancelado`). Na inserção, `agendamentos_3_pagamento` só aceita `proposto` do link ou da secretária em serviço com `cobrar_online`, e recusa `confirmado` novo desses dois atores em serviço que cobra (`42501`, `constraint = 'servico_exige_pagamento'`: o nome existe para o código distinguir a recusa sem ler a mensagem).

### Tabelas (RLS + FORCE, `app.exigir_ator()`, chaves compostas, sem DELETE)

| Tabela | O que guarda | Quem grava |
| --- | --- | --- |
| `mp_conexoes` | contas do Mercado Pago da empresa; uma `ligada` por vez; `rotulo` é o nome da conta, cifrado (nulo se o Mercado Pago não informou) | pessoa e `...0004` |
| `mp_chaves` | chaves cifradas da conta; **sem auditoria**, por ser credencial | pessoa e `...0004` |
| `mp_autorizacoes` | a tentativa de ligar a conta e, depois de autorizada, a conta à espera de confirmação (chaves cifradas, 15 minutos); no máximo uma com chaves por empresa. **Sem auditoria**, como `mp_chaves` | pessoa; `...0004` só para vencer |
| `cobrancas` | uma por agendamento reservado: referência, valor, `reserva_ate`, endereço, estado (`criando`, `aguardando`, `paga`, `encerrada`) | insere link ou secretária; `...0004` atualiza estado, endereço, conferências e falhas; uma pessoa só muda `conferir_em` (para religar a conta). Só vira `paga` com um pagamento desta cobrança com destino `confirmou` |
| `cobrancas_avisos` | o que um aviso mandou consultar, até 20 por cobrança; não é prova de pagamento | `...0004` |
| `pagamentos` | cada pagamento informado e o seu `destino` | `...0004` |
| `devolucoes` | uma por pagamento devolvido, sempre do valor inteiro do pagamento; o id é a chave de idempotência | `...0004`; a pessoa só pede nova tentativa |

Cobrança que teve endereço só vira `encerrada` depois de uma consulta com sucesso posterior a 1.485 minutos (24 h 45 min) da criação: Mercado Pago fora do ar atrasa o fechamento, nunca esquece um pagamento.

**Remarcação:** a cobrança fica no agendamento original. Para saber se um atendimento está pago, siga `remarcado_de_id` com `cobrancaDoAgendamentoNaTransacao`; olhar só a linha atual responde "não pago" para um pago que foi remarcado.

### Fila em `plataforma`

`cobrancas_referencia` (referência para empresa) e `tarefas_pagamento` (`liberar`, `conferir`, `devolver`, `renovar`, `apagar_chave`, `descartar_autorizacao`), mantidas por gatilhos `SECURITY DEFINER` que usam **só NEW e OLD**: com FORCE RLS, ler `public` ali dependeria da empresa da transação. O id de `liberar` é o do **agendamento**; o de `conferir`, o da cobrança. A tarefa `descartar_autorizacao` é o id da conta autorizada que ninguém confirmou: vence em `confirmar_ate`, existe só enquanto a espera tem chaves (`app.pagamento_espelho_autorizacao`), e entra na volta do laço que só mexe no banco, junto com `liberar`. O app não lê as tabelas; usa `plataforma.empresa_da_cobranca(referencia)` e `plataforma.pagamentos_a_fazer(tarefas, limite)`, que devolvem só ids.

### Ordem das travas

Empresa (`FOR SHARE`), cliente (consultiva 7301, só ao marcar), conexão (`FOR SHARE`, só ao marcar serviço pago), profissional (`FOR UPDATE`), agendamento, cobrança, pagamento, devolução, aviso de e-mail (`avisos_email`). Quem não precisa de uma pula, mas nunca volta atrás. A trava do profissional ao resolver impede confirmar por cima de um compromisso criado no mesmo instante. A linha do serviço não é travada ao marcar: as mudanças de configuração a travam antes da empresa, e as duas ordens opostas poderiam se esperar para sempre.

**Contas do Mercado Pago** (`src/db/mp-conexoes.ts`): empresa, autorização, conexões (por id), chaves, cobranças, devoluções, `avisos_email`. Confirmar e guardar travam a empresa (`FOR NO KEY UPDATE`) e depois a linha da autorização. Vencer e descartar travam só a linha da autorização. Migração que altera `mp_conexoes` e `plataforma.tarefas_pagamento` segue a mesma ordem, a conexão primeiro: o programa trava a conexão e só depois grava a tarefa, pelo gatilho. Só a perda de acesso (`marcarSemAcesso`) trava as linhas pendentes de `avisos_email` com `FOR UPDATE`, as de todos os donos de uma vez, depois das chaves. A recusa de renovação só insere.

**Aviso de e-mail da conta (B2a, PR C).** Confirmar, desligar, a recusa de renovação e a perda de acesso gravam o aviso de e-mail na mesma transação da mudança, um por dono ativo, com chave única por evento. O envio sai depois, fora da transação, e servidor de e-mail fora do ar não desfaz a mudança. Chaves e decisões: `docs/decisoes.md`, seção 26, "B2a, PR C"; a tabela e a migração de `avisos_email` estão em "Mudar por mensagem".

### Resolver

`resolver` compara o que o Mercado Pago respondeu com a cobrança e com a conta **da cobrança** (não a ligada hoje) e aplica a primeira regra que casar; a tabela está nos comentários de `aplicarRegras`. O pagamento `confirmou` é gravado **antes** do UPDATE do agendamento, porque o gatilho o procura. A volta de `expirado` roda em `SAVEPOINT`: se alguém ocupou o horário no mesmo instante, desfaz só ela e devolve.

No COMMIT, um pagamento que vira `confirmou` exige o agendamento `confirmado`, e um que vira `devolver` exige a devolução. Atualizar taxa ou situação depois, sem mudar o destino, não confere de novo: o dono pode ter cancelado o atendimento pago.

### Conversa com o Mercado Pago (PR B)

Migração `20270110000002_ligar_mercado_pago.sql` (só `mp_autorizacoes`). A rede nunca roda dentro de `comEmpresa`: cada passo reserva numa transação curta, chama o Mercado Pago fora dela e grava o resultado em outra.

| Peça | Código |
| --- | --- |
| Porta, adaptador real e falso | `src/pagamento/{provedor,mercado-pago,falso}.ts` |
| Chaves da conta: ligar, renovar, desligar, apagar | `src/db/mp-conexoes.ts`, `src/pagamento/acesso.ts` |
| Conferir uma cobrança | `src/db/conferencias.ts`, `src/pagamento/conferencia.ts` |
| Devolver | `src/db/devolucoes.ts`, `src/pagamento/devolucao.ts` |
| Lista de devoluções e "Tentar de novo" (B2a, PR F) | `src/db/devolucoes-abertas.ts` (uma consulta sem trava, 100 mais antigas, e `reabrir`: `UPDATE` só de `falhou`), `src/dominio/devolucao-aberta.ts` (regra pura), `tentarDevolucaoDeNovo` em `src/pagamento/online.ts` (acorda o laço só em `reaberta`) |
| Laço | `src/db/fila-pagamentos.ts`, `src/pagamento/laco.ts` |
| Fachada que as rotas usam | `src/pagamento/online.ts` (`painel.pagamento`; `null` = desligado neste ambiente) |
| Rotas | `src/web/rotas/{aviso-mercado-pago,pagamento,link-marcacao}.ts`, `src/web/senha-de-novo.ts` |

- **`mp_autorizacoes`**: a tentativa de ligar a conta e, depois, a conta à espera de confirmação (migração `20270115000001_conta_a_confirmar.sql`, PR A da B2a). A tentativa vale 10 minutos, é de uso único e só serve à mesma pessoa, sessão e empresa; guarda o hash do estado e o verificador PKCE cifrado. Autorizada, guarda as chaves cifradas e o nome da conta (`conta_rotulo`) por 15 minutos. Sem auditoria, como `mp_chaves`: é credencial.
- **Um caminho só.** `autorizarLigacao` guarda a conta à espera, e `confirmarLigacao` a liga, com a senha já conferida pela rota (`src/web/senha-de-novo.ts`). Não há ligação direta: a conta só entra pela espera. `MpConexoes.ligar` fica só para os testes.
- **Passos de uma conta à espera.** O gatilho `app.mp_autorizacao_transicao` (`SECURITY INVOKER`, relógio do banco) confere cada passo; os quatro desfechos apagam chaves e nome na mesma gravação, porque o CHECK exige.

| De | Para | Quem | O gatilho confere |
| --- | --- | --- | --- |
| (não existe) | criada (`INSERT`) | a pessoa (`conta_id` = ator) | nenhuma coluna de uso, conta, chave, prazo ou desfecho preenchida; `...0004` recusado (`42501`) |
| criada | usada (`usada_em`) | a pessoa | só `usada_em` muda, e antes de `expira_em` |
| usada, sem chaves | autorizada (chaves, conta, nome) | a pessoa | só as colunas de conta mudam; o gatilho grava `autorizada_em` e `confirmar_ate` (agora mais 15 min) e ignora o que veio |
| autorizada | confirmada | a pessoa | antes de `confirmar_ate` (senão `mp_autorizacoes_confirmar_no_prazo`); a mesma conta `ligada` por ela depois da autorização (`ligada_em >= autorizada_em`): a ligação antiga da mesma conta não serve |
| autorizada | descartada | a pessoa | só o desfecho, com as chaves e o nome apagados |
| autorizada | substituida | qualquer pessoa da empresa, menos `...0001`, `...0002` e `...0004` | só o desfecho, com as chaves e o nome apagados |
| autorizada | vencida | `...0004` ou a pessoa (`...0001` e `...0002` recusados) | `clock_timestamp() >= confirmar_ate` |

- **Nome da conta.** `consultarConta` (`src/pagamento/mercado-pago.ts`) chama `GET /users/me` e lê só id, nome, sobrenome, apelido e e-mail. Se falhar ou vier ilegível, a espera segue sem nome, e o registro leva só o código fixo. Se o `id` não for o da troca de código, a ligação falha e nada é guardado. Endereço, telefone e documento da resposta não são lidos. O Mercado Pago não documenta essa chamada: medir na B2b. No nome e no apelido, toda palavra com `@` sai antes do corte. Se o campo de e-mail faltar ou vier fora do formato, vale o primeiro e-mail achado neles, mascarado (`rotuloDaConta`).
- **Reserva de tarefa:** 60 s (`conferindo_ate`, `enviando_ate`, `renovando_ate`). Se o processo cair, outro toma quando ela vence. Quem fecha confere que a reserva ainda é a sua, comparando o instante como texto: o `Date` do Node perde os microssegundos.
- **Conferir:** consulta pelo id o que os avisos trouxeram e os pagamentos ainda em aberto, e depois busca pela referência. O que se achou é resolvido mesmo se outra parte falhou. Falha não gasta um ponto da conferência: repete em 1, 2, 5, 15 e 60 min. Aviso que chega no meio (`avisos_seq` mudou) faz conferir de novo na hora.
- **Devolver:** a tentativa é contada antes do envio, e da segunda em diante consulta o pagamento primeiro; a primeira também consulta quando o pagamento já não está `approved` (`reservar` lê `p.situacao`). São 12 tentativas em 6,36 dias; depois, `falhou`. Pagamento contestado (`charged_back`) visto na consulta conta como tentativa, não manda pedido, grava `erro = 'contestado'` na devolução e grava `charged_back` **no pagamento, na mesma transação** (`registrarFalha`, que trava o pagamento antes da devolução, pela ordem de travas; com `refunded`, não muda). A contestação é a situação do pagamento: as leituras (agenda, gestão, página do cliente, lista do dono e secretária) tratam só `charged_back` e `in_mediation` como contestação, e uma falha que vier depois não a apaga. Um aviso `approved` depois encerra a contestação (B2a, PR F, correções 1 e 2).
- **Chave recusada (401):** renova uma vez e repete uma vez. Não deu: `sem_acesso`, e as tarefas da conta param (adiadas de 24 em 24 h) até religar, ou até uma renovação que já estava em curso dar certo. A tarefa do laço renova 30 dias antes do vencimento; recusa ali só marca `renovacao_recusada`, porque a chave em uso ainda pode valer.
- **Validade curta:** chave que vale 60 dias ou menos só entra na fila do laço depois de metade da validade (`renovando_ate`). Um 401 renova na hora: só o segura uma espera de até 5 min. Sem a espera a fila a daria sempre por vencida e o laço giraria sem parar.
- **Ambiente:** a conta só cobra, confere e devolve se o `ambiente` dela for o da configuração (`criarAcessoMp`, `conexaoLigadaNaTransacao`). Conta à espera de outro ambiente não aparece, e a volta repetida e a confirmação respondem `expirada` sem tocar na linha. O laço apaga as chaves no prazo, seja qual for o ambiente.
- **Trocar ou desligar a conta:** a antiga fica `encerrando` e guarda a chave por 30 dias, e mais enquanto houver cobrança aberta ou devolução pendente. Religar a mesma conta revive a mesma linha e acorda as conferências, as devoluções e os avisos que ficaram sem consulta.
- **Laço:** duas voltas independentes, `liberar` (só banco) e rede (até 4 tarefas ao mesmo tempo, uma por empresa). Tarefa que lança erro fica 60 s de fora. Só `main.ts` inicia.
- **Aviso** (`POST /avisos/mercado-pago/:referencia`): só diz o que consultar. O corpo é descartado; valor e situação vêm sempre da consulta ao Mercado Pago.

### Limites conhecidos

- A diferença entre `>=` e `>` em `reserva_ate` é de um microssegundo e nenhum teste a separa.
- O dono do banco pode desligar os gatilhos, como nas outras fatias.
- Cancelada enquanto a cobrança ainda está `criando` e o processo caiu: a cobrança fica `criando`, sem endereço e sem tarefa. Ninguém tem como pagá-la.
- A janela de 30 dias da renovação está escrita na migração `...0001` (gatilho da fila) e em `mp-conexoes.ts`: mude as duas juntas.
- Processo que cai entre a resposta de uma renovação e a gravação perde a chave nova: a renovação seguinte é recusada e o dono precisa religar. A folga de 30 dias serve para isso.
- Situação de pagamento que o Mercado Pago inventar depois é `resposta_invalida`: a conferência repete e a cobrança não encerra até o código conhecê-la.
- A busca por referência lê até 200 pagamentos por cobrança, e o laço até 500 tarefas por vez: uma empresa com mais de 500 vencidas atrasa as outras.
- Cobrança que ficou numa conta de outro ambiente (configuração trocada com reserva aberta) é conferida de hora em hora sem sucesso, e a devolução dela termina `falhou`. Só acontece em ambiente de teste.
- `mp_autorizacoes` só cresce (nada se apaga, R10); as chaves e o nome saem no desfecho, na mesma gravação.
- O laço lê até 500 tarefas por leitura da fila, somando reserva vencida e espera vencida (ordem por `vence_em`): muitas de um tipo atrasam o outro.
- Os 15 minutos estão na migração `20270115000001` (gatilho) e em `VALIDADE_CONFIRMACAO_MIN` (`src/dominio/pagamento.ts`); um teste compara os dois.
- Sem as variáveis `MERCADO_PAGO_*` o laço não roda: uma conta à espera guarda as chaves, cifradas, até elas voltarem.
- O nome da conta é o que o dono escreveu no Mercado Pago. Telefone ou documento escrito no nome aparece, assim como e-mail disfarçado (com espaços em volta do `@`, ou com arroba de largura total), e um nome só com a letra invisível U+3164 aparece em branco.
- Em `mp_autorizacoes`, o ator dos avisos de e-mail conseguiria gravar `substituida` e, depois do prazo, `vencida`: o banco não o conhece (D21), e nenhum código faz isso.

### Para testes

`test/ajudantes/pagamento.ts` (`mundoPagamento`, `semearReserva`, `confirmarComPagamento`, `vencida`). Reserva vencida: `semearReserva` com `criadaEm` e `reservaAte` no passado. Testes `pagamento-*`, casos `PG` do plano.

Conta à espera (PR A): `autorizacaoNoPasso` (grava a tentativa no passo pedido, com SQL direto), `recuarEspera` (envelhece a espera) e `vencerChaveDaEspera` (`test/ajudantes/mercado-pago-banco.ts`); `falsoComEscolha` (`test/ajudantes/pagamento-online.ts`) escolhe a conta que o falso autoriza. `recuarEspera` e `vencerChaveDaEspera` agem como dono: chame-os antes de abrir qualquer transação de teste, porque o `DISABLE TRIGGER` espera as transações abertas na tabela.

### Reversão

Aplique a migração com a aplicação parada: ela troca restrições de `agendamentos` e, com marcações entrando, pode dar `40P01`; nesse caso nada foi gravado, basta repetir.

A migração só soma e alarga. Depois do primeiro `proposto`, o código anterior não conhece o status: não reverta o código mantendo reservas abertas.

## Orçamento que volta e reserva da secretária (fatia B1, PR C1)

Migração `db/migracoes/20270113000001_orcamento_devolvido.sql` (depois de `20270112000001_respostas_guardadas.sql`). Só acrescenta, e recria `propostas_orcamento_usado_idx` com o mesmo nome. Com o código anterior ela continua funcionando (na revisão 1, 1.803 de 1.804 testes passaram; o que falhou foi o de catálogo, que lista as colunas com `UPDATE`). Código: `src/db/secretaria-agenda.ts` (propor, confirmar, desistir, remarcar, `reservasDoCliente`), `src/db/link-marcacao.ts` (o mesmo limite), `src/db/cobrancas.ts` (contagem e barreira de teste), `src/db/pagamentos.ts` (`resolver`, `dadosDoCheckout`), `src/db/conferencias.ts` (`adiantar`), `src/db/pagina-pagamento.ts` e `src/web/rotas/pagamento-publico.ts` (página). Decisões: `decisoes.md`, seção 26, "PR C1".

### Colunas, CHECK e privilégios

Em `propostas_agendamento`:

| Coluna | Tipo | Quem grava |
| --- | --- | --- |
| `orcamento_liberado_em` | `timestamptz`, nula | o app, com `GRANT UPDATE` só nesta coluna; o gatilho de `agendamentos` a grava, e o gatilho de transição confere cada troca |
| `paga_ao_reservar` | `boolean NOT NULL DEFAULT false` | só no `INSERT` (sem `UPDATE`); guarda a forma de pagamento que o resumo disse ao cliente |

- `propostas_orcamento_liberado_valido` (CHECK): `orcamento_liberado_em` nulo, ou `estado = 'confirmada'` com `orcamento_id` preenchido. Só proposta confirmada com orçamento pode ter orçamento devolvido.
- `devolucoes_motivo_valido` ganha `orcamento_usado` (os outros quatro ficam como estavam).

### Índices de `propostas_agendamento`

| Nome | Colunas e predicado | Para quê |
| --- | --- | --- |
| `propostas_orcamento_usado_idx` (único, recriado) | `(empresa_id, orcamento_id)` `WHERE estado = 'confirmada' AND orcamento_id IS NOT NULL AND orcamento_liberado_em IS NULL` | um orçamento, um atendimento: a proposta que já devolveu o orçamento não conta |
| `propostas_agendamento_resultado_idx` (novo) | `(empresa_id, agendamento_id)` `WHERE agendamento_id IS NOT NULL` | o gatilho de `agendamentos` (`app.agendamento_orcamento`) procura a proposta pelo agendamento; antes não havia índice |
| `propostas_orcamento_liberado_idx` (novo, correção 1 da revisão) | `(empresa_id, orcamento_id)` `WHERE orcamento_liberado_em IS NOT NULL` | as funções de "vencido na volta" olham as propostas devolvidas do orçamento; sem ele, a busca varre a tabela (medido na revisão 1, 24/12/2026: ver `fatos-da-base.md`) |

### Gatilho `agendamentos_5_orcamento`

`AFTER UPDATE` em `agendamentos`, com `WHEN` só nas transições abaixo. Função `app.agendamento_orcamento()` (`SECURITY INVOKER`, `search_path = pg_catalog`, `REVOKE ... FROM PUBLIC`).

| Transição de `agendamentos` | O que faz com a proposta `confirmada` do agendamento (com `orcamento_id`) |
| --- | --- |
| `proposto` → `expirado` ou `cancelado` | solta: `orcamento_liberado_em = clock_timestamp()`, se ainda nulo |
| `expirado` → `confirmado` | prende: volta a nula. Se outra proposta já usa o orçamento, o índice único recusa (`23505`, constraint `propostas_orcamento_usado_idx`) e a confirmação inteira falha |
| `confirmado` → `cancelado` | nada: o atendimento aconteceu e o orçamento segue em uso, como antes |

Por que no banco: a reserva sai de `proposto` por quatro caminhos (`liberar`, `desistirDoCheckout`, a secretária e o painel). Com o gatilho, nenhum deles precisa lembrar de devolver o orçamento. O link não entra nesses caminhos, porque o ator dele não altera agendamento de outra origem.

### Ramo novo de `app.propostas_transicao`

Antes do "proposta já resolvida". Vale só quando `OLD.estado = NEW.estado = 'confirmada'` e o único campo que muda é `orcamento_liberado_em`:

| Sentido | Só passa se |
| --- | --- |
| nula → preenchida (soltar) | o agendamento está `expirado` ou `cancelado`, tem cobrança e nenhum pagamento com destino `confirmou` |
| preenchida → nula (prender) | o agendamento está `confirmado` |

Fora disso, segue o erro de sempre (`proposta_ja_resolvida`, `23514`). A checagem de "nenhum pagamento confirmou" vale para o atendimento pago que o dono cancela depois: ele fica `cancelado` com um pagamento `confirmou`, e `app.pagamento_destino_cumprido` não o impede, porque só confere quando o destino muda. Sem a checagem, o orçamento já pago poderia ser solto (teste OD-9 "atendimento pago e depois cancelado pelo dono").

### Duas funções (`STABLE`, `SECURITY INVOKER`, `GRANT EXECUTE` a `zapat_app`)

A definição única para todas as consultas: a RLS da empresa atual vale dentro delas.

| Função | Verdadeira quando |
| --- | --- |
| `app.orcamento_vencido_na_volta(p_orcamento)` | o orçamento está `aceito`, com `valido_ate <= clock_timestamp()`, já foi devolvido por uma reserva (há proposta `confirmada` com `orcamento_liberado_em` preenchido) e nenhuma proposta `confirmada` o usa agora |
| `app.orcamento_livre(p_orcamento)` | o orçamento existe para a empresa, nenhuma proposta `confirmada` o usa agora, e ele não está vencido na volta. Aceito que nunca foi usado não vence, como antes |

Quem usa (`src/db/secretaria-orcamentos.ts` e `src/db/secretaria-agenda.ts`): `app.orcamento_livre` no filtro `naoUsado` de `orcamentosDoCliente` e em `lerOrcamentoAceito` quando a secretária propõe; na confirmação, quem decide é o índice único. `app.orcamento_vencido_na_volta` em `ESTADO_EFETIVO`, que o `orcamentosDoCliente` e `novidadesParaOModelo` usam: o aceito devolvido e vencido sai como `vencido`, e não vira novidade de desconto. `valoresLiberados` chama a função direto e tira só esse caso. A coluna `usado` de `orcamentosDoCliente` tem o mesmo critério de "em uso", escrito à mão (`EXISTS` com `orcamento_liberado_em IS NULL`).

### Motivo `orcamento_usado`

- Tabela de motivos: `MotivoDevolucao` (`src/dominio/pagamento.ts`) e `devolucoes_motivo_valido`. Textos em `TEXTO_DA_DEVOLUCAO` (`src/web/textos-devolucao.ts`, movido de `link-marcacao.ts` sem mudar o texto), com os três estados: pendente "O desconto desta reserva já foi usado em outra. O valor será devolvido."; feita "O valor pago foi devolvido."; falhou "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.".
- Quem grava: o `resolver` (`src/db/pagamentos.ts`). Na volta de `expirado`, roda em `SAVEPOINT resolver_confirmar`. Se o `23505` veio de `propostas_orcamento_usado_idx`, desfaz até o savepoint e devolve com `orcamento_usado` (`ehOrcamentoJaUsado`). `23P01` (horário) continua `horario_ocupado`. Qualquer outro `23505` sobe como `erro_interno` (o erro original fica em `cause`).
- Na confirmação da secretária, `motivoDaRecusaDoBanco` devolve `orcamento_usado` para o mesmo índice; a proposta vira `indisponivel`, e o cliente e o agendamento não ficam.

### Ordem das travas (secretária e link)

Na confirmação da secretária (`confirmarProposta`): conversa (`comVez`, primeiro de tudo) → proposta → empresa (`FOR SHARE`) → cliente (trava consultiva 7301) → conta do Mercado Pago (`FOR SHARE`, só se o serviço cobra online) → profissional (`FOR UPDATE`) → orçamento (`FOR SHARE`, se houver) → `INSERT` do agendamento e da cobrança (o gatilho `agendamentos_3_pagamento` confere o valor e a forma) → `UPDATE` da proposta para `confirmada`, com o `agendamento_id`.

No link (`gravarMarcacao`): cliente (7301) → conta (só se cobra online) → profissional → agendamento. A ordem é a mesma nas duas, então não há ciclo.

O "sim" repetido (proposta já `confirmada`) só lê a proposta e o agendamento. Não toma trava além da proposta, porque o gatilho trava agendamento e depois proposta: travar ao contrário criaria um impasse.

A chamada ao Mercado Pago (abrir o pagamento) nunca roda dentro de uma transação: a reserva é gravada, a transação fecha, e só depois a rede é usada.

### Barreira de conta de produção em conversa de teste

`NASCEU_EM_TESTE_COM_CONTA_REAL` (`src/db/cobrancas.ts`): a reserva nasceu de proposta `confirmada` numa conversa `teste` e a conta é de `producao`. `dadosDoCheckout` (`src/db/pagamentos.ts`) é a porta de toda abertura de pagamento: nesse caso devolve nulo, e `criarAbrirPagamento` solta o horário sem chamar o Mercado Pago. A situação `teste` da reserva (e a página, que não mostra o botão) já evitam a abertura; esta barreira é a que segura um defeito.

### Limites conhecidos

- Orçamento que vence com uma proposta aberta sobre ele: o "sim" ainda vale o valor da proposta (`§3.8` do plano), mas, até 15 minutos, `valoresLiberados` deixa de dizer o valor. Achado 9 da revisão 1, para tratar antes da C2.
- Índices e CHECK novos são criados sem `CONCURRENTLY`: travam as duas tabelas por instantes. Aceitável com o volume atual.
- Migração só para frente: o `migrate:down` é só um aviso. Reverter é reverter o código da C1, com as reservas abertas resolvidas antes.

### Para testes

`test/ajudantes/pagamento.ts` (`semearOrcamentoAceito`, `semearPropostaComOrcamento`, além dos de reserva). Testes: `orcamento-devolvido-banco.test.ts` (casos OD), `orcamento-devolvido.test.ts`, `reserva-*.test.ts` (casos C1 e R2 do plano), `pagina-pagamento*.test.ts` (casos P3). O teste de migração (OD-13) roda o arquivo `.sql` inteiro numa transação com `ROLLBACK`, sobre base com reserva em uso.

## Respostas guardadas (fatia 2.1c-3, PR A: banco e regras)

Migração `db/migracoes/20270112000001_respostas_guardadas.sql` (depois de `20270110000002_ligar_mercado_pago.sql`). Só acrescenta: duas tabelas, funções e gatilhos novos, e recria os CHECKs de tipo e de letra com os mesmos nomes. Decisões: `decisoes.md`, seção 28.

### Tabelas e privilégios (RLS + FORCE por `app.aplicar_rls_empresa`, chave estrangeira composta)

| Tabela | O app tem | Observação |
|---|---|---|
| `respostas_guardadas` | `SELECT`, `INSERT`, `UPDATE (pergunta, texto, ativa, alterada_por, alterada_em)` | Pergunta de 1 a 200 letras, em uma linha; texto de 1 a 600 letras, com quebras de linha; sem `DELETE`; auditada. Em claro, como `secretaria_config.informacoes_negocio`, porque vai a todo contexto |
| `perguntas_ao_dono` | `SELECT`, `INSERT`, `UPDATE (estado, decidida_por, decidida_em, resposta_id, guardou, entregue_conversa_id, entregue_seq)` | A pergunta do cliente fica cifrada (`perguntas_ao_dono.pergunta`, de 34 a 633 bytes, byte 0 = `0x01`); sem `DELETE`; auditada |

As duas têm `UNIQUE (empresa_id, id)`. `perguntas_ao_dono` tem chaves compostas com `conversas (empresa_id, id)`, com `mensagens (empresa_id, conversa_id, seq)` (a entrega) e com `respostas_guardadas (empresa_id, id)`.

### Gatilhos

`respostas_guardadas`:
- `_0_exigir_ator` e `_1_ator_pessoa` (`app.recusa_link_secretaria_pagamento()`, que recusa os atores 001 (link), 002 (secretária) e 004 (pagamento) com `42501`; o 003, de avisos, o banco não conhece: D21).
- `_2_valida` (`app.respostas_guardadas_valida`): quem cria ou altera é o ator da sessão (`criada_por` no INSERT, `alterada_por` no UPDATE, `42501` se não bater). A hora é `clock_timestamp()` em milissegundos (D18). No INSERT, `alterada_por` e `alterada_em` ficam nulos. Identidade (`id`, `empresa_id`, `criada_por`, `criada_em`) não muda (`23514`).
- `_teto` (`respostas_guardadas_teto`, AFTER, só quando a linha fica ativa): se `app.tamanho_das_respostas()` passa de 4.000, dá `23514` com a restrição `respostas_guardadas_teto`. Desativar nunca estoura o teto. Quem grava tem de segurar a trava 7306 (`mudancas:<empresa>`) antes: sem ela, duas transações não se enxergam e passariam do teto juntas (sonda da revisão 1: 4.826 letras). Todos os caminhos do app tomam a 7306.
- `_auditoria`.

`perguntas_ao_dono`:
- `_0_exigir_ator`.
- `_1_valida` (`app.perguntas_ao_dono_valida`): o INSERT só passa com o ator 002 (a secretária), nasce `esperando` e exige que a conversa tenha o mesmo `telefone_indice` (`23514`). Decisão só com ator que não seja 001, 002 nem 004 (`42501`), e `decidida_por` tem de ser o ator da sessão. Estado sai de `esperando` uma vez e não volta (`23514`). Identidade (`id`, `empresa_id`, `conversa_id`, `telefone_indice`, `pergunta`, `criada_em`) não muda. A conversa da entrega tem de ser do mesmo telefone.
- `_auditoria`.
- O gatilho recusa só os atores 001, 002 e 004. Ver "Limites conhecidos".

### Forma de cada estado (CHECK)

- `esperando`: nenhum campo de decisão nem de entrega.
- `respondida`: `decidida_por` e `decidida_em` preenchidos, `guardou` preenchido, e `guardou` igual a ter `resposta_id`. Sem guardar, tem de haver entrega: "só desta vez" sem entrega não faria nada.
- `dispensada`: `decidida_*` preenchidos e `guardou`, `resposta_id` e entrega nulos.
- `entregue_conversa_id` e `entregue_seq` andam juntos.

Índices parciais: `perguntas_ao_dono_esperando_criada_idx` (`empresa_id`, `criada_em`) e `perguntas_ao_dono_esperando_telefone_idx` (`empresa_id`, `telefone_indice`), ambos `WHERE estado = 'esperando'`.

### Teto de 4.000 letras

`app.tamanho_das_respostas()` (`STABLE`, `search_path = pg_catalog`) soma `char_length` de `'- Pergunta: ' || pergunta || E'\n  Resposta: ' || texto || E'\n'` das respostas ativas. É o mesmo formato de `formatarRespostas` (`src/dominio/respostas.ts`), e um teste compara os dois com acento, quebra de linha e emoji. Uma resposta de 200 e outra de 600 letras ocupam 826. Quem passa do teto recebe `lista_cheia` (`src/db/mudancas-config.ts`, que traduz a restrição `respostas_guardadas_teto`).

### Tipos e letras novos

- `acoes_dono_tipo_valido` e `mudancas_config_tipo_valido` aceitam `guardar_resposta` e `mudar_resposta`.
- `referencias_dono`: a letra `Q` (pergunta, `tipo = 'pergunta'`) e a letra `R` (resposta, `tipo = 'resposta'`), nos três CHECKs (`codigo`, `tipo` e letra do tipo).

### Funções e onde moram

- `src/dominio/respostas.ts` (sem banco; a secretária do cliente importa): limites, `formatarRespostas`, `textoParaCliente`, `temContato`, `perguntaNormalizada` e a leitura de texto por letras (pontos de código).
- `src/db/respostas.ts` (`criarRespostas`): `criarPergunta` (trava a vez, depois 7307; "repetida" antes de "limite"; recusa pergunta acima de 600 bytes), `perguntasEsperando`, `perguntasDoTelefone`, `respostasAtivas`, `novidadesDeRespostas`, `entregasDaConversa`, `responderPeloPainel`, `mudarPeloPainel`, `dispensarPergunta`. `decidirPergunta` trava a pergunta (`FOR UPDATE`), entrega se `enviar` e grava a decisão; sem entrega e sem resposta guardada, devolve `janela_fechada` e nada é gravado.
- `src/db/mudancas-config.ts`, `aplicarItemResposta`: SAVEPOINT `resposta_item`. Criar recusa `ja_alterado` se o id já existe. Desativar e reativar conferem `ativa` antes de gravar; trocar confere `ativa`, a pergunta e o texto antes de gravar, e recusa como `ja_alterado` uma resposta desativada; estouro do teto vira `lista_cheia`. Toda recusa volta ao SAVEPOINT.
- `src/db/entrega-cliente.ts`: `entregarMensagem`, movida de `orcamentos-painel.ts` sem mudar o comportamento. Devolve também o `seq`.
- `src/modo-dono/conferir-resposta.ts`: `conferirResposta`, na camada do dono (a secretária do cliente não importa). Confere o texto e depois a pergunta; a ordem é vazia ou longa, valor, contato (só ao guardar) e texto recusado (fecho do resumo e as outras recusas da guarda de saída). A pergunta guardada passa pelas mesmas conferências. Se a pergunta do cliente ou a guardada fala de preço (`falaDePreco`, com as palavras de `PALAVRAS_DE_PRECO`; o "quanto" de tempo não conta), o texto também passa pela guarda com "custa " antes de cada número.
- `src/db/modo-dono-acoes.ts`: `prepararGuardarResposta` (monta o texto ao cliente com `textoParaCliente`; recusa `dado_invalido` se a pergunta guardada ou o texto não estiverem no resumo, sempre; com envio, também se o texto ao cliente não estiver), `executarGuardarResposta` (uma transação; ver "Ordem das travas") e a opção `"so_desta_vez"` em `executarAcao`.

### Consultas de leitura da PR B (sem migração nova)

A PR B não muda o banco. `src/db/respostas.ts` ganha quatro leituras, todas por `criarRespostas`:

- `todasAsRespostas(empresaId)`: ativas e desativadas, ordem `ativa DESC, criada_em, id`. Usada pela lista do painel.
- `respostaPorId(empresaId, id)`: uma resposta, para editar.
- `perguntaPorId(empresaId, id)`: uma pergunta de qualquer estado, com `legivel` (falso quando a pergunta não decifra) e `janelaAberta` (`JANELA_ABERTA_SQL`, a mesma conta de `perguntasEsperando`). A tela decide pelo `legivel`, e não por comparar o texto com "indisponível".
- `contarPerguntas(empresaId)`: perguntas em `esperando`. Usada pelo aviso na Secretária e nos Avisos (`src/web/rotas/secretaria.ts`) e pelo início do painel (`src/web/rotas/painel.ts`).

Quem lê o quê: o painel (`src/web/rotas/secretaria-respostas.ts`) usa as quatro. O laço da conversa (`src/secretaria/laco.ts`) e o simulador (`src/web/rotas/secretaria-simulador.ts`) usam as leituras que já existiam: `respostasAtivas`, `novidadesDeRespostas`, `perguntasDoTelefone` e `entregasDaConversa`. As pendências do Modo Dono (`verPendencias`, em `src/db/modo-dono-acoes.ts`) usam `perguntasEsperando`.

### Pelo Modo Dono (PR C)

Sem migração nova: o Modo Dono só usa as tabelas e as travas da PR A e da PR B. Quem decide a pergunta é `executarGuardarResposta` (`src/db/modo-dono-acoes.ts`), chamada por `executarAcao` quando a ação é `guardar_resposta`. Ela chama `decidirPergunta` (`src/db/respostas.ts`), que trava a pergunta, entrega se for o caso e grava a decisão. Em "guardar", antes, `mudancas.aplicar` grava a resposta com o resumo próprio do histórico.

- **"Só desta vez"** chega como `opcao = "so_desta_vez"` em `executarAcao`. Só vale para `guardar_resposta` com envio: `opcaoRecusada` confere a ação aberta antes de consumir o "sim", e devolve `opcao_invalida` sem mexer nela. Com a opção, `executarGuardarResposta` não chama `mudancas.aplicar`: não há linha em `mudancas_config` nem resposta para desfazer. A ação termina `confirmada` com `guardou = false`, e o alvo é a pergunta.
- **`opcao_invalida`** é devolvido antes de a ação ser consumida (ela segue aberta). O laço (`src/modo-dono/laco-dono.ts`) só passa a opção quando `aceitaSoDestaVez` é verdadeiro, então na prática não chega ali; se chegasse, o laço descartaria o resumo.
- **Ordem das travas**, a mesma da seção "Ordem das travas" abaixo: 7306 (`travarMudancasDaEmpresa`), depois a linha de `respostas_guardadas` (só em "guardar", dentro de `mudancas.aplicar`), depois a linha de `perguntas_ao_dono` (`FOR UPDATE`, em `decidirPergunta`), depois 7302 (`entregarMensagem`). No Modo Dono, "só desta vez" também toma a 7306, porque a transação é a mesma e a trava vem antes da opção; no painel, não toma.
- **Recusas com a ação já consumida** (ex.: `janela_fechada`, `ja_decidido`) desfazem até o SAVEPOINT `resposta` e terminam a ação `falhou` na mesma transação.

### Ordem das travas

Estende a D14:

1. 7306 (`travarMudancasDaEmpresa`): no painel, quando a decisão grava uma resposta (envio e guardar, troca e desativação, em `responderPeloPainel` e `mudarPeloPainel`); na conversa, em `executarGuardarResposta`, nos dois modos.
2. Linha de `respostas_guardadas` (`FOR NO KEY UPDATE`, dentro de `aplicarItemResposta`).
3. Linha de `perguntas_ao_dono` (`FOR UPDATE`, em `decidirPergunta`).
4. 7302, o `seq` da mensagem (dentro de `entregarMensagem`).

No painel, "só desta vez" não toma 7306 nem a linha de resposta, porque não grava nada: vai direto à pergunta e à 7302. Dispensar toma só `FOR UPDATE` na pergunta. Por que essa ordem: com a 7302 antes da pergunta, duas decisões na mesma pergunta ("guardar" e "só desta vez") formam ciclo e uma delas recebe `40P01`. Medido pelo teste determinístico `RE-29` (uma transação segura a linha, a segunda decisão chega, e ao soltar a linha o ciclo se fecha). A corrida de duas decisões ao mesmo tempo (`RE-1`) não pegou a inversão, por isso não basta.

`criarPergunta` usa outra ordem e nenhuma das acima: primeiro a linha da conversa (a vez, `FOR NO KEY UPDATE`, `travarVez`), depois a 7307 (`perguntas:<empresa>:<telefone>`). Ela não toma 7306 nem 7302 e não segura linha de resposta nem de pergunta existente (só insere uma pergunta nova), por isso não entra nos ciclos descritos acima.

### Limites conhecidos

- Os gatilhos recusam os atores 001 (link), 002 (secretária) e 004 (pagamento) para criar, alterar e decidir (achado 1 da revisão 1; antes o 004 passava). O ator 003 (aviso de mudança) continua passando: o banco não o conhece (D21), e o código também não o usa nessas funções. `exigirPessoa`, em `src/db/respostas.ts`, recusa 001, 002 e 004.
- `criarPergunta` tem chamador desde a PR B: a ferramenta `perguntar_ao_dono` (`src/secretaria/ferramentas.ts`). O laço do dono passa `"so_desta_vez"` desde a PR C (ver "Pelo Modo Dono (PR C)", acima).
- Na PR C, o resumo de janela fechada (plano 5.2) mostra a pergunta guardada e o texto por escrito: sem eles, o preparo recusa com `dado_invalido`. A comparação entre a pergunta guardada e a original é exata, sem normalizar (achado 5 da revisão 2).
- `lerTextoObrigatorio` (`src/dominio/agenda.ts`) conta unidades UTF-16, e por isso recusa a partir de 101 emojis num campo de 200 letras. As respostas não passam por ele: usam a leitura por letras.

### Para testes

- Arquivos: `test/respostas-banco.test.ts`, `respostas-mudancas.test.ts`, `respostas-dominio.test.ts`, `respostas-entrega.test.ts`, `respostas-fronteira.test.ts`, `respostas-carga.test.ts`, `respostas-conferir.test.ts`, `respostas-acao.test.ts`, `respostas-lacunas.test.ts` (os testes que faltavam na revisão 1: entrega, vez, listas, letras e auditoria); da PR B, `respostas-conversa.test.ts` (conversa, avisos, R5, falhas), `respostas-prompt.test.ts` (sem banco), `respostas-guardas.test.ts` (preço com ponto e gratuidade), `respostas-painel.test.ts` e `respostas-listas.test.ts` (painel e leituras); e o caso do desfazer com a lista cheia em `mudancas-web.test.ts` (RE-W1).
- Ajudantes em `test/ajudantes/respostas.ts`: `semearResposta`, `semearPergunta`, `encherAte` e `envelhecerResposta`, que desliga só o gatilho de validação para recuar a data.
- Teste que recria `mudancas_config_tipo_valido` tem de incluir `guardar_resposta` e `mudar_resposta` (ver `fatos-da-base.md`).

### Reversão

Só acrescenta. Voltar o código deixa as tabelas sem uso (migração só para frente, premissas, seção 8).

## Migrações

[dbmate](https://github.com/amacneil/dbmate) (pacote npm `dbmate`), SQL puro em `db/migracoes/`, só para frente (o bloco `-- migrate:down` existe vazio porque o dbmate o exige). Cada arquivo roda numa transação. Comando: `pnpm db:migrate` (usa `DATABASE_URL_OWNER`). Em produção só por implantação versionada, nunca à mão (premissas, seção 5).
