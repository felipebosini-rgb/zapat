# zapat

Atendente 2 em 1: secretária virtual no WhatsApp (Axiordos). Premissas e regras em [docs/premissas.md](docs/premissas.md). Este repositório está na fatia 1.2b (configuração): base da fatia 1.1 (PostgreSQL 18, migrações, row-level security), o painel web com login, sessão, redefinição de senha e administração de empresas e contas (1.2a), e a configuração da empresa pelo painel: dados da empresa, serviços e horários de funcionamento, com auditoria.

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

## Painel web em desenvolvimento

```bash
cp .env.example .env     # já traz AMBIENTE=desenvolvimento, PAINEL_URL_BASE e MODO_EMAIL=console
# gere a chave mestra da cifra por campo e ponha no .env: CHAVE_MESTRA=$(openssl rand -base64 32)
# sem ela o painel não sobe; perdê-la torna ilegíveis os dados cifrados
pnpm dev                 # http://localhost:3000 (reinicia ao salvar; Node 22.18 ou superior)
```

- O painel é HTML renderizado no servidor, sem JavaScript no cliente e sem fontes externas (as fontes e os logos ficam em `src/web/estatico/`).
- Telas: `/entrar`, `/sair` (botão Sair), `/esqueci-senha`, `/redefinir?t=...` (definir ou trocar a senha), `/painel` (dono: início com o nome da empresa e atalhos de configuração; funcionário: "Sua agenda (em breve)"), as telas de configuração abaixo e `/admin` (só administrador Axiordos: listar e criar empresas, criar conta de dono ou funcionário com convite por e-mail, atuar em uma empresa).
- Configuração da empresa (dono, ou administrador Axiordos atuando na empresa; funcionário recebe 403 em tudo):
  - `/painel/empresa`: nome, endereço (opcional) e fuso horário.
  - `/painel/servicos`, `/painel/servicos/novo`, `/painel/servicos/:id`: criar, editar, desativar e reativar serviços (nunca apagar). Nome, descrição opcional, duração de 5 a 720 minutos e preço em reais (`90`, `90,5`, `90,50` e `1.234,56` valem; mais de 2 casas é recusado). O preço é guardado em centavos inteiros, nunca em ponto flutuante.
  - `/painel/horarios`: horário de funcionamento por dia da semana, até dois intervalos por dia (por exemplo 09:00 às 12:00 e 13:00 às 19:00). Salvar substitui a semana inteira numa transação; início antes do fim e sem sobreposição.
  - Toda mudança fica em `public.auditoria` (quem, quando, antes e depois). A empresa vem sempre da sessão, nunca do corpo nem da URL.
- Agenda (mesmas regras de acesso: dono ou administrador atuando; funcionário recebe 403 e continua vendo "Sua agenda (em breve)" em `/painel`):
  - `/painel/agenda?data=AAAA-MM-DD&profissional=&cancelados=1`: o dia, com um bloco por profissional (hora, cliente, serviço, selo de situação; compromisso pessoal aparece como "Compromisso: título"). Links "Dia anterior", "Próximo dia", "Hoje" e "Marcar horário".
  - `/painel/agenda/novo`: passo 1 por GET (profissional, serviço e dia); passo 2 mostra os horários livres em botões de opção e pede nome do cliente e observação. O POST revalida tudo; se o horário foi ocupado no meio tempo, responde 409 com a lista atualizada.
  - `/painel/agenda/:id`: detalhe e histórico (marcado, cancelado, remarcado, "remarcado de" e "remarcado para", motivo, quem e quando). `/painel/agenda/:id/cancelar` (página de confirmação, motivo opcional) e `/painel/agenda/:id/remarcar` (horários livres ignorando o próprio horário; pode trocar de profissional; o preço combinado não muda). "Já foi alterado" dá 409.
  - `/painel/agenda/regras`: antecedência mínima (0, 15 e 30 minutos; 1, 2, 4, 12, 24 e 48 horas).
  - `/painel/profissionais`, `/novo`, `/:id` (e `/desativar`, `/reativar`): nome e serviços que cada um faz, em caixas de seleção (na criação, os serviços ativos vêm marcados). Nunca se apaga; não desativa com horário futuro, e a tela diz quantos.
  - `/painel/bloqueios?data=`, `/novo`, `/:id/remover`: compromissos pessoais (folga, dentista), com hora ou o dia inteiro; recusados se cobrirem um agendamento.
  - As telas não passam `{ agora }` para o banco (o relógio injetável é só de teste), e a conta de hora local para instante e o "hoje" da empresa são feitos no PostgreSQL.
- `MODO_EMAIL=console` imprime os e-mails (com o link de definir senha) no terminal; os testes usam `falso`; em produção só `smtp`. Os links usam `PAINEL_URL_BASE`, nunca o cabeçalho Host.
- O cookie de sessão é `__Host-zapat_sessao` (Secure). Chrome e Firefox aceitam em `http://localhost`; se o seu navegador recusar, ponha no `.env` `COOKIE_SESSAO_NOME=zapat_sessao` e `COOKIE_SESSAO_SEGURO=falso` (ignorado e recusado em produção).
- `TRUST_PROXY` (padrão `falso`) define de onde vem o IP do cliente nos limites de tentativa de login e de pedido de redefinição. Sem proxy, deixe `falso`: o cabeçalho `X-Forwarded-For` é ignorado. Atrás de um proxy reverso confiável, informe o **número de proxies** entre o cliente e o painel (por exemplo `TRUST_PROXY=1` com um Nginx). Em produção `TRUST_PROXY=verdadeiro` é **recusado** (confiaria em toda a cadeia de `X-Forwarded-For`, e quem fala direto com o servidor escolheria o próprio IP). Um IP que não seja IPv4 ou IPv6 válido (cabeçalho forjado ou proxy mal configurado) é tratado como **ausente**, e ausente falha fechado: o login responde 429 e o pedido de redefinição não é processado (a resposta ao usuário é a mesma de sempre). Se todos os logins derem 429 atrás de um proxy, confira o número de saltos.
- Produção (`AMBIENTE=producao`): exige `PAINEL_URL_BASE` https, `MODO_EMAIL=smtp` com `SMTP_URL` e `EMAIL_REMETENTE`, e recusa afrouxar o cookie. O padrão de `AMBIENTE` é `desenvolvimento` (e-mail no console, cookie afrouxável), então para um servidor de produção não subir assim por esquecimento, `NODE_ENV=production` **exige** `AMBIENTE=producao` declarado; se faltar ou for outro, o painel não sobe.

### Primeiro administrador e fluxo no navegador

O primeiro administrador Axiordos não nasce em migração: crie-o com o comando abaixo, que se conecta como `zapat_owner` (`DATABASE_URL_OWNER` do `.env`) e pede e-mail, nome e senha (a senha não aparece na tela, vale a política de 8 a 128 caracteres sem senhas comuns, e só o hash Argon2id é gravado).

```bash
pnpm db:migrate          # uma vez, para criar o schema plataforma no banco zapat
pnpm admin:criar         # pede e-mail, nome e senha (duas vezes)
pnpm dev                 # http://localhost:3000
```

Depois: entre em `/entrar` com o administrador, crie a empresa e a conta do dono em `/admin`; o convite (com o link de definir a senha, válido por 30 minutos) aparece no terminal onde o `pnpm dev` roda (`MODO_EMAIL=console`). Abra o link, defina a senha e entre como dono. Sem terminal interativo o comando lê as três respostas (e a repetição da senha) de linhas da entrada padrão; nunca recebe a senha por argumento nem por variável de ambiente.

## Como o `pnpm test` funciona

O global-setup zera o banco `zapat_teste` (recusa qualquer nome que não termine em `_teste`), roda todas as migrações do zero como `zapat_owner` e cria a tabela `teste.notas` só para os testes. Os testes falam com o banco como `zapat_app`, o papel da aplicação, e cada arquivo confere logo no início que ele não é superusuário nem ignora RLS. Os testes nunca tocam o banco `zapat`.

## Secretária virtual (fatia 1.5a)

A secretária é um agente de IA que atende o cliente por texto, consulta serviços e horários livres e marca, remarca e cancela por **proposta** (o cliente confirma com um "sim" claro; o backend confere). Ela só existe quando há chave da API da Anthropic; sem a chave o resto do sistema sobe normalmente e a secretária fica **desligada**.

```bash
# .env (veja os comentários em .env.example)
ANTHROPIC_API_KEY=sk-ant-...            # sem esta linha a secretária fica desligada
# opcionais: SECRETARIA_MODELO_PADRAO, SECRETARIA_MODELO_REFORCO, SECRETARIA_ESFORCO_PADRAO,
# SECRETARIA_ESFORCO_REFORCO, SECRETARIA_MAX_TOKENS, SECRETARIA_CAMBIO_CENTAVOS_POR_DOLAR,
# SECRETARIA_TETO_CENTAVOS, SECRETARIA_ALERTA_CENTAVOS, SECRETARIA_ESTRATEGIA, SECRETARIA_SIMULADOR_POR_DIA, SECRETARIA_ENTREVISTA_TETO_CENTAVOS
```

- **Sem chave**: `criarSecretariaDoAmbiente` devolve `null` e o adaptador real nunca é montado, então nenhuma chamada à API é possível. É assim também nos testes (`vitest.config.ts` zera `ANTHROPIC_API_KEY`): `pnpm test` não usa rede e usa o modelo falso de `test/ajudantes/modelo-falso.ts`.
- **Modelos**: começa no Haiku 5.5 e sobe uma vez para o Sonnet 5.5 por regras fixas do backend (duas recusas de ferramenta, ferramenta repetida, oito trocas sem resolver, cliente repetindo ou irritado, ou pedido de reforço). Estratégias: `haiku_com_subida` (padrão), `so_haiku` e `so_sonnet`.
- **Custo**: teto de R$ 0,50 por conversa (`SECRETARIA_TETO_CENTAVOS`), alerta em R$ 0,40; ao atingir o teto a conversa vai para o dono. A entrevista de configuração tem teto próprio, de R$ 3,00 por empresa (`SECRETARIA_ENTREVISTA_TETO_CENTAVOS`). Os valores são inteiros (nano-dólar e microcentavo; veja [docs/banco.md](docs/banco.md)).
- **Fronteira**: só `src/secretaria/modelo-anthropic.ts` importa o SDK (versão exata `1.22.0`); o resto fala com a porta `ModeloConversa`.

## Estrutura

| Caminho | Conteúdo |
| --- | --- |
| `db/bootstrap/` | Cria papéis e bancos (roda uma vez, na criação do volume) |
| `db/migracoes/` | Migrações dbmate, SQL puro, só para frente |
| `src/db/` | Acesso ao banco: único lugar que importa `pg`; exporta `comEmpresa` (aceita `{ atorId }` para a auditoria); `configuracao.ts` tem a leitura e a escrita de empresa, serviços e horários |
| `src/dominio/` | Tipos e regras de domínio (`EmpresaId`, `ContaId`, dinheiro em centavos, horários, fusos) |
| `src/config.ts` | Leitura e validação do ambiente (`lerConfig` do banco, `lerConfigPainel` do painel, `lerConfigSecretaria` e `lerChaveAnthropic` da secretária) |
| `src/secretaria/` | A secretária virtual (fatia 1.5a-B): laço do agente (`laco.ts`), porta de canal (`canal.ts`), porta do modelo (`modelo.ts`) e o único adaptador que importa o SDK da Anthropic (`modelo-anthropic.ts`), ferramentas, prompt, guardas de saída, confirmação ("sim" claro), roteamento Haiku/Sonnet e preços |
| `src/seguranca/` | Hash Argon2id, tokens, CSRF, checagem de Origin, lista de senhas comuns |
| `src/email/` | Interface `EnviadorEmail` e implementações falso, console e smtp; modelos de e-mail |
| `src/web/` | Painel: servidor Fastify, template `html```, layout, formulários, sessão, guardas e rotas (`rotas/acesso.ts`, `painel.ts`, `admin.ts`, `configuracao.ts`, `agenda.ts`, `profissionais.ts`, `bloqueios.ts`) |
| `scripts/` | Comandos de operação (`criar-admin.ts`, via `pnpm admin:criar`) |
| `src/web/estatico/` | CSS do design system Axiordos (sem o latão do SGPC), fontes e logos |
| `test/` | Testes (Vitest) |
| `docs/banco.md` | Papéis, RLS e armadilhas: leia antes de criar tabela |

## Regra de ouro

Todo acesso a dado de empresa passa por `comEmpresa(empresaId, async (tx) => ...)`. Ele abre uma transação, define a empresa só para ela e o banco aplica o isolamento. Detalhes e armadilhas em [docs/banco.md](docs/banco.md).
