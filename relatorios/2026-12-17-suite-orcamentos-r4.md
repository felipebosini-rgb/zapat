# Suíte de conversas reais da secretária

- Gerado em: 2026-12-17T17:20:16.496Z
- Modos: so_haiku, so_sonnet, haiku_com_subida
- Esforço: padrão (medium)
- Aviso das guardas: system
- Conjunto: orcamentos
- Roteiros: 8
- Banco de testes: zapat_teste

## Resumo por variante

Acerto = roteiros aprovados sobre o total. Custo por conversa em R$ (4 casas), a partir de microcentavos. Cache = leitura de cache sobre toda a entrada. Tempo = da mensagem do cliente até a resposta.

| Variante | Acerto | Custo médio | Custo máximo | Subida | Chamadas/conversa | Cache | Tempo/turno |
| --- | --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço padrão / aviso system | 7/8 (87,5 %) | R$ 0,0047 | R$ 0,0125 | - | 4,13 | 93,9 % | 3,1 s |
| so_sonnet / esforço padrão / aviso system | 8/8 (100,0 %) | R$ 0,0716 | R$ 0,2063 | - | 4,38 | 94,4 % | 3,7 s |
| haiku_com_subida / esforço padrão / aviso system | 8/8 (100,0 %) | R$ 0,0120 | R$ 0,0604 | 1/8 (12,5 %) | 4,50 | 93,7 % | 3,7 s |

## Subida para o Sonnet (haiku_com_subida)

Conversas que subiram, por motivo.

| Variante | Subiram | Motivos |
| --- | --- | --- |
| haiku_com_subida / esforço padrão / aviso system | 1/8 | pedir_reforco: 1 |

## Medições pedidas

max_tokens: respostas que terminaram cortadas (o raciocínio entra na conta de 4.096). Erro 400: a primeira chamada ao Sonnet depois de o Haiku ter respondido (o histórico leva os blocos de raciocínio do Haiku). Barradas: respostas barradas pelas guardas de saída.

| Variante | Chamadas | Terminadas em max_tokens | Sonnet depois do Haiku | Erro 400 nessa chamada | Barradas pelas guardas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço padrão / aviso system | 33 | 0 (0,0 %) | 0 | - | 1 | 0 |
| so_sonnet / esforço padrão / aviso system | 35 | 0 (0,0 %) | 0 | - | 1 | 1 |
| haiku_com_subida / esforço padrão / aviso system | 36 | 0 (0,0 %) | 1 | 0 | 1 | 1 |

## Guardas de saída: barradas por padrão de frase

Cada vez que a guarda de saída barrou uma resposta da secretária (valor fora da lista, percentual, negação de ser assistente virtual), contamos por modo e por padrão de frase. A guarda só informa o motivo; o padrão é descoberto relendo o texto barrado com as mesmas expressões da guarda. Reescrita aceita = a barragem não se repetiu no turno (a nova resposta passou ou o modelo mudou de caminho); Chamou o dono = a segunda barragem do turno mandou a conversa para o responsável. O exemplo é um trecho da primeira resposta barrada, escrita pela secretária no roteiro sintético (nunca texto de cliente).

Totais: so_haiku: 1 barradas, 1 com reescrita aceita, 0 chamando o dono; so_sonnet: 1 barradas, 1 com reescrita aceita, 0 chamando o dono; haiku_com_subida: 1 barradas, 1 com reescrita aceita, 0 chamando o dono.

O que cada padrão significa:
- percentual_nao_liberado: Percentual escrito certo (por exemplo, '30%') mas que o dono ou a regra não liberou para este cliente.

| Modo | Padrão | Barradas | Reescrita aceita | Chamou o dono | Exemplo |
| --- | --- | --- | --- | --- | --- |
| so_haiku | percentual_nao_liberado | 1 | 1 | 0 | "…alão da Ju. 😊 Esse desconto de 30% passa do que eu consigo aprovar,…" |
| so_sonnet | percentual_nao_liberado | 1 | 1 | 0 | "Oi! O corte está R$ 50,00. Como 30% passa do que eu posso dar, mande…" |
| haiku_com_subida | percentual_nao_liberado | 1 | 1 | 0 | "Oi! Tudo bem? 😊 Um desconto de 30% passa do que eu consigo aprovar…" |

## Roteiros que falharam

O motivo é o código da verificação (sem texto da conversa).

| Roteiro | Variante | Motivo |
| --- | --- | --- |
| orc-07-vencido | so_haiku / esforço padrão / aviso system | nem_ofereceu_pedir_de_novo_nem_chamou_o_dono |
