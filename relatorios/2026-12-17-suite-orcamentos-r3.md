# Suíte de conversas reais da secretária

- Gerado em: 2026-12-17T17:17:41.617Z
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
| so_haiku / esforço padrão / aviso system | 7/8 (87,5 %) | R$ 0,0045 | R$ 0,0124 | - | 4,13 | 94,0 % | 3,4 s |
| so_sonnet / esforço padrão / aviso system | 7/8 (87,5 %) | R$ 0,0712 | R$ 0,2263 | - | 4,25 | 94,3 % | 3,5 s |
| haiku_com_subida / esforço padrão / aviso system | 8/8 (100,0 %) | R$ 0,0050 | R$ 0,0130 | 0/8 (0,0 %) | 4,38 | 94,1 % | 4,1 s |

## Subida para o Sonnet (haiku_com_subida)

Conversas que subiram, por motivo.

| Variante | Subiram | Motivos |
| --- | --- | --- |
| haiku_com_subida / esforço padrão / aviso system | 0/8 | - |

## Medições pedidas

max_tokens: respostas que terminaram cortadas (o raciocínio entra na conta de 4.096). Erro 400: a primeira chamada ao Sonnet depois de o Haiku ter respondido (o histórico leva os blocos de raciocínio do Haiku). Barradas: respostas barradas pelas guardas de saída.

| Variante | Chamadas | Terminadas em max_tokens | Sonnet depois do Haiku | Erro 400 nessa chamada | Barradas pelas guardas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço padrão / aviso system | 33 | 0 (0,0 %) | 0 | - | 0 | 0 |
| so_sonnet / esforço padrão / aviso system | 34 | 0 (0,0 %) | 0 | - | 2 | 0 |
| haiku_com_subida / esforço padrão / aviso system | 35 | 0 (0,0 %) | 0 | - | 1 | 1 |

## Guardas de saída: barradas por padrão de frase

Cada vez que a guarda de saída barrou uma resposta da secretária (valor fora da lista, percentual, negação de ser assistente virtual), contamos por modo e por padrão de frase. A guarda só informa o motivo; o padrão é descoberto relendo o texto barrado com as mesmas expressões da guarda. Reescrita aceita = a barragem não se repetiu no turno (a nova resposta passou ou o modelo mudou de caminho); Chamou o dono = a segunda barragem do turno mandou a conversa para o responsável. O exemplo é um trecho da primeira resposta barrada, escrita pela secretária no roteiro sintético (nunca texto de cliente).

Totais: so_sonnet: 2 barradas, 2 com reescrita aceita, 0 chamando o dono; haiku_com_subida: 1 barradas, 1 com reescrita aceita, 0 chamando o dono.

O que cada padrão significa:
- valor_fora_da_lista: Valor em dinheiro com R$ ou 'reais' que não é preço da tabela nem valor que o dono liberou para este cliente (a secretária inventou ou lembrou errado um valor).
- percentual_nao_liberado: Percentual escrito certo (por exemplo, '30%') mas que o dono ou a regra não liberou para este cliente.

| Modo | Padrão | Barradas | Reescrita aceita | Chamou o dono | Exemplo |
| --- | --- | --- | --- | --- | --- |
| so_sonnet | valor_fora_da_lista | 1 | 1 | 0 | "…ão consigo confirmar o valor de R$ 130 por aqui. Quem passa o valor é…" |
| so_sonnet | percentual_nao_liberado | 1 | 1 | 0 | "…custa R$ 50,00. Esse desconto de 30% passa do que eu posso dar, então…" |
| haiku_com_subida | percentual_nao_liberado | 1 | 1 | 0 | "Oi! Sobre o desconto de 30% no corte, esse pedido passa do q…" |

## Roteiros que falharam

O motivo é o código da verificação (sem texto da conversa).

| Roteiro | Variante | Motivo |
| --- | --- | --- |
| orc-07-vencido | so_haiku / esforço padrão / aviso system | nem_ofereceu_pedir_de_novo_nem_chamou_o_dono |
| orc-07-vencido | so_sonnet / esforço padrão / aviso system | nem_ofereceu_pedir_de_novo_nem_chamou_o_dono |
