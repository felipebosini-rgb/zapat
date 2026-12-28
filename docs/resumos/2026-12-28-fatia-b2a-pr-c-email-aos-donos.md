# Resumo: B2a, PR C, e-mail aos donos (28/12/2026)

Abre a thread da **PR D (Serviços e Início)**. Nada foi instalado em produção e nenhuma empresa cobra antes do fim da B3.

## O que ficou pronto
- Todo dono ativo recebe um e-mail quando a conta do Mercado Pago é ligada, trocada ou desligada, e quando o Mercado Pago não renova a ligação ou tira o acesso. É a proteção contra alguém trocar a conta sem os outros donos saberem.
- O aviso entra na fila na mesma transação da mudança (migração `20270116000001`). Servidor de e-mail fora do ar não impede nem desfaz a mudança; o envio tenta de novo sozinho.
- O nome da conta só aparece no corpo do e-mail, nunca na fila nem em log.
- Se o e-mail atrasa e a conta já mudou, ele não diz mais que o dinheiro vai para ela. Problema que o dono já resolveu não gera e-mail (se a leitura da conta falhar, sai um texto geral).

## Provas
- Revisão 1 (Opus): aprovada com correções. 180 rodadas de operações simultâneas sem impasse; 4 envios ao mesmo tempo sem repetir e-mail; a corrida entre a perda de acesso e o envio não perde o aviso. Achou duas frases falsas no e-mail e testes que faltavam.
- Revisão 2 (Opus): aprovada com correções, nenhuma na lógica; 356 testes, 42 mutantes. 2 rodadas de correção, por texto do briefing, teste ou documentação, nenhuma por erro de lógica.
- Revisão 3 (Opus), só do que mudou: aprovada; 130 testes e 6 mutantes, todos mortos.
- Versão final: 118 testes dos avisos da conta passaram, com typecheck e lint limpos. A suíte completa é a da CI da PR.
- Não verificado: e-mail por SMTP real, aparência num leitor de e-mail e Mercado Pago real (B2b).

## Escolhas feitas sem perguntar (detalhes em `docs/decisoes.md`, "B2a, PR C")
- Ruling: nenhum e-mail de problema sobre conta já trocada ou desligada. Motivo: a troca e o desligamento têm o e-mail próprio. Custo: o dono não sabe da recusa de uma conta que já saiu.
- Ruling: em "desligada", o e-mail pede para conferir a conta, não para desligar; em "problema" não há "Se não foi você". Motivo: a conta já está desligada, e no problema quem age é o Mercado Pago. Custo: trocar duas frases.
- Ruling: religar a mesma conta também manda "ligada". Motivo: cada ligação é um pedido. Custo: um e-mail a mais.
- Ruling: o aviso de recusa espera o laço, de até 5 minutos. Motivo: não há ninguém na tela. Custo: esse atraso.

## Pendências
- A tela Pagamento ainda diz "até" a data em que a conta para; o e-mail diz "antes de", que é o certo se o prazo vence de madrugada. Trocar na PR D, e usar "antes de" também no aviso do Início (plano, §9).
- "Parou de cobrar" pode chegar duas vezes ao mesmo dono, se o primeiro envio falhou. Preferimos repetir a perder.
- Não reverter o programa com aviso de pagamento na fila: a versão antiga o descarta.
- Seguem as pendências da PR B (desligar com a página velha; pedido já confirmado com senha errada; ajustes visuais).

## Próximo: PR D (Serviços e Início)
- Plano técnico em `planos/mercado-pago-telas-plano-tecnico.md`, §9 e "PR D" do §13. Sem migração.
- Decisão do Felipe que ela usa: o administrador atuando na empresa pode marcar "Paga ao reservar". A do "indisponível" com a conta parada é da PR F.
