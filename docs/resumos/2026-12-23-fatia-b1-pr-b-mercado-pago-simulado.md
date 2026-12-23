# Fatia B1, PR B: Mercado Pago simulado na reserva · 23/12/2026

Abre a thread da **PR C** (secretária reserva e manda o link). Plano: `/mnt/project-files/secretaria-virtual/planos/pagamento-reserva-plano-tecnico.md` (v3). Decisões: `docs/decisoes.md`, seção 26. Banco: `docs/banco.md`, "Cobrança na reserva". PR 43.

## O que existe agora
- **Link:** serviço pago reserva 15 minutos, pede o endereço ao Mercado Pago e mostra "Pagar" na página do cliente. Mercado Pago fora do ar: o horário é liberado na hora e a página diz que nada foi cobrado.
- **Conferir, devolver, renovar a chave, apagar a chave:** tarefas do laço (`src/pagamento/laco.ts`), que só `main.ts` inicia.
- **Aviso** `POST /avisos/mercado-pago/:referencia`: assinado, só manda conferir.
- **Ligar a conta** `/painel/pagamento`: só o dono, OAuth com PKCE; página mínima, fora do menu.
- **Desligado por padrão:** sem configuração do Mercado Pago, `painel.pagamento` é `null` e tudo segue como antes. `MERCADO_PAGO_MODO=falso` liga o simulado, fora de produção. Nenhuma tela liga `cobrar_online`.
- Migração `20270110000002_ligar_mercado_pago.sql` (`mp_autorizacoes`).

## Verificação
Três revisões do Opus: a 1ª reprovou, a 2ª aprovou com duas correções, a 3ª aprovou sem nada a corrigir. Rodadas de correção: 2 (causas: projeto 1, previsão do diretor 3, produto 2, teste 3).

O defeito que bloqueava: o ambiente (teste ou produção) só era conferido ao ligar a conta. Uma conta de teste ligada antes da troca para produção continuava cobrando, e o cartão de teste confirmaria um horário de verdade. Agora ele é conferido ao marcar, ao abrir, conferir e devolver, e na partida.

Não verificado: Mercado Pago de verdade, telas no navegador, migração sobre banco com dados.

## Rulings
- Ruling: painel em produção com Mercado Pago em teste não sobe — sem isso um cartão de teste confirma horário — custo: a B2 testa com conta de teste num ambiente que não é o de produção.
- Ruling: devolução de conta já desligada tenta uma vez por dia, em vez de falhar logo — religar resolve sozinho — custo: o cliente vê "em andamento" por mais tempo.
- Ruling: a 1ª tentativa de devolver não consulta antes — poupa uma chamada — custo: um pedido recusado se o dono já devolveu à mão ou se o pagamento foi contestado.
- Ruling: o limite de avisos conta depois da assinatura — antes dela, um estranho gastaria o limite — custo: uma conta de assinatura por pedido falso.
- Ruling: taxa e líquido ilegíveis viram vazio — são informativos — custo: o dono não vê a taxa daquele pagamento.
- Ruling: chave com validade de até 60 dias espera metade dela para renovar pelo laço — sem isso ele gira sem parar — custo: nenhum conhecido.

## Pendências
**PR C (secretária)**
- O Opus revisa o §15 do plano **antes** de programar. Usar `painel.pagamento.abrirPagamento` e passar `ambienteDaCobranca`, como o link faz.
- "Adiantar a conferência" (item 6) precisa do ator `...0004`; decidir se a referência aparece inteira na auditoria; a exceção da 2.1c-2 (resposta que ainda sai depois de desligar) precisa incluir a reserva `proposto`.

**B2 (telas e conta de teste)**
- Página aberta pelo dono antes do pagamento e enviada depois ainda cancela o atendimento pago: mandar no formulário o status que ele viu.
- `/pagamento/<referência>`, a volta do Mercado Pago, ainda dá 404.
- Pedir a senha de novo ao ligar ou trocar a conta; e-mail ao dono a cada troca e falha de renovação; botão "tentar de novo" da devolução; botão de desistir da reserva.
- Confirmar com conta de teste: lista **[confirmar na B2]** do plano, com a validade real da chave, as casas de taxa e líquido, a query do aviso e o endereço de autorização (`.com`, pela documentação de hoje).
- Mesma conta do Mercado Pago em duas empresas: decidir se é permitido.

**B3:** regra de devolução quando o dono cancela um atendimento pago. Nenhuma empresa cobra antes do fim dela.

**Depois:** limpeza de `mp_autorizacoes`; justiça da fila quando uma empresa passa de 500 tarefas vencidas.

**Implantação:** migrações com a aplicação parada.
