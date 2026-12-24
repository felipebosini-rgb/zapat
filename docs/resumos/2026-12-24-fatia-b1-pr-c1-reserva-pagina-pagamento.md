# Fatia B1, PR C1: a secretária reserva e a página de pagamento · 24/12/2026

Abre a thread da **PR C2** (a conversa e a suíte com o modelo real). Plano: `/mnt/project-files/secretaria-virtual/planos/secretaria-link-pagamento-plano-tecnico.md` (v2; a C2 é o §6). Decisões: `docs/decisoes.md`, seção 26, "PR C1". Banco: `docs/banco.md`, "Orçamento que volta e reserva da secretária". PR 48.

## O que existe agora
- **Reserva pela secretária:** serviço pago nasce `proposto` por 15 minutos, com a cobrança na mesma transação. No máximo 2 reservas abertas por cliente, somando link e secretária.
- **Ainda desligado na conversa:** a opção `cobranca` de `criarSecretariaAgenda` não é passada em `canal.ts`. A secretária segue recusando serviço pago.
- **Orçamento que volta:** reserva não paga devolve o orçamento aceito (gatilho no banco). Se o Pix antigo cai depois de o desconto ter sido usado em outra reserva, o valor é devolvido (`orcamento_usado`).
- **Página `/pagamento/<referência>`:** serviço, dia, hora, valor, situação e "Pagar", sem dado pessoal. Com `MERCADO_PAGO_MODO=falso`, "Simular pagamento" no lugar de "Pagar".
- **Conversa de teste com conta de produção** nunca abre cobrança.
- Migração `20270113000001_orcamento_devolvido.sql`, só soma.

## Verificação
Duas revisões do Opus: a 1ª aprovou com correções (um índice que faltava, uma recusa fora do lugar e testes); a 2ª aprovou, com ajuste só de documentação e dois testes. Rodadas de correção: 2 (causas: produto 2, teste e documentação o resto).

Testado no navegador: reservar pelo link, abrir a página, simular o pagamento e ver "Horário confirmado."; também vencida, cancelada e referência inexistente. Capturas em `/mnt/project-files/secretaria-virtual/capturas/pagina-pagamento/`.

Não verificado: Mercado Pago de verdade (B2), a conversa com o modelo real (C2), migração com volume de produção.

## Rulings
Os cinco do plano estão em `docs/decisoes.md`. Desta fatia:
- Ruling: em reserva ainda aberta com pagamento de valor errado, a página mostra o aviso de devolução e mantém "Pagar" — o cliente ainda pode pagar o valor certo — custo: uma tela com duas mensagens.
- Ruling: "Simular" fora do modo falso responde 403, e não 404 — a proteção contra formulário forjado roda antes da rota — custo: nenhum, não expõe nada.

## Pendências
**PR C2 (conversa)**
- Passar `cobranca` em `canal.ts` e trocar o `throw reserva_sem_conversa` de `src/secretaria/ferramentas.ts` pela resposta de verdade.
- Orçamento devolvido que vence com uma proposta aberta: o "sim" ainda vale o preço com desconto, mas a guarda de valores barraria a secretária ao repeti-lo por até 15 minutos.
- "Sim" repetido que abre o pagamento ao mesmo tempo que o primeiro: a segunda abertura responde `ok: false` com a reserva de pé. Reler a situação antes de dizer ao cliente que falhou.
- R22 em `docs/premissas.md`; texto pronto na segunda barrada (decisão do Felipe).

**B2:** botão de cancelar reserva não paga na página do cliente; opção "paga ao reservar" no cadastro do serviço (hoje nenhuma tela a liga); conta de teste do Mercado Pago.

**Aparência (PR 37)**, ainda aberta, também mexe em `src/web/servidor.ts` e nos documentos: quem mesclar depois ajusta.

**Implantação:** migração com a aplicação parada.
