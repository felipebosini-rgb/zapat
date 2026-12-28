# Resumo: B2a, PR E, selo "Pago" e cancelar com a situação vista (28/12/2026)

Abre a thread da **PR F (Desistir da reserva e devoluções com "Tentar de novo")**. Nada foi instalado em produção e nenhuma empresa cobra antes do fim da B3.

## O que ficou pronto
- A lista do dia e o detalhe mostram o selo do pagamento: "Pago pelo Mercado Pago", devolvido, devolvido em parte, contestado, devolução em andamento ou que falhou.
- O detalhe traz o valor, a data, o número do pagamento no Mercado Pago e cada devolução com o motivo.
- A página de cancelar diz o que acontece com o dinheiro antes de a pessoa confirmar.
- Se o cliente pagar depois que a página de cancelar abriu, o horário não é cancelado: a página volta com "O cliente acabou de pagar", o aviso novo e o motivo já digitado.
- O Modo Dono dá o mesmo aviso no resumo e recusa a ação se a situação mudou.
- Quando o Mercado Pago já informa a devolução como feita ou contestada, vale isso, e não a falha gravada: a tela não convida a devolver duas vezes.
- Sem migração. Onde nunca houve cobrança, a tela não muda.

## Provas
- Revisão 1 (Opus): aprovada com 5 correções. As de produto: o selo empurrava o "Ver" para fora da tela do celular, e uma devolução já feita aparecia como falha.
- Revisão 2 (Opus): nenhum defeito no código, com todas as combinações de até dois pagamentos comparadas com um cálculo à parte. Faltavam 3 testes e acertos na documentação.
- Revisão 3 (Opus), só do que mudou: aprovada.
- 2 rodadas de correção, nenhuma por erro do programador (briefing, projeto, teste e documentação).
- Suíte real do Modo Dono: 38 de 38 conversas certas, R$ 0,45. Rodou antes da correção 1, que não tocou no Modo Dono.
- Caminho inteiro no navegador, com o Mercado Pago simulado: ligar a conta, marcar "Paga ao reservar", reservar pelo link, pagar, ver o selo e cancelar com a página velha (recusado) e com a nova (aceito).
- A suíte completa é a da CI da PR 56. Capturas em 360 e 1280 px, Firme e Delicado, em `capturas/agenda-pagamento/`.
- Não verificado: Mercado Pago real (B2b) e leitor de tela real.

## Escolhas feitas sem perguntar (detalhes em `docs/decisoes.md`, "B2a, PR E")
- Ruling: cancelado com devolução em parte, a frase "combinar com o cliente" fala só do que falta. Motivo: o resto já voltou. Custo: uma frase.
- Ruling: o atalho para Pagamento é só do dono; o administrador lê uma frase. Motivo: a página é só do dono. Custo: uma condição.
- Ruling: pedido de cancelar um pago, preparado no Modo Dono antes desta versão, é recusado e precisa ser pedido de novo. Motivo: não cancelar no escuro. Custo: o dono repete o pedido.
- Ruling: avisos sem negrito, iguais no painel e no WhatsApp. Motivo: é o mesmo texto. Custo: menos destaque no painel.
- Ruling: devolução que o Mercado Pago já informa como feita ou contestada vale mais que o estado gravado (muda a tabela do §10 do plano). Motivo: não devolver duas vezes. Custo: uma função.

## Pendências
- **Com o Felipe:** a reserva que venceu e foi paga tarde mostra "Não pago" ao lado de "Valor devolvido". Opção: trocar por "Não pago a tempo".
- A página que o cliente vê ainda lê só o estado gravado da devolução. Usar a regra nova ali na PR F; o texto ao cliente no caso contestado é novo e vai ao Felipe.
- No celular, o detalhe de um atendimento cancelado passa 7 px da largura. Já era assim antes desta PR; acertar na PR F.
- O laço de devolução só trata como contestado o `charged_back`, não o `in_mediation`.
- Seguem as pendências das PRs B, C e D.

## Próximo: PR F (Desistir da reserva e devoluções)
- Plano técnico em `planos/mercado-pago-telas-plano-tecnico.md`, §11.2, §11.3 e "PR F" do §13.
- Aprovadas com o plano: DF2, DF3 (regra nova: o link mostra o valor antes de confirmar mesmo com preços escondidos; registrar em `docs/decisoes.md` e, onde couber, em `docs/premissas.md`) e DF4. DF1 não.
- `link-marcacao.ts` e os testes de fronteira do link (R12): se a leitura nova esbarrar neles, é autorização a pedir ao Felipe.
- A lista de devoluções deve mostrar a que falhou mesmo quando outra do mesmo atendimento está contestada (o selo da agenda mostra só "Pagamento contestado").
