# Briefing da B1, PR C: a secretária reserva e manda o link de pagamento · 24/12/2026

Abre a thread do **plano técnico** e da **C1**. Briefing aprovado pelo Felipe por cartão em 24/12, 7:32 de Brasília, com as 7 recomendações: `/mnt/project-files/secretaria-virtual/briefings/secretaria-link-pagamento-briefing.md`. Nada foi programado.

## Leitura obrigatória
O briefing inteiro (inclusive "Para o plano técnico"); `planos/pagamento-reserva-plano-tecnico.md`, §3, §5, §7 e §15; `docs/decisoes.md`, seção 26; resumos das PRs A e B da B1.

## Decidido
1. Página simples `/pagamento/<referência>` entra nesta fatia (era da B2).
2. O simulador nunca abre cobrança com conta de produção; com o Mercado Pago falso ou conta de teste, funciona inteiro.
3. Depois do "sim", a mensagem da reserva é texto pronto do sistema (tom da empresa, hora-limite, valor, link). Substitui o item 3 do §15.
4. Essa mensagem mostra o valor mesmo em empresa que não informa preços.
5. "Mande de novo" e "já paguei" usam `meus_agendamentos`, sem ferramenta nova.
6. Reserva não paga devolve o orçamento aceito, dentro da validade. Exige migração.
7. Duas entregas: C1 (reserva, página, regras) e C2 (conversa e suíte real).

## Fatos do código (main `b20ea51`)
- O banco já aceita `proposto` com origem e ator da secretária; `cobranca_ator` recusa a secretária em qualquer `UPDATE` (adiantar a conferência exige o ator `...0004`).
- `propostas_orcamento_usado_idx` gasta o orçamento na confirmação da proposta, e a proposta confirmada não muda mais.
- `confirmarProposta` repetida responde `ok` sem ler o agendamento; `agendamentosDoCliente` e o alvo de cancelar só veem `confirmado`.
- `ehCompromissoGravado` já conta `confirmar_agendamento` sem erro: a resposta sai mesmo com a secretária desligada. Falta o teste com `proposto`.
- `encerrarComDono` entrega mensagem fixa sem o link: precisa levá-lo se houve reserva no turno.
- O falso aponta para o site real do Mercado Pago e `pagar()` só existe nos testes: criar o "simular pagamento" fora de produção.
- `criarSecretariaDoAmbiente` é montada em `main.ts` antes de `pagamento`: a ordem precisa mudar para injetar a cobrança.

## A fechar no plano
Orçamento devolvido com Pix antigo caindo depois; Pix antigo com reserva nova no mesmo horário; trava estreita para "pagamento confirmado"; referência inteira na auditoria. O que mudar dinheiro ou escopo vai ao Felipe.

## Verificação
Revisão independente do Opus, só leitura: um ponto que bloqueava (o desconto perdido) e três a corrigir, todos corrigidos no briefing. O texto corrigido não passou por segunda revisão. Nenhum teste foi rodado.

## Rulings
- Ruling: briefing escrito em Opus 5.6, não em Fable — era o modelo da sessão — custo: só de registro.

## Pendências
- Copiar este resumo para `docs/resumos/` do zapat na PR da C1.
- PR 37 (tela Aparência) segue aberta e mexe em `layout.ts` e `servidor.ts`: conferir conflito com a página nova.
- Conferir o número da migração (maior que `20270112000001`).
