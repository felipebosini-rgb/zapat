# Resumo: B2a, PR B, tela Pagamento (28/12/2026)

Abre a thread da **PR C (e-mail aos donos)**. Nada foi instalado em produção e nenhuma empresa cobra antes do fim da B3.

## O que ficou pronto
- Tela `/painel/pagamento`, só para o dono e só onde o pagamento está ligado no ambiente: sem conta, conta à espera, conta ligada e conta que parou de cobrar.
- A volta do Mercado Pago só guarda a conta. Para ligar, o dono confere o nome e o número e digita a própria senha. Limite de 10 tentativas em 15 minutos, separado do login (`src/web/senha-de-novo.ts`).
- "Não é esta conta" descarta a espera. Desligar abre uma página que diz quantos serviços "Paga ao reservar" ficam sem ser marcados.
- A ligação direta (`concluirLigacao`) saiu; `vencerAutorizada` é obrigatório no laço.
- Nome de conta que não decifra vira "sem nome"; as chaves continuam falhando fechado.

## Provas
- Suíte completa local antes da correção: 9.533 passaram e 2 falharam. As duas falhas vieram de rodar partes ao mesmo tempo no mesmo Postgres; sozinhos, os dois arquivos passaram (fato registrado em `docs/fatos-da-base.md`).
- Revisão 2: aprovada; pediu só mais uma afirmação de teste, já incluída.
- Depois da correção: 122 testes dos arquivos alterados passaram, com typecheck e lint limpos. A suíte completa da versão final é a da CI da PR.
- Revisão 1: aprovada com 3 correções (conta trocada na tela sem aviso depois de senha errada; sessão encerrada no meio ainda ligava a conta; 14 lacunas de teste). 1 rodada de correção.
- Capturas em 360 e 1280 px, Firme e Delicado, em `capturas/pagamento-tela/`.
- Não verificado: Mercado Pago real (fica para a B2b).

## Autorizado pelo Felipe, por cartão, em 28/12
- Adaptar 4 testes fora da lista do plano, que usavam a ligação antiga.
- Nome ilegível no banco vira "sem nome".

## Escolhas feitas sem perguntar (detalhes em `docs/decisoes.md`, "B2a, PR B")
- Ruling: ao religar a mesma conta, a tela não promete que a atual segue recebendo. Motivo: falta medir na B2b. Custo: texto menos tranquilizador.
- Ruling: "Desligar" continua disponível na conta que parou de cobrar. Motivo: sem ele o dono não teria como tirá-la. Custo: um botão a mais.
- Ruling: os avisos "Conta ligada" e "Conta desligada" só aparecem se forem verdade na hora. Motivo: o endereço pode ser reaberto depois. Custo: nenhum.
- Ruling: nome ilegível não gera log. Motivo: a tela mostra o número. Custo: o defeito fica menos visível para nós.

## Pendências
- Desligar com a página velha desliga a conta nova que outro dono acabou de confirmar. Não desvia dinheiro, só para de cobrar. Mexe em `online.ts` e `mp-conexoes.ts`.
- Reenviar um pedido já confirmado com senha errada ou vazia mostra "O pedido de ligação expirou" acima da conta já ligada. Nada muda no banco.
- Visual: o aviso verde e o "Voltar" ficam colados no cartão; a frase da troca de conta é longa em 360 px.
- Cosmético: `Maria <maria@exemplo.com.br>` vira `Maria (<***@exemplo.com.br>)`; o e-mail não vaza.

## Próximo: PR C (e-mail aos donos)
- Plano técnico em `planos/mercado-pago-telas-plano-tecnico.md`; migração `20270116000001`.
- Até a C, a troca de conta não avisa os outros donos por e-mail. Só acontece fora de produção.
- A opção "Paga no local" ou "Paga ao reservar" por serviço só chega à tela na PR D.
