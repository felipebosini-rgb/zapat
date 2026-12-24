# Resumo: plano da B1 PR C (secretária reserva e manda o link), 24/12/2026

**Situação:** plano aprovado pelo Felipe por cartão às 8:13 de Brasília, com as 3 recomendações. Nada programado; nenhum teste do produto rodado.

## Arquivos
- `planos/secretaria-link-pagamento-plano-tecnico.md` (v2): a base do briefing do programador.
- `planos/secretaria-link-pagamento-plano.md`: versão curta, com os exemplos.
- `briefings/secretaria-link-pagamento-briefing.md` e `resumos/2026-12-24-briefing-b1-pr-c-secretaria-link.md`: briefing e as 7 decisões.

## Decidido no plano
1. Pix antigo cujo desconto já foi usado em outra reserva: devolve (motivo novo `orcamento_usado`).
2. Pix antigo no mesmo horário, com reserva nova do mesmo cliente: devolve, como hoje.
3. Segunda barrada por pagamento afirmado ou endereço inventado: texto pronto, sem calar a conversa (C2).

## Próxima thread: programar a C1
- §§ 2 a 5, tabela C1 do § 7 e § 8 do plano técnico. Migração `20270113000001`.
- A secretária **continua recusando** serviço pago: a opção `cobranca` da agenda fica sem ligar em `canal.ts` e `main.ts`. A C1 não toca `laco.ts`, `prompt.ts`, `guardas-saida.ts`, `canal.ts`, `layout.ts` nem `painel.css`.
- Fluxo do `CLAUDE.md` do zapat: diretor escreve o briefing, Haiku alto programa, Opus alto faz revisão completa com mutantes (dinheiro e agenda). Se a fatia pesar, dividir em banco e reserva (§§ 2 a 4) e página (§ 5).
- Pode mesclar após CI verde e revisão, só informando o Felipe.
- Na PR da C1, copiar para `docs/resumos/` este resumo e o do briefing, e atualizar `decisoes.md` (seção 26), `banco.md` e `fatos-da-base.md`.
- Pronto quando: § 9 do plano técnico.

## Depois
C2 (conversa e suíte real) em outra thread, só com a C1 mesclada. Nenhuma das duas roda junto de outra fatia em `src/secretaria`.

## Atenção
- As correções da v2 não passaram por segunda revisão do plano: o revisor do código deve conferi-las, em especial §§ 2.5, 3.2 e 3.8.
- O revisor testou a migração da v1 numa cópia descartável. PG63 e C1-10 em paralelo não foram testados.
- PR 37 (Aparência), aberta: já conflita com a `main` em `docs/decisoes.md` e `painel.css`. A C1 encosta nela em `servidor.ts` e nos documentos.

## Rulings
- `Ruling: plano dirigido por sessão Opus, não Fable — era o modelo da sessão; o revisor foi outro agente — custo: menos variedade de olhar.`
- `Ruling: referência inteira na auditoria — só abre página sem dado pessoal — custo: mascarar depois pede migração.`
- `Ruling: a devolução do orçamento mora num gatilho — quatro caminhos soltam a reserva — custo: lógica a mais no banco.`
- `Ruling: desfecho da conversa fica "resolvido" mesmo se a reserva vencer — custo: o relatório não separa reservas perdidas.`
- `Ruling: "sim" com a forma de pagamento mudada pede proposta nova — custo: uma mensagem a mais num caso raro.`
