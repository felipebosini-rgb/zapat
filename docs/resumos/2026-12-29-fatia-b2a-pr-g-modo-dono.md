# Resumo: B2a, PR G, pagamento no Modo Dono (29/12/2026)

Fecha a **B2a** (telas do Mercado Pago, PRs A a G). Nada foi instalado em produção e nenhuma empresa cobra antes do fim da B3.

## O que ficou pronto
- **Quem já pagou, por mensagem:** quando o dono pergunta "o que tenho amanhã?" ou "quem já pagou?", cada atendimento diz se foi pago pelo Mercado Pago, se ainda espera o pagamento ou se foi contestado ou devolvido. Contestado e devolvido nunca saem como pagos. Valores não saem por mensagem (R19).
- **Aviso no resumo do "sim":** ao mudar um serviço que cobra ao reservar para "a partir de" ou "sob orçamento", o resumo diz: "Corte deixa de cobrar ao reservar e passa a ser pago no local, porque só serviço de preço fixo cobra ao reservar."
- **Sem desligar no escuro:** se a cobrança for ligada no painel depois do resumo e antes do "sim", o "sim" é recusado e nada muda. O dono pede de novo, e o resumo novo já traz o aviso. O resto do que ele pediu na mesma mensagem também precisa ser pedido de novo.
- **Suíte do dono:** roteiros 39 (quem já pagou) e 40 (preço desliga a cobrança). Agora são 40.
- Sem migração.

## Autorizado pelo Felipe por cartão (29/12/2026)
- Três arquivos fora da lista do plano (`mudancas-conversa.ts`, `mudancas-config.ts`, `orcamentos.ts`), a contagem de roteiros de 38 para 40 em um teste e a recusa do "sim" descrita acima.
- Preço que muda entre a página de confirmar e o clique: **recusar e mostrar o valor novo**. Não foi feito aqui: é tarefa própria.

## Provas
- Três revisões do Opus, todas "aprovado com correções", nenhuma com bloqueio. O único defeito de produto foi um texto que dizia ao modelo que "não há pagamento registrado" sem contar o recebido no balcão. O resto foi teste, documentação e o verificador da suíte.
- Corrida entre ligar a cobrança no painel e o "sim", com conexões reais: certa nas duas ordens e em 20 rodadas paralelas.
- Suíte real em 29/12: 40 de 40 roteiros, R$ 0,45. O 40, mais 8 vezes: 8 de 8. O 39, mais 8 vezes com o verificador novo: 8 de 8, com os textos lidos um a um.
- O verificador do 39 mudou de novo depois dessa rodada (correção 3) e foi repassado sobre os mesmos 8 textos: nenhuma falha.
- A suíte completa é a da CI da PR.
- Não verificado: Mercado Pago real (B2b).

## Escolhas feitas sem perguntar (detalhes em `docs/decisoes.md`, "B2a, PR G")
- Ruling: `pago` só no pago de fato; as outras situações levam o texto do selo. Motivo: o dono não pode ler "pago" num pagamento contestado. Custo: nenhum conhecido.
- Ruling: preço zero por mensagem segue recusado, ao contrário do exemplo G2 do plano. Motivo: o código já recusava. Custo: quem quer zerar o preço usa o painel.
- Ruling: pedido antigo, guardado antes desta versão, conta como "nada avisado". Motivo: na dúvida, recusar. Custo: o dono repete o pedido.
- Ruling: o texto do aviso. Custo: trocar uma frase.

## Pendências
- **Tarefa própria, já decidida pelo Felipe:** recusar a reserva quando o preço mudou entre a página e o clique, e mostrar o valor novo.
- O aviso não diz que quem já reservou e ainda não pagou continua pagando pelo Mercado Pago.
- O "Desfazer" do painel pode desligar, sem avisar, uma cobrança ligada depois da mudança. Já era assim.
- Num dia com mais de 40 itens, a lista é cortada e o modelo não recebe a explicação do corte. Já era assim, não medido.
- O verificador do 39 é uma heurística de texto; os limites conhecidos estão em `revisoes/b2a-prG-revisao3.md` e `relatorios/b2a-prG-correcao3.md`, na pasta do projeto.
- Seguem as pendências das PRs B a F.

## Próximo
1. A tarefa do preço que muda na confirmação.
2. A B2b (prova real) depende do Felipe: aplicativo da Axiordos no Mercado Pago e domínio do ambiente de teste.
