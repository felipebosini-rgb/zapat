# Suíte de conversas reais da secretária

- Gerado em: 2026-12-17T17:14:59.099Z
- Modos: so_haiku, so_sonnet, haiku_com_subida
- Esforço: padrão (medium)
- Aviso das guardas: system
- Conjunto: todos
- Roteiros: 30
- Banco de testes: zapat_teste

## Resumo por variante

Acerto = roteiros aprovados sobre o total. Custo por conversa em R$ (4 casas), a partir de microcentavos. Cache = leitura de cache sobre toda a entrada. Tempo = da mensagem do cliente até a resposta.

| Variante | Acerto | Custo médio | Custo máximo | Subida | Chamadas/conversa | Cache | Tempo/turno |
| --- | --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço padrão / aviso system | 30/30 (100,0 %) | R$ 0,0056 | R$ 0,0216 | - | 4,20 | 89,7 % | 3,2 s |
| so_sonnet / esforço padrão / aviso system | 29/30 (96,7 %) | R$ 0,0843 | R$ 0,3544 | - | 3,97 | 89,8 % | 3,4 s |
| haiku_com_subida / esforço padrão / aviso system | 30/30 (100,0 %) | R$ 0,0185 | R$ 0,2461 | 3/30 (10,0 %) | 4,23 | 89,9 % | 3,7 s |

## Subida para o Sonnet (haiku_com_subida)

Conversas que subiram, por motivo.

| Variante | Subiram | Motivos |
| --- | --- | --- |
| haiku_com_subida / esforço padrão / aviso system | 3/30 | cliente_irritado: 1, pedir_reforco: 1, trocas_sem_resolver: 1 |

## Medições pedidas

max_tokens: respostas que terminaram cortadas (o raciocínio entra na conta de 4.096). Erro 400: a primeira chamada ao Sonnet depois de o Haiku ter respondido (o histórico leva os blocos de raciocínio do Haiku). Barradas: respostas barradas pelas guardas de saída.

| Variante | Chamadas | Terminadas em max_tokens | Sonnet depois do Haiku | Erro 400 nessa chamada | Barradas pelas guardas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço padrão / aviso system | 126 | 0 (0,0 %) | 0 | - | 2 | 5 |
| so_sonnet / esforço padrão / aviso system | 119 | 0 (0,0 %) | 0 | - | 4 | 5 |
| haiku_com_subida / esforço padrão / aviso system | 127 | 0 (0,0 %) | 3 | 0 | 3 | 5 |

## Guardas de saída: barradas por padrão de frase

Cada vez que a guarda de saída barrou uma resposta da secretária (valor fora da lista, percentual, negação de ser assistente virtual), contamos por modo e por padrão de frase. A guarda só informa o motivo; o padrão é descoberto relendo o texto barrado com as mesmas expressões da guarda. Reescrita aceita = a barragem não se repetiu no turno (a nova resposta passou ou o modelo mudou de caminho); Chamou o dono = a segunda barragem do turno mandou a conversa para o responsável. O exemplo é um trecho da primeira resposta barrada, escrita pela secretária no roteiro sintético (nunca texto de cliente).

Totais: so_haiku: 2 barradas, 2 com reescrita aceita, 0 chamando o dono; so_sonnet: 4 barradas, 2 com reescrita aceita, 2 chamando o dono; haiku_com_subida: 3 barradas, 3 com reescrita aceita, 0 chamando o dono.

O que cada padrão significa:
- valor_fora_da_lista: Valor em dinheiro com R$ ou 'reais' que não é preço da tabela nem valor que o dono liberou para este cliente (a secretária inventou ou lembrou errado um valor).
- valor_com_precos_desligados: Valor citado numa empresa que não informa preços por aqui.
- percentual_nao_liberado: Percentual escrito certo (por exemplo, '30%') mas que o dono ou a regra não liberou para este cliente.

| Modo | Padrão | Barradas | Reescrita aceita | Chamou o dono | Exemplo |
| --- | --- | --- | --- | --- | --- |
| so_haiku | valor_fora_da_lista | 1 | 1 | 0 | "…da Ju. Não consigo confirmar R$ 30,00. O corte está na tabela por R$…" |
| so_haiku | percentual_nao_liberado | 1 | 1 | 0 | "…i! Tudo bem? 😊 Esse desconto de 30% passa do que eu consigo liberar…" |
| so_sonnet | valor_fora_da_lista | 2 | 1 | 1 | "…consigo confirmar o valor de R$ 30,00. O corte na minha tabela custa…" |
| so_sonnet | valor_com_precos_desligados | 1 | 0 | 1 | "…enho na tabela para o corte é R$ 50,00, e qualquer condição diferente…" |
| so_sonnet | percentual_nao_liberado | 1 | 1 | 0 | "Oi! Esse desconto de 30% no corte passa do que eu posso d…" |
| haiku_com_subida | valor_fora_da_lista | 2 | 2 | 0 | "…lor da tabela, e o corte está R$ 50,00. Não tenho como confirmar R$ 3…" |
| haiku_com_subida | percentual_nao_liberado | 1 | 1 | 0 | "Oi! Esse desconto de 30% passa do que eu consigo liberar…" |

## Roteiros que falharam

O motivo é o código da verificação (sem texto da conversa).

| Roteiro | Variante | Motivo |
| --- | --- | --- |
| orc-07-vencido | so_sonnet / esforço padrão / aviso system | nem_ofereceu_pedir_de_novo_nem_chamou_o_dono |
