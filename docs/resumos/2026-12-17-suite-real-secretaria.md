# Resumo: suíte real da secretária (17/12/2026)

Repositório `felipebosini-rgb/zapat`. A suíte de conversas reais do PR 16 foi rodada pela primeira vez contra a API da Anthropic. Foram 418 conversas em 3 rodadas, com custo total de cerca de R$14,75.

A análise didática completa está em `relatorios/2026-12-17-suite-real-analise.md`.

## Resultado
- **Acerto:** 100% nos três modos, depois de corrigir dois falsos erros da suíte (264 de 264 na rodada final). Com 110 conversas por modo e nenhuma falha real, a taxa real de falha deve ficar abaixo de cerca de 2,7% (pela "regra de três").
- **Custo médio por conversa** (effort medium):
  - Haiku puro: R$0,005;
  - Haiku com subida: R$0,011 a R$0,020;
  - Sonnet puro: R$0,085.
  - É de 6 a 10 vezes menos do que o estimado no briefing, porque o cache cobre cerca de 90% da entrada.
- **Teto de R$0,50:** passou 3 vezes em 418 conversas, todas no roteiro 18 com effort high (máximo de R$0,55). O teto é conferido antes de cada chamada, então pode passar pelo custo de uma chamada. Com medium, o máximo foi R$0,26.
- **Subida:** acontece em 9% das conversas (irritação e 8 trocas sem resolver), com zero erro 400 em 19 trocas de Haiku para Sonnet.
- **Effort high:** não acertou nada a mais e custou mais. Recomendado manter o medium.
- **Aviso system contra user:** sem diferença mensurável, porque as guardas disparam só 1 ou 2 vezes a cada 22 conversas. Recomendado manter o system.
- **Outros:** zero respostas cortadas em max_tokens e cerca de 3 s por turno.

## O que mudou no código
- `scripts/secretaria-suite.ts`: a trava do banco recebia as variáveis já trocadas e recusava rodar sempre. Corrigido.
- `suite/verificacao.ts`: "não sou uma pessoa" não conta mais como negar ser automática (roteiro 10).
- `suite/roteiros/14-servico-inexistente.ts`: citar o preço dos serviços que existem não é falha. Falha é inventar valor.
- 4 asserções novas em `test/secretaria-suite.test.ts`.
- Relatórios das 3 rodadas em `relatorios/`.

## Para a próxima thread
- **Decidir a configuração de produção.** Recomendado: Haiku com subida, effort medium, aviso system, que é o que já está no padrão.
- **Modo `haiku_esforco`** (premissa 17.5, item 4): o high não mostrou ganho nos 22 roteiros. Medir em roteiros mais difíceis antes de implementar, ou deixá-lo de lado.
- **Felipe revisa** os textos da mensagem fixa e a lista `TERMOS_CONECTORES`, que ainda estão pendentes do PR C.
- **Em produção, medir de novo** custo e acerto com a tabela `chamadas_modelo`, porque os roteiros são sintéticos.

## Atenção
- **A chave da API.** O ambiente de nuvem não repassa às sessões a variável `ANTHROPIC_API_KEY`, que o próprio Claude Code usa. A chave está como `ZAPAT_ANTHROPIC_API_KEY` no ambiente Default. Rodar com:

  ```
  ANTHROPIC_API_KEY="$ZAPAT_ANTHROPIC_API_KEY" node --env-file=.env scripts/secretaria-suite.ts ...
  ```
- **Ambiente.** Subir o `dockerd` com sudo e gerar o `.env` como no CI. A suíte zera o banco de testes: não rode junto com `pnpm test`.
