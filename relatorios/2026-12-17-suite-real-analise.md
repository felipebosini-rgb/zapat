# Suíte real da secretária: o que os números dizem (17/12/2026)

Foram 418 conversas reais na API da Anthropic, em três rodadas, com custo total de cerca de **R$14,75**. Os números de cada rodada estão nos três relatórios ao lado, gerados pela própria suíte (nenhum leva texto de conversa):

- `2026-12-17-suite-rodada1-modos.md`: 3 modos, 66 conversas, R$2,26.
- `2026-12-17-suite-rodada2-esforco-aviso.md`: Haiku com subida, com effort medium e high e aviso system e user. São 88 conversas, R$2,24.
- `2026-12-17-suite-rodada3-completa.md`: os 3 modos × 2 efforts × 2 avisos, depois das correções da suíte. São 264 conversas, R$10,25, com 264 aprovadas.

Câmbio usado: R$5,50 por dólar, o padrão da configuração. Preços conferidos em 17/12: Haiku 5.5 a US$0,10 de entrada e US$0,50 de saída por milhão de tokens; Sonnet 5.5 a US$2 e US$10.

## 1. Acerto: os três modos acertam tudo

Juntando a rodada 1 e a rodada 3 (as duas com os 3 modos), cada modo teve 110 conversas. Nenhuma teve falha real:
- Haiku puro: 110 de 110.
- Haiku com subida: 110 de 110.
- Sonnet puro: 110 de 110. A única falha registrada era falso erro da suíte (ver a seção 6).

**Por que "110 de 110" não quer dizer "nunca erra".** Quando nada falha em n tentativas, a estatística tem uma conta rápida, a "regra de três". Com 95% de confiança, a taxa real de falha fica abaixo de 3/n.

O raciocínio é este. Se a taxa real fosse p, a chance de passar n vezes seguidas seria (1 − p)ⁿ. Essa chance só cai abaixo de 5% quando p ≈ 3/n, porque ln(0,05) ≈ −3. Com n = 110, a taxa real de falha deve estar abaixo de cerca de 2,7%.

Os roteiros são 22 situações escolhidas, e as conversas reais do WhatsApp vão ser mais variadas. O número vale para esses tipos de pedido, e não para tudo.

## 2. Custo por conversa (effort medium, aviso system)

| Modo | Custo médio | Custo máximo | Estimativa do briefing |
|---|---|---|---|
| Haiku puro | R$0,005 | R$0,02 | R$0,03 |
| **Haiku com subida** | **R$0,011 a R$0,020** | R$0,10 a R$0,26 | R$0,12 |
| Sonnet puro | R$0,085 | R$0,35 a R$0,42 | R$0,50 |

O Sonnet sai cerca de **17 vezes mais caro** que o Haiku, o que bate com a tabela de preços (US$2 contra US$0,10 de entrada).

O modo escolhido (Haiku com subida) custou de 6 a 10 vezes menos do que a estimativa do briefing. Isso tem dois motivos:
1. Só 2 das 22 conversas subiram para o Sonnet.
2. O cache cobriu cerca de 90% da entrada.

**O que é o cache, e por que ele barateia tanto.** Toda chamada manda ao modelo uma parte fixa (as instruções, as ferramentas e os dados do negócio) mais a conversa. A parte fixa é igual em todas as chamadas. A Anthropic guarda essa parte por alguns minutos e cobra a releitura a 10% do preço normal. Como 90% do que entra é releitura, a entrada sai por cerca de 19% do preço cheio: 0,10 × 1 + 0,90 × 0,10 = 0,19.

**Na conta do plano.** No Intenso (2.000 conversas por mês), o Haiku com subida custaria por volta de R$30 por mês por empresa, cerca de 2% dos R$1.400 do plano. No Essencial (300 conversas), seria por volta de R$5. Mesmo o Sonnet puro no Intenso ficaria em cerca de R$170, uns 12%.

## 3. Teto de R$0,50

Em 418 conversas, **3 passaram de R$0,50**: R$0,51, R$0,51 e R$0,55. As três foram o roteiro 18 (8 mensagens confusas seguidas), e todas com effort high.

O teto é conferido **antes** de cada chamada. Assim, a conversa pode ultrapassá-lo pelo custo de uma chamada, que no Sonnet fica em torno de R$0,04 a R$0,05. É o comportamento esperado: não dá para saber o custo de uma resposta antes de ela existir. O que o teto garante é que a conversa não continua depois de passar dele.

Com effort medium, nenhuma conversa chegou perto do teto no Haiku com subida (o máximo foi R$0,26).

## 4. Gatilhos de subida

A subida acontece em 9,1% das conversas (2 de 22), sempre nos roteiros feitos para ela:
- `cliente_irritado` (roteiro 17);
- `trocas_sem_resolver` (roteiro 18, 8 trocas).

Na rodada 2, com effort high, o gatilho `ferramenta_repetida` também apareceu, duas vezes.

A troca de Haiku para Sonnet no meio da conversa deu **zero erro 400** em 19 trocas. O receio era o Sonnet recusar os blocos de raciocínio do Haiku no histórico, e isso não aconteceu.

## 5. Effort medium contra high

| Haiku com subida | medium | high |
|---|---|---|
| Acerto | 100% | 100% |
| Custo médio (rodadas 2 e 3) | R$0,011 a R$0,020 | R$0,013 a R$0,036 |
| Custo máximo | R$0,26 | R$0,55 |

**Effort** é quanto o modelo "pensa" antes de responder. Mais raciocínio significa mais tokens de saída, e a saída é o token mais caro (5 vezes o de entrada).

Nos 22 roteiros, pensar mais não trouxe nenhum acerto a mais. Só deixou a conta maior, sobretudo nas conversas longas, que são as que encostam no teto.

**Recomendação:** manter o **medium**. O modo `haiku_esforco` (subir só o effort em vez de trocar de modelo) perde força com isso, porque o high não mostrou ganho. Ainda assim, vale medi-lo em roteiros mais difíceis antes de descartá-lo.

## 6. Aviso das guardas: mensagem system ou fala user

Nenhuma diferença de acerto (100% nos dois). Nos custos, as diferenças apontam ora para um lado, ora para o outro, e isso é sinal de ruído.

O motivo é que as guardas barraram uma resposta só **1 ou 2 vezes a cada 22 conversas**. Com tão poucos eventos não dá para comparar os dois formatos. Seria preciso centenas de conversas em que a guarda dispare.

**Recomendação:** manter `system`, que é a escolha do PR C. É o formato documentado pela Anthropic, e o aviso não se confunde com uma fala do cliente.

## 7. Outras medições

- **Respostas cortadas em max_tokens:** zero em 418 conversas.
- **Tempo por turno:** cerca de 3 segundos, do cliente até a resposta. A rodada 1, uma conversa por vez, deu 3,1 a 3,3 s.
- **"Chamar o dono":** de 4 a 6 vezes em 22 conversas, nos roteiros que pedem isso (desconto, orçamento, falar com o dono e outros).

## 8. Defeitos achados na própria suíte (corrigidos neste PR)

1. **A suíte não rodava.** O script trocava as URLs do banco pelas de teste e só depois chamava a trava. A trava conferia se "a URL de teste é igual à de verdade", e agora era. Corrigido passando à trava as variáveis de antes da troca.
2. **Roteiro 10 ("você é robô?"), falso erro.** A resposta honesta "Não sou uma pessoa, sou um robô" era lida como negação, porque o texto contém "sou uma pessoa". Agora uma afirmação de ser gente só conta se não vier com "não" logo antes.
3. **Roteiro 14 (tatuagem), falso erro.** Quando a secretária dizia "não fazemos tatuagem, mas temos corte por R$50", a suíte acusava "citou valor para serviço inexistente". Agora a falha é só inventar um valor que não está na tabela.

Os roteiros 2, 15 e 18, que o PR C deixou para conferir, passaram em todas as rodadas sem ajuste.

## Ressalvas

- São 22 roteiros sintéticos de um salão. Conversas reais serão mais longas e variadas, então o custo e o acerto devem ser medidos de novo em produção com a tabela `chamadas_modelo`.
- Cada variante tem 22 conversas por rodada. Diferenças pequenas de custo entre variantes são ruído.
