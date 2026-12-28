# Resumo: B2a, PR D, Serviços e Início (28/12/2026)

Abre a thread da **PR E (selo "Pago" e cancelar com a situação vista)**. Nada foi instalado em produção e nenhuma empresa cobra antes do fim da B3.

## O que ficou pronto
- Em Serviços, cada serviço tem "Paga no local" ou "Paga ao reservar". Para passar a cobrar, o servidor exige conta do Mercado Pago ligada, preço fixo e valor acima de zero.
- Com a conta parada, quem já cobra continua marcado, com um aviso ao lado. Corrigir o nome ou a duração não desliga a cobrança.
- No Início, um aviso diz quantos serviços deixaram de ser marcados quando a conta para, ou até quando ligar de novo se o Mercado Pago não renovou a ligação.
- Uma página aberta antes não liga nem desliga a cobrança que outra pessoa mudou.
- O administrador da Axiordos atuando na empresa pode marcar "Paga ao reservar" (decisão do Felipe, 28/12).
- Sem migração. Onde o pagamento não existe (a produção de hoje), a tela não muda.

## Provas
- Revisão 1 (Opus): aprovada com 4 correções. A principal era a página velha, que ligava ou desligava a cobrança sem ninguém escolher.
- Revisão 2 (Opus): nenhum defeito no código. Em 1.084 envios ao acaso, com dois donos, o administrador e páginas velhas, a cobrança nunca mudou sem alguém trocar a opção ou zerar o preço. Faltavam 4 testes e acertos na documentação.
- Revisão 3 (Opus), só do que mudou: aprovada.
- 2 rodadas de correção, nenhuma por erro do programador (briefing, teste e documentação).
- A suíte completa é a da CI da PR 55. Capturas em 360 e 1280 px, Firme e Delicado, em `capturas/servicos-inicio/`.
- Não verificado: Mercado Pago real (B2b) e leitor de tela real.

## Escolhas feitas sem perguntar (detalhes em `docs/decisoes.md`, "B2a, PR D")
- Ruling: sem pagamento no ambiente, a escolha e a coluna não aparecem, salvo para serviço que já cobra. Motivo: a nota do plano mandaria o dono a uma página que não existe ali. Custo: trocar uma condição.
- Ruling: o administrador lê "O dono precisa ligar a conta de novo", sem link. Motivo: a página Pagamento é só do dono. Custo: uma frase.
- Ruling: salvar com a opção que a página já mostrava não muda a cobrança. Motivo: página velha. Custo: um campo oculto no formulário.
- Ruling: se a leitura da conta falhar, a tela abre, mostra o que está gravado e não deixa mudar. Motivo: o resto do serviço não depende da conta. Custo: o dono tenta de novo depois.

## Pendências
- A mensagem "A cobrança online deste serviço foi desligada" (Serviços e Orçamentos) ainda não usa o nome "Paga ao reservar".
- O desfazer por mensagem religa a cobrança sem olhar a conta (decisão da B1). Não marca nada de graça: link e secretária recusam com a conta parada.
- Seguem as pendências das PRs B e C (desligar com a página velha; pedido já confirmado com senha errada; ajustes visuais; "parou de cobrar" pode chegar duas vezes).

## Próximo: PR E (selo "Pago" e cancelar com a situação vista)
- Plano técnico em `planos/mercado-pago-telas-plano-tecnico.md`, §10, §11.1 e "PR E" do §13. Sem migração.
- Leva o teste de ponta a ponta (ligar, marcar, reservar, pagar e ver "Pago"), o caminho inteiro à mão no navegador com `MERCADO_PAGO_MODO=falso` e a suíte real do Modo Dono (`pnpm modo-dono:suite`, custo baixo).
- Muda a trava de `cancelar`: a carga misturada (PG35) roda de novo.
