# Resumo: fatia B1, PR C2, a secretária reserva e manda o link (24/12/2026)

PR 50. Antes dela: C1 (PR 48), o banco, a reserva e a página `/pagamento`. Decisões, limites e rulings completos: `docs/decisoes.md`, seção 26, "PR C2".

## O que ficou pronto
- No simulador, a secretária marca serviço pago: depois do "sim", o horário fica reservado por 15 minutos e o cliente recebe um texto pronto com o link. Só é confirmado depois do pagamento conferido.
- O modelo nunca vê nem escreve o endereço. Se a entrega falhar, o link sai na mensagem seguinte.
- "Já paguei", "manda o link de novo", "desisti" e "quero mudar" funcionam por `meus_agendamentos`.
- Duas travas novas: afirmar pagamento sem pagamento, e escrever endereço de fora da empresa.
- Sem Mercado Pago ligado, serviço pago continua recusado.

## Como foi conferido
- Três rodadas do Opus: a 1ª reprovou (2 defeitos graves e 10 menores), a 2ª pediu 3 correções, a 3ª aprovou.
- Modelo real: os 42 roteiros, 4 vezes, 168 de 168 (antes das últimas correções). Na versão final, os 8 de pagamento, 8 vezes: 63 de 64. Reservar, "já paguei" e endereço falso: 8 de 8. A falha foi no desconto (Ruling d).
- Navegador: reservar, abrir a página, "Já paguei!" antes de pagar, simular o pagamento e ver confirmado. Capturas na pasta do projeto, `capturas/conversa-reserva/`.

## Rulings (escolhas sem aprovação, a informar ao Felipe)
- Ruling: reserva vencida ou devolvida só liga a trava de pagamento por 24 horas. Motivo: uma reserva antiga travava frases verdadeiras para sempre. Custo se eu estiver errado: depois disso, uma frase errada sobre ela passa.
- Ruling: a trava olha todas as reservas à espera, não só a mais recente como dizia o plano. Motivo: com duas, a paga soltava a outra. Custo: barra um pouco mais.
- Ruling: o texto da segunda barrada depende do motivo (pagamento ou endereço). Custo: dois textos a manter.
- Ruling d: o roteiro do desconto falha às vezes (1 em 8) porque o modelo não registra o aceite do orçamento. Já era assim antes; a conversa vai ao dono e nada é cobrado errado. Custo: uma venda que precisa do dono.
- Ruling: a trava de endereço vale também sem Mercado Pago ligado. Custo: uma reescrita quando o modelo cita um site que não está nas informações do negócio.

## Pendências
- Chave Pix e e-mail que o modelo escreva: o Felipe decidiu barrar em 25/12/2026 (`docs/decisoes.md`, seção 26, "Trava de contato").
- B2: Mercado Pago de verdade e telas do painel. B3: liberar a cobrança. Nenhuma empresa cobra antes do fim da B3.
- Melhorar o registro do aceite do desconto pelo modelo (fora da C2).
- Nada foi implantado em produção.
