# Resumo: recusar a reserva quando o preço muda na confirmação (29/12/2026)

Mudança da DF3, decidida pelo Felipe por cartão em 29/12/2026. Nada foi instalado em produção.

## O que ficou pronto
- **Ninguém reserva por um valor que não leu:** se a página de confirmar disse R$ 80,00 e o preço virou R$ 90,00 antes do clique, o link não reserva nem cobra. A mesma página volta com nome e WhatsApp preenchidos, o valor novo e o aviso: "Confira o preço antes de confirmar: agora é R$ 90,00. Nada foi reservado nem cobrado. Se estiver de acordo, confirme de novo."
- Vale para todo valor que a página mostrou, e também quando a cobrança ao reservar liga ou desliga, ou quando a empresa esconde ou passa a mostrar os preços.
- **Clique duplo** continua levando à reserva já feita.
- **Privacidade:** a resposta nova não diz se um WhatsApp já tem agendamentos nem mostra preço escondido.
- Sem migração. Remarcar pelo link, a secretária e o painel não mudam.

## Provas
- Plano revisado antes de programar (13 achados tratados). Duas revisões do código, sem bloqueio e sem defeito de produto; a primeira pediu três testes, feitos.
- 3 rodadas de 600 cliques, todos duplos, com o preço subindo a cada 25 ms: 81 reservas, todas com preço lido igual ao gravado e ao cobrado; nenhum impasse.
- 16 imagens em 360 e 1280 px, em `capturas/preco-mudou/`.
- A suíte completa é a da CI da PR.
- Não verificado: Mercado Pago real (B2b) e leitor de tela.

## Escolhas feitas sem perguntar (detalhes em `docs/decisoes.md`, "Preço que muda na confirmação do link")
- Ruling: a conferência é feita duas vezes, a primeira antes de olhar o telefone. Motivo: só a segunda revelaria quem já tem agendamentos. Custo: uma leitura a mais por marcação.
- Ruling: cada recusa gasta uma das 5 marcações por hora por IP e link. Motivo: já era assim para todo pedido. Custo: quem recarregar a página recusada várias vezes espera a hora passar.
- Ruling: dois preços trocados em milissegundos, com clique duplo, podem dizer "Nada foi reservado" com a reserva feita. Motivo: fechar a janela pediria outra trava. Custo: caso quase impossível.

## Pendências
- A página que não mostrou valor (preços escondidos com pagamento no local, ou "a partir de") segue reservando pelo preço novo, sem aviso.
- A duração que muda no mesmo intervalo segue sem aviso (fora, por decisão do Felipe).
- Com os preços escondidos, a página "Seu agendamento" não mostra o valor a pagar.
- Seguem as pendências das PRs B a G da B2a.

## Próximo
A B2b (prova real) depende do Felipe: aplicativo da Axiordos no Mercado Pago e domínio do ambiente de teste.
