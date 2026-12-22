# Fatos da base

Armadilhas já medidas neste repositório, com origem e data. Só entra o que foi visto acontecer; suposição e regra ficam em `premissas.md`. As armadilhas de row-level security e PostgreSQL estão em [banco.md, seção "Armadilhas"](banco.md#armadilhas) e não se repetem aqui.

## Banco e desempenho

- **JIT desligado no pool do app.** As funções de tabela têm custo estimado alto e o JIT custava ~600 ms numa consulta de ~6 ms. Por isso `src/db/pool.ts` abre toda conexão com `-c jit=off`. Origem: fatia 1.3b, 16/12/2026; medida registrada no comentário do pool.
- **Número de migração colide entre fatias feitas em paralelo.** Duas fatias criaram a mesma data de migração; a do pedido do financeiro foi renumerada para `20261227000001`. Antes de criar migração, olhar a última em `db/migracoes/` na `main` atualizada, e lembrar que o branch `modulo-funcionarios` precisa renumerar a dele para depois da última da `main`. Origem: fatias 2.1a e 2.5b-1, 17/12/2026.
- **Teste de impasse com pares de transações não basta.** A mudança por mensagem travava a empresa antes do serviço e só dava `40P01` com três operações juntas (19 em 250 rodadas); os testes de duas passavam. Gravar o mesmo valor não gera linha de auditoria nem toca a linha da empresa (a FK da auditoria), e sem isso a carga não forma o impasse: a carga misturada (MP-K8) só acusa se muda valor a cada rodada (descrição e desconto máximo do serviço). Com essa mudança, o esquema antigo dá `40P01` em 4 de 4 execuções (14 a 21 por execução); o atual, nenhum em 400 rodadas. Origem: fatia 2.1c-1 PR A, rodadas 3 e 4 (21 e 22/12/2026).
- **`INSERT ... ON CONFLICT DO NOTHING` espera a transação que está alterando aquela linha.** Um teste de trava pode passar por causa dessa espera, sem provar o `FOR NO KEY UPDATE` que vem depois. Origem: fatia 2.1c-1 PR A, 21/12/2026.

## Testes

- **O banco de testes é zerado a cada execução.** `test/global-setup.ts` recusa qualquer banco cujo nome não termine em `_teste` e roda as migrações do zero. Origem: `test/global-setup.ts`, conferido em 21/12/2026.
- **Os arquivos de teste rodam um de cada vez** (`fileParallelism: false` em `vitest.config.ts`), porque compartilham o banco. `pnpm test` completo leva de 8 a 11 minutos neste ambiente (480 a 664 s, 148 arquivos). Origem: fatia 2.5a, 17/12/2026; medido de novo na 2.1b, 21/12/2026.
- **Na 2.1c-1, `pnpm test` levou de 13 a 17 minutos neste ambiente** (784 e 1.004 s, 154 arquivos, 4.479 testes). Um comando em primeiro plano para em 10 minutos: rode em segundo plano com a saída num arquivo. Origem: fatia 2.1c-1 PR A, 21/12/2026.
- **Na CI, a suíte leva de 8 a 15 minutos conforme a máquina do GitHub.** Com o limite de 15 minutos, uma rodada foi cortada sem nenhum teste falhar; o limite passou a 25 (`timeout-minutes` em `.github/workflows/ci.yml`, ok do Felipe em 22/12/2026). Origem: PR 31, 22/12/2026.
- **`vitest` 5.1.2 não aceita `--reporter=basic`, e `console.log` dentro do teste não aparece na saída.** Para medir algo, grave num arquivo em `/tmp`. Origem: fatia 2.1c-1 PR A, 21/12/2026.
- **A suíte inteira cabe em 5 a 7 minutos em três partes**, com `vitest run --shard=n/3` e um PostgreSQL próprio para cada parte (três containers, portas diferentes, `DATABASE_URL_*_TESTE` de cada um). No mesmo banco, duas execuções juntas se apagam. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **Teste com "hoje + N dias" quebra na virada do mês:** `semearContaAvulsa` vence em hoje + 10 por padrão, e no fim do mês a conta sai do balanço do mês. Prenda a data ao mês. Lançamento com data futura é recusado, então nos dias 1 e 2 não há três datas passadas no mês corrente. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **`pnpm lint` termina com código 0 mesmo com avisos do Biome:** leia a saída, não só o código. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **O índice pode esconder a falta de `ORDER BY`:** em `avisos_email` o índice parcial já entrega a ordem. Para testar a ordem, desligue `enable_indexscan` e `enable_bitmapscan` na transação. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **No SMTP, desistir depois de entregar a mensagem não cancela o e-mail:** o `socketTimeout` do nodemailer corre também à espera do "aceito", e a repetição manda outra cópia. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **A suíte de conversas (`pnpm secretaria:suite`) também zera o banco de testes:** não rode junto com `pnpm test`. Origem: suíte real da secretária, 17/12/2026.
- **Leitura como dono do banco em teste passa por `comoDono(dono, empresa, ...)`** (FORCE RLS, ver `banco.md`): sem empresa, o SELECT volta vazio, sem erro. E o `zapat_app` não tem UPDATE em `public.empresas` (desativar empresa em teste, só como dono). Origem: fatia 2.1b PR C, 21/12/2026.
- **"ok" vale como "sim" no Modo Dono:** depois de um resumo, "ok" grava a ação. Origem: fatia 2.1b PR C, 21/12/2026.
- **Modelo falso:** cada chamada esperada precisa de um passo; sem passo, `criarModeloFalso` lança "o modelo falso ficou sem roteiro". Origem: fatia 2.1b PR C, 21/12/2026.
- **`\b` do JavaScript não casa depois de letra acentuada** (`/\bRô\b/` falha em "com o Rô."). Para nomes, use `(?<!\p{L})Nome(?!\p{L})` com a flag `iu`. Origem: fatia 2.1b PR C, 21/12/2026.
- **Suíte de dono (`pnpm modo-dono:suite`):** a conferência do dono-01 e do dono-02 lê o texto da resposta com regras fixas; o relatório só tem códigos. `ver_agenda` devolve início e fim de cada item, e o modelo escreve "uma linha por item" com rótulo antes de ":" ou entre parênteses. Se a rodada real mostrar `nao_cita_faixa_livre` ou `nao_cita_os_atendimentos`, conferir primeiro os limites conhecidos do resumo da fatia. Origem: fatia 2.1b PR C, 21/12/2026.

- **Teste de catálogo lista as colunas alteráveis de `empresas`.** `agenda-banco.test.ts` e `secretaria-banco.test.ts` enumeram todas as colunas com `UPDATE` para o app. Cada coluna nova em `empresas` com grant quebra os dois testes, e a lista tem de ser atualizada junto com a migração. Origem: fatia A1 PR A (colunas `estilo` e `cor_principal`), 22/12/2026.
- **A fronteira da rota pública do link é por grafo de imports.** `link-fronteira.test.ts` e `link-marcacao-fronteira.test.ts` seguem os imports a partir de `link-publico.ts` e proíbem chegar a `guardas.ts`, `sessao.ts` e `agenda.ts`. Um import novo de `guardas.ts` para ler algo da empresa quebra o teste, mesmo sem tocar em sessão. Lógica de leitura que a rota pública precise fica no módulo de `db`. Origem: fatia A1 PR A, 22/12/2026.
- **Mutante de `≥` por `>` contra 4,5 não é morto por cor hexadecimal.** Varredura de 16.777.216 cores: nenhuma tem contraste exatamente 4,5 contra o creme ou a cor clara (tolerância 1e-12). Ou seja, a troca de `≥` por `>` (e de `<` por `<=`) não muda nenhum resultado possível. Origem: fatia A1 PR A, 22/12/2026.
- **`pnpm test` inteiro levou 603 s** neste ambiente (161 arquivos, 4.707 testes) na fatia A1 PR A, 22/12/2026.

- **Mutante `||` por `&&` na prévia só morre com um pedido de um parâmetro só.** Com estilo e cor sempre juntos nos testes, trocar `||` por `&&` na checagem de "pediu" passa em toda a suíte; é preciso `?cor=` sozinho (deve dar 400). Origem: fatia A1 PR B, 22/12/2026.
- **Cor em hexadecimal não entra em `painel.css` nem em `moldura.css`.** `aparencia-css.test.ts` recusa; as oito cores de atalho da tela Aparência ficam em `estatico/amostras.css`, com um teste que confere o nome e o valor de cada uma com `CORES_SUGERIDAS`. Origem: fatia A1 PR B, 22/12/2026.

## Modelo e ferramentas

- **Com `strict: true`, o modelo escreve os campos na ordem de `properties`.** Um campo opcional que vem antes de outro que o modelo escreve primeiro some, sem erro. Em ordem alfabética, `hora_fim` nunca chegou em `preparar_bloqueio` (0 de 16; 16 de 16 na ordem natural, Haiku 5.5 e Sonnet 5.5) e `validade_dias` sumiu em 8 de 8 no Haiku. Declare os campos na ordem em que uma pessoa os escreveria. As ferramentas da secretária de clientes (`src/secretaria/ferramentas.ts`) ainda ordenam tudo: hoje só `ver_horarios` tem opcional no meio (`profissional_id`). Origem: suíte real do dono, 22/12/2026.
- **Teste com modelo falso não vê esse defeito:** o modelo falso manda os campos que o teste escreveu. Só a suíte real pega. Origem: idem.
- **A chave da API está no ambiente como `ZAPAT_ANTHROPIC_API_KEY`:** rode `ANTHROPIC_API_KEY="$ZAPAT_ANTHROPIC_API_KEY" node --env-file=.env scripts/modo-dono-suite.ts`. Os 12 roteiros custam de R$ 0,09 a R$ 0,24. Origem: suíte real do dono, 22/12/2026.

## Ambiente de nuvem (sessões do Claude)

- **O `dockerd` precisa ser iniciado com `sudo`** e cai quando a sessão fica parada; suba de novo antes dos testes. Depois: `.env` gerado como no passo "Gerar .env com senhas aleatórias" de `.github/workflows/ci.yml` e `pnpm db:up`. Origem: fatias 1.1, 1.3 e 1.5a-B, 16 e 17/12/2026.
- **O servidor não sobe sem `CHAVE_MESTRA`** (falha fechada, `src/main.ts`). Os testes não precisam dela. Origem: fatia 1.3c, 16/12/2026.

## Estado momentâneo da CI

Nada em aberto em 21/12/2026. Problema passageiro da CI entra aqui com data e sai quando a causa for resolvida.
