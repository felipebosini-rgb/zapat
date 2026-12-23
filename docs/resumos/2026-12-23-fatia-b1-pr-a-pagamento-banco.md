# Fatia B1, PR A: pagamento na reserva (banco e regras) · 23/12/2026

Abre a thread da **PR B** (Mercado Pago simulado). Plano: `/mnt/project-files/secretaria-virtual/planos/pagamento-reserva-plano-tecnico.md` (v3). Decisões: `docs/decisoes.md`, seção 26. Banco: `docs/banco.md`, "Cobrança na reserva". Regras R22 e R23 em `docs/premissas.md`.

## O que existe agora
- Migração `20270110000001_cobranca_na_reserva.sql`: status `proposto` (aguarda pagamento, ocupa a agenda) e `expirado` (não pagou, libera), contas do Mercado Pago, cobranças, pagamentos, devoluções e a fila em `plataforma`.
- `src/db/pagamentos.ts`: `resolver` (o que fazer com um pagamento informado), `liberar` (reserva vencida), `dadosDoCheckout`, `gravarCheckout`, `desistirDoCheckout`. `src/pagamento/checkout.ts` abre o pagamento com a chamada de rede injetada.
- Link, painel, secretária e Modo Dono já entendem uma reserva que aguarda pagamento.
- **Nada muda para as empresas:** `cobrancaDisponivel` é `false`, nenhuma tela liga `cobrar_online` e não há conversa com o Mercado Pago.

## Verificação
Três revisões do Opus (a 1ª achou um defeito que bloqueava, a 3ª aprovou). Suíte inteira verde antes de juntar com a main; depois, a CI. Rodadas de correção por causa: produto 1, teste 2.

O defeito que bloqueava: o painel cancelava uma reserva com `WHERE status IN ('proposto','confirmado')`. Um `UPDATE` que espera outra transação confere o `WHERE` de novo com a linha já mudada; se o cliente pagasse nesse instante, o status novo ainda estava na lista e o atendimento pago era cancelado sem devolução. Agora o `WHERE` repete o status lido, e a mudança no meio do caminho é recusada.

## Rulings
- Ruling: o que chega já devolvido em parte ou volta de contestação fica com destino `nenhum` — o dinheiro já está sendo tratado no Mercado Pago — custo: o dono resolve à mão.
- Ruling: uma pessoa só muda `conferir_em` na cobrança — o resto é do ator de pagamento — custo: ampliar o gatilho se a PR B precisar de outra coluna.
- Ruling: a devolução é sempre do valor inteiro do pagamento — não há devolução parcial no plano — custo: nova migração se a B3 quiser parcial.
- Ruling: Modo Dono não cancela nem remarca reserva que aguarda pagamento — ela se resolve em cerca de 15 minutos — custo: o dono usa o painel.
- Ruling: as defesas `aindaProposto` em `modo-dono-acoes.ts` ficam, embora hoje sejam inalcançáveis — custo: poucas linhas sem uso.

## Pendências
**PR B**
- Adiados para cá: `assinaturaValida` (PG40 a PG42), funções da fila, chaves cifradas, lista de endereços aceitos do checkout.
- Teste do redirecionamento sem `?confirmado=1` com a cobrança ligada: a aplicação web ainda não aceita injetar `cobrancaDisponivel`.
- Conferir de novo o número da migração (maior que o último da main).

**B2 (telas)**
- Mandar no formulário de cancelar o status que o dono viu: página aberta antes do pagamento e enviada depois ainda cancela o atendimento pago.
- Botão de desistir e contagem "marcações pelo link hoje", que ainda conta quem desistiu sem pagar.
- Aviso no painel ao cancelar um atendimento pago; aviso "fora do horário" ignora reservas; o resumo do "sim" por mensagem não diz que a cobrança será desligada quando o preço deixa de ser fixo.

**PR C (secretária)**
- O Opus revisa o §15 do plano antes. "Adiantar a conferência" (item 6) precisa do ator `...0004`.
- Decidir se a referência da cobrança aparece inteira na auditoria.
- A exceção da 2.1c-2 (resposta que ainda sai depois de desligar) precisa incluir a reserva `proposto`.

**B3:** regra de devolução quando o dono cancela um atendimento pago. Nenhuma empresa cobra antes do fim dela.

**Implantação:** aplicar a migração com a aplicação parada.
