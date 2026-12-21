# Fatos da base

Armadilhas já medidas neste repositório, com origem e data. Só entra o que foi visto acontecer; suposição e regra ficam em `premissas.md`. As armadilhas de row-level security e PostgreSQL estão em [banco.md, seção "Armadilhas"](banco.md#armadilhas) e não se repetem aqui.

## Banco e desempenho

- **JIT desligado no pool do app.** As funções de tabela têm custo estimado alto e o JIT custava ~600 ms numa consulta de ~6 ms. Por isso `src/db/pool.ts` abre toda conexão com `-c jit=off`. Origem: fatia 1.3b, 16/12/2026; medida registrada no comentário do pool.
- **Número de migração colide entre fatias feitas em paralelo.** Duas fatias criaram a mesma data de migração; a do pedido do financeiro foi renumerada para `20261227000001`. Antes de criar migração, olhar a última em `db/migracoes/` na `main` atualizada, e lembrar que o branch `modulo-funcionarios` precisa renumerar a dele para depois da última da `main`. Origem: fatias 2.1a e 2.5b-1, 17/12/2026.

## Testes

- **O banco de testes é zerado a cada execução.** `test/global-setup.ts` recusa qualquer banco cujo nome não termine em `_teste` e roda as migrações do zero. Origem: `test/global-setup.ts`, conferido em 21/12/2026.
- **Os arquivos de teste rodam um de cada vez** (`fileParallelism: false` em `vitest.config.ts`), porque compartilham o banco. `pnpm test` completo leva cerca de 4 minutos. Origem: fatia 2.5a, 17/12/2026.
- **A suíte de conversas (`pnpm secretaria:suite`) também zera o banco de testes:** não rode junto com `pnpm test`. Origem: suíte real da secretária, 17/12/2026.

## Ambiente de nuvem (sessões do Claude)

- **O `dockerd` precisa ser iniciado com `sudo`** e cai quando a sessão fica parada; suba de novo antes dos testes. Depois: `.env` gerado como no passo "Gerar .env com senhas aleatórias" de `.github/workflows/ci.yml` e `pnpm db:up`. Origem: fatias 1.1, 1.3 e 1.5a-B, 16 e 17/12/2026.
- **O servidor não sobe sem `CHAVE_MESTRA`** (falha fechada, `src/main.ts`). Os testes não precisam dela. Origem: fatia 1.3c, 16/12/2026.

## Estado momentâneo da CI

Nada em aberto em 21/12/2026. Problema passageiro da CI entra aqui com data e sai quando a causa for resolvida.
