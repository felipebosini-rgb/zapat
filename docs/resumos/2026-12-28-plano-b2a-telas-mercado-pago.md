# Resumo: plano da B2a, telas do dono com o Mercado Pago simulado (28/12/2026)

Abre a thread da **PR A (conta a confirmar, banco e servidor)**. Plano aprovado pelo Felipe em 28/12/2026, 6:57 de Brasília, por cartão, com as 4 recomendações. Nada foi programado nem testado: plano e revisão saíram de leitura do código (`main` em `6516095`).

## Arquivos (em `/mnt/project-files/secretaria-virtual/`)
- `planos/mercado-pago-telas-plano-tecnico.md`: base dos briefings do programador (casos de teste no §13, arquivos por PR no §12).
- `planos/mercado-pago-telas-plano.md`: versão curta, a que o Felipe aprovou.
- `planos/apoio/mercado-pago-telas-revisao-opus.md`: revisão do Opus; as 11 correções foram feitas (§19).
- `briefings/mercado-pago-real-briefing.md`: briefing da B2.

## Decidido pelo Felipe
1. Desligar a conta não pede senha; ligar e trocar pedem.
2. O administrador da Axiordos, atuando na empresa, pode marcar "Paga ao reservar".
3. **Regra nova:** o link mostra o valor na página de confirmar, só do serviço escolhido que cobra ao reservar, mesmo em empresa que esconde preços. A lista de serviços continua sem preço.
4. Com a conta parada, o serviço que cobra aparece no link como "indisponível pela internet no momento".

## Escolhas do plano, informadas a ele
- Ruling: a conta autorizada espera 15 minutos pela confirmação — a chave guardada é sensível — custo: quem se distrair recomeça.
- Ruling: a senha é pedida na confirmação, não no clique em "Ligar" — fecha a janela em que outra pessoa completaria a troca — custo: quem esqueceu a senha perde a ida ao Mercado Pago.
- Os demais rulings estão no §17 do plano técnico.

## Sete PRs, uma por sessão, nesta ordem
A banco da conta a confirmar · B tela Pagamento · C e-mail aos donos · D Serviços e Início · E selo "Pago" e cancelar · F desistir e devoluções (com as decisões 3 e 4) · G Modo Dono.

## Próximo: PR A
1. Opus alto escreve o briefing do Haiku pelo plano (§4, §5, §12, casos A1 a A22), consultando um Fable se preciso.
2. Haiku alto programa; outro Opus alto revisa por completo; CI verde; mesclar e informar.
3. Migração `20270115000001`: conferir que ainda é o maior número da `main`.
4. A PR A leva para `docs/resumos/` este resumo e o `2026-12-28-briefing-b2-mercado-pago-real.md`.

## Pontos a cuidar
- PR C: se `test/avisos-fronteira.test.ts` precisar mudar um caso existente, perguntar ao Felipe antes.
- Não verificado: a documentação do Mercado Pago não descreve a consulta do nome da conta. O plano funciona sem ela; medir na B2b.
- Medir na B2b: autorizar de novo a mesma conta e não confirmar pode derrubar a ligação atual.
- As chaves do Mercado Pago não entram na produção antes do fim da B3.

## A B2b espera o Felipe
Aplicativo da Axiordos no painel do Mercado Pago e um domínio para o ambiente de teste. Instalar no servidor Oracle e cada pagamento real pedem ok próprio.
