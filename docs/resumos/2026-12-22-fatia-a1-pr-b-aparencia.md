# Resumo: fatia A1, PR B (tela Aparência e capturas), 22/12/2026

Plano: `planos/personalizacao-estilo-cor-plano-tecnico.md` (seções 5 e 6). Base: PR A (#36, `c7d1658`). Programação feita pela thread de programação (Haiku alto), direto do plano, sem briefing separado.

## Feito
- Tela `/painel/aparencia` (`src/web/rotas/aparencia.ts`): escolha de estilo (Firme ou Delicado), seletor de cor nativo (`type="color"`, sem JavaScript) e oito cores prontas. Guarda `exigirConfigurador`; funcionário recebe 403 nas cinco rotas.
- Prévia por parâmetros na URL: a própria página sai com o tema pedido, com a faixa "Você está vendo uma prévia. Nada mudou ainda.", o aviso de ajuste quando a cor é clareada, "Publicar", "Descartar" e o link para a página de exemplo. Não grava nada.
- `GET /painel/aparencia/cliente`: página pública de exemplo na moldura do cliente, com o nome real e serviços e horários fictícios. Não lê a agenda.
- `POST /painel/aparencia` (valida estilo e cor; cor ausente = cor padrão do estilo) e `POST /painel/aparencia/padrao`. Valor inválido: 400 com a mensagem fixa e o tema publicado; o valor recebido nunca volta na página.
- Nome do negócio no cabeçalho do painel no lugar do logo (`ax-cab-negocio`); fora de empresa (entrada, admin sem empresa, erros) o logo continua; a Axiordos segue no rodapé.
- Item "Aparência" na navegação do dono, depois de "Empresa".
- `src/db/aparencia.ts`: `lerAparencia` (tema e nome numa leitura); `lerTema` continua como antes.
- `src/web/guardas.ts`: a aparência da empresa (tema e nome) é lida uma vez por requisição; `negocioDaRequisicao` novo; os 7 chamadores de `renderizarPagina` passam `negocio`.
- `src/web/estatico/amostras.css`: as oito cores de atalho (ver desvios).
- Documentação: `premissas.md` (seção 4 atualizada e R21 na tabela), `decisoes.md` (seção 31), `fatos-da-base.md` (dois fatos novos).

## Desvios do plano
- **Amostras em `amostras.css`, não em `painel.css`.** O próprio plano pede que `painel.css` não tenha cor em hexadecimal (`aparencia-css.test.ts`). Motivo registrado em `decisoes.md`.
- **Teste de menu alterado (autorizado pelo plano).** `test/financeiro-guarda.test.ts` fixava a contagem de links do menu (9 e 10); passou a 10 e 11 com o link Aparência. Só esses dois números mudaram.
- **Capturas parciais.** Foram feitas quatro telas (painel, Aparência, prévia e página de exemplo) em quatro combinações e em 360 e 1280 px, em `capturas/aparencia/` na pasta do projeto. Não foram feitas as demais telas do painel nem os passos do link público, e não houve a revisão crítica das capturas por subagente.

## Decisões sem cartão (Ruling)
- **Ruling:** cores de atalho em `amostras.css`, não em `painel.css` — motivo: a guarda de hexadecimal do PR A — custo: uma folha a mais, de cerca de 400 bytes.
- **Ruling:** o nome do negócio é lido junto com o tema, na guarda, numa só consulta — motivo: as páginas são síncronas — custo: a consulta da linha da empresa passa a trazer um campo a mais.
- **Ruling:** a página de exemplo usa serviços e horários fictícios e não lê a agenda — motivo: R2 e R3 — custo: a prévia não mostra o horário real do cliente.
- **Ruling:** valor inválido na prévia ou na publicação responde 400 com mensagem fixa — motivo: R21 e não refletir a entrada — custo: nenhum.

## Verificação (saídas da versão atual)
- `pnpm typecheck`: sem erros. `pnpm lint`: "Checked 390 files ... No fixes applied", sem avisos.
- Suíte completa (`pnpm test`, 163 arquivos): 4.741 testes passaram e 2 falharam (os dois números do menu, acima). Depois da correção, `financeiro-guarda.test.ts`: 19 passam. Tempo da suíte: 578 s.
- `test/aparencia-painel.test.ts` (novo): 31 testes passam. Cobre navegação e cabeçalho, GET e prévia (inclusive a prévia inválida sem eco), página de exemplo, publicação e recusas, padrão, isolamento entre empresas, funcionário em todas as rotas, e as oito amostras contra `CORES_SUGERIDAS`.
- Mutantes (1ª entrega): (a) cor inválida virando cor padrão: 4 testes falharam (morto). (b) `||` trocado por `&&` na checagem de "pediu": 1 teste falhou só depois de acrescentar o caso `?cor=` sozinho (morto; o teste foi escrito porque o mutante sobrevivia).

## Fatos novos
Registrados em `docs/fatos-da-base.md`: mutante de `||` por `&&` só morre com pedido de um parâmetro; hexadecimal fora de `painel.css`/`moldura.css` e `amostras.css`.

## Limites conhecidos
- Nome de negócio longo (120 caracteres em 360 px) não foi capturado nem testado visualmente; o CSS quebra palavras (`overflow-wrap:anywhere`), mas isso falta confirmar.
- Cache de `/estatico` de 1 hora em produção: depois da implantação, páginas podem usar o `tokens.css` antigo por até 1 hora. Sem risco de segurança.
- A letra da marca sobre o realce segue sem 4,5 garantido (limite da PR A); nenhuma tela usa esse par.
- Impressão não foi revista nesta PR.

## Revisão do Opus (24/12/2026, commit 98aca14) e correções
- Conflito com a main (decisões e painel.css): resolvido mantendo os dois lados. A seção desta fatia virou 31 (26 é da B1, 27 a 30 da main).
- Cor pronta ignorava o estilo marcado: os atalhos viraram botões de envio (`name="pronta"`), e `pronta` vale mais que `cor`.
- Cor repetida na URL dava cor padrão com 200: agora dá 400. Só ausente ou vazio conta como "sem cor".
- `negocio` virou obrigatório em `OpcoesPagina`; as telas sem empresa passam `null` de forma explícita.
- Testes novos (`A1.19` e `A1.20`): cor pronta com estilo marcado, cor repetida, publicar pelos campos da prévia, link de exemplo com a cor, seletor e estilo do publicado, nome da cor, e nome no cabeçalho nas oito telas da empresa para o dono e para o administrador atuando. Mutantes desta rodada: `||` por `&&` (8 testes), precedência de `pronta` invertida (1), `negocio: null` na tela Aparência (2); todos mortos.
- Documentação: referências de seção corrigidas; a frase "R21 fica reservada" saiu.

