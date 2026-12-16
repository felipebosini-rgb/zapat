# zapat

Atendente 2 em 1: secretária virtual no WhatsApp (Axiordos). Premissas e regras em [docs/premissas.md](docs/premissas.md). Este repositório está na fatia 1.1 (base): PostgreSQL 18, migrações, empresas com row-level security e testes de isolamento (R2).

## Requisitos

- Node 22 ou superior (`.nvmrc` fixa 22) e pnpm 10 (`corepack enable` ou `npm i -g pnpm`)
- Docker com Compose v2

## Como rodar

```bash
pnpm install
cp .env.example .env          # edite as senhas (letras e números, ex.: openssl rand -hex 24)
pnpm db:up                    # sobe o PostgreSQL 18 e espera ficar saudável
pnpm db:migrate               # migrações como zapat_owner no banco zapat
pnpm test                     # testes de integração no banco zapat_teste, como zapat_app
pnpm typecheck
pnpm lint
```

O `.env` não vai para o git. As senhas dos papéis são gravadas no banco só na primeira subida (volume vazio); se trocá-las no `.env` depois, recomece do zero com `docker compose down -v`.

## Como o `pnpm test` funciona

O global-setup zera o banco `zapat_teste` (recusa qualquer nome que não termine em `_teste`), roda todas as migrações do zero como `zapat_owner` e cria a tabela `teste.notas` só para os testes. Os testes falam com o banco como `zapat_app`, o papel da aplicação, e cada arquivo confere logo no início que ele não é superusuário nem ignora RLS. Os testes nunca tocam o banco `zapat`.

## Estrutura

| Caminho | Conteúdo |
| --- | --- |
| `db/bootstrap/` | Cria papéis e bancos (roda uma vez, na criação do volume) |
| `db/migracoes/` | Migrações dbmate, SQL puro, só para frente |
| `src/db/` | Acesso ao banco: único lugar que importa `pg`; exporta `comEmpresa` |
| `src/dominio/` | Tipos de domínio (`EmpresaId`) |
| `src/config.ts` | Leitura e validação do ambiente |
| `test/` | Testes (Vitest) |
| `docs/banco.md` | Papéis, RLS e armadilhas: leia antes de criar tabela |

## Regra de ouro

Todo acesso a dado de empresa passa por `comEmpresa(empresaId, async (tx) => ...)`. Ele abre uma transação, define a empresa só para ela e o banco aplica o isolamento. Detalhes e armadilhas em [docs/banco.md](docs/banco.md).
