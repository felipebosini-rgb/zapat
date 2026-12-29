# Resumo: B2a, PR F, desistir da reserva e tentar a devolução de novo (28/12/2026)

Abre a thread da **PR G (agenda por mensagem mostra quem pagou, no Modo Dono)**. Nada foi instalado em produção e nenhuma empresa cobra antes do fim da B3.

## O que ficou pronto
- **Desistir da reserva:** quem reservou e ainda não pagou tem o botão na página do horário. O horário é liberado na hora; se o pagamento chegar depois, o valor volta.
- **Lista de devoluções na tela Pagamento (só o dono):** as que o sistema ainda não concluiu, com o motivo e o que fazer. "Tentar de novo" aparece nas que falharam. Clicar várias vezes não devolve em dobro.
- **Valor antes de confirmar (DF3):** o serviço que cobra ao reservar mostra o valor e o prazo de 15 minutos na página de confirmar, mesmo com os preços escondidos.
- **"Indisponível pela internet no momento" (DF4):** é o que o link diz do serviço que cobra quando a conta do Mercado Pago está parada.
- **Contestação no cartão:** quando o sistema a descobre ao tentar devolver, ela fica gravada no pagamento, e as telas do dono e do cliente dizem a mesma coisa.
- **"Não pago a tempo"** no lugar de "Não pago", na reserva que venceu e foi paga tarde.
- **Celular:** o detalhe do atendimento cancelado não passa mais da largura.
- Sem migração. Quem não cobra ao reservar vê as páginas como antes.

## Textos que o Felipe pode reverter
Escolhidos por recomendação, sem aprovação dele. São fáceis de trocar.
- Selo "Não pago a tempo".
- Ao cliente, no contestado: "Este pagamento foi contestado no cartão. O Mercado Pago está tratando do valor."
- Na agenda, com a conta parada: "Devolução parada" (antes, "Devolução em andamento").
- Na lista: "Devoluções que o sistema ainda não concluiu.", "Se você já devolveu por lá, não precisa fazer mais nada." e "Faltam R$ X".
- Aviso do botão: "Esta devolução já foi pedida. Veja a situação na lista."
- Na página cancelada: "Reserva cancelada. Se você chegou a pagar, o valor será devolvido."

## Provas
- Quatro revisões do Opus, todas "aprovado com correções", nenhuma com bloqueio. Quatro rodadas de correção; as causas foram briefing, teste, documentação e um defeito antigo da B1.
- As revisões 2 e 3 acharam o que mais importava: a contestação se perdia quando a tentativa seguinte falhava por outro motivo, e a primeira tentativa podia pedir a devolução de um pagamento já contestado. As duas foram corrigidas, com testes pelo caminho real.
- Corridas simuladas entre desistir, pagar, vencer e remarcar: só finais válidos. Cinco cliques juntos em "Tentar de novo", 12 vezes: uma devolução em cada.
- 39 respostas de quem não cobra, comparadas com a versão anterior: HTML idêntico.
- 52 capturas em 360 e 1280 px, Firme e Delicado, em `capturas/desistir-e-devolucoes/`. O caminho reservar, desistir e "Tentar de novo" foi clicado no navegador, com o Mercado Pago simulado.
- A suíte completa é a da CI da PR.
- Não verificado: Mercado Pago real (B2b), leitor de tela real e a suíte da secretária com o modelo de verdade.

## Escolhas feitas sem perguntar (detalhes em `docs/decisoes.md`, "B2a, PR F")
- Ruling: a contestação vem antes da conta parada e é lida da situação do pagamento, não do erro da devolução (muda a tabela do §11.3 do plano; um Fable consultor confirmou). Motivo: "devolva direto no Mercado Pago" devolveria em dobro. Custo: o laço passa a escrever a situação do pagamento.
- Ruling: a primeira tentativa consulta o Mercado Pago quando o pagamento não está aprovado. Motivo: o sistema pedia a devolução que a tela mandava não fazer. Custo: uma consulta a mais nesse caso.
- Ruling: servidor sem pagamento configurado deixa o link como antes. Motivo: não há conta para dizer que parou. Custo: ali a DF3 não vale.
- Ruling: a promessa "o valor será devolvido" some quando já existe devolução. Motivo: as duas frases se contradiriam. Custo: nenhum conhecido.
- Ruling: a leitura dos serviços pagos do link é separada. Motivo: não abrir a leitura protegida pela R12. Custo: duas consultas parecidas.

## Pendências
- **Com o Felipe:** se o preço muda entre a página de confirmar e o clique, vale o preço novo. Alternativa: recusar e mostrar o valor novo. Com os preços escondidos, a página da reserva também não mostra o valor.
- Para medir na B2b: se o Mercado Pago recusa devolver pagamento contestado; que aviso ele manda quando a contestação acaba, e em que ordem; a nova rodada depois de "em andamento"; devolução feita à mão antes de religar a conta.
- Se o aviso do fim da contestação se perder, a devolução que falhou fica como contestada, sem botão, com o valor ainda devido.
- O laço só trata como contestado o `charged_back`, não o `in_mediation`.
- Devolução que falhou e já voltou no Mercado Pago some da lista, mas adia o descarte da chave da conta desligada (lido no código, não medido).
- Desistir de reserva já vencida responde "já foi cancelado ou remarcado", que é vago.
- Links de texto como "Voltar sem desistir" têm 21 px de altura, abaixo dos 44 recomendados para toque. É o padrão de todas as páginas; acertar numa tarefa própria.
- `resumirDevolucao` ficou sem uso fora dos testes.
- Seguem as pendências das PRs B, C, D e E.

## Próximo: PR G (Modo Dono)
- Plano técnico em `planos/mercado-pago-telas-plano-tecnico.md`, "PR G" do §13: a agenda por mensagem mostra quem pagou, e o resumo do "sim" avisa quando mudar o preço desliga a cobrança ao reservar.
- Rodar a suíte real do Modo Dono (custa centavos por rodada; a da PR E custou R$ 0,45).
- Depois dela, a B2b (prova real) depende do Felipe: aplicativo da Axiordos no Mercado Pago e domínio do ambiente de teste.
