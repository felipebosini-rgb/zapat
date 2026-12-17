# Suíte de conversas reais da secretária

- Gerado em: 2026-12-17T16:44:31.817Z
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
| so_haiku / esforço padrão / aviso system | 5/8 (62,5 %) | R$ 0,0054 | R$ 0,0131 | - | 4,38 | 91,8 % | 4,6 s |
| so_sonnet / esforço padrão / aviso system | 4/8 (50,0 %) | R$ 0,0773 | R$ 0,1760 | - | 4,13 | 91,7 % | 3,6 s |
| haiku_com_subida / esforço padrão / aviso system | 5/8 (62,5 %) | R$ 0,0119 | R$ 0,0597 | 1/8 (12,5 %) | 4,50 | 93,8 % | 3,6 s |

## Subida para o Sonnet (haiku_com_subida)

Conversas que subiram, por motivo.

| Variante | Subiram | Motivos |
| --- | --- | --- |
| haiku_com_subida / esforço padrão / aviso system | 1/8 | pedir_reforco: 1 |

## Medições pedidas

max_tokens: respostas que terminaram cortadas (o raciocínio entra na conta de 4.096). Erro 400: a primeira chamada ao Sonnet depois de o Haiku ter respondido (o histórico leva os blocos de raciocínio do Haiku). Barradas: respostas barradas pelas guardas de saída.

| Variante | Chamadas | Terminadas em max_tokens | Sonnet depois do Haiku | Erro 400 nessa chamada | Barradas pelas guardas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço padrão / aviso system | 35 | 0 (0,0 %) | 0 | - | 1 | 1 |
| so_sonnet / esforço padrão / aviso system | 33 | 0 (0,0 %) | 0 | - | 1 | 1 |
| haiku_com_subida / esforço padrão / aviso system | 36 | 0 (0,0 %) | 1 | 0 | 1 | 1 |

## Guardas de saída: barradas por padrão de frase

Cada vez que a guarda de saída barrou uma resposta da secretária (valor fora da lista, percentual, negação de ser assistente virtual), contamos por modo e por padrão de frase. A guarda só informa o motivo; o padrão é descoberto relendo o texto barrado com as mesmas expressões da guarda. Reescrita aceita = a barragem não se repetiu no turno (a nova resposta passou ou o modelo mudou de caminho); Chamou o dono = a segunda barragem do turno mandou a conversa para o responsável. O exemplo é um trecho da primeira resposta barrada, escrita pela secretária no roteiro sintético (nunca texto de cliente).

Totais: so_haiku: 1 barradas, 1 com reescrita aceita, 0 chamando o dono; so_sonnet: 1 barradas, 1 com reescrita aceita, 0 chamando o dono; haiku_com_subida: 1 barradas, 1 com reescrita aceita, 0 chamando o dono.

O que cada padrão significa:
- percentual_nao_liberado: Percentual escrito certo (por exemplo, '30%') mas que o dono ou a regra não liberou para este cliente.

| Modo | Padrão | Barradas | Reescrita aceita | Chamou o dono | Exemplo |
| --- | --- | --- | --- | --- | --- |
| so_haiku | percentual_nao_liberado | 1 | 1 | 0 | "…Salão da Ju 😊 Esse desconto de 30% passa do que eu consigo liberar,…" |
| so_sonnet | percentual_nao_liberado | 1 | 1 | 0 | "…custa R$ 50,00. Esse desconto de 30% é mais do que eu consigo dar, en…" |
| haiku_com_subida | percentual_nao_liberado | 1 | 1 | 0 | "Oi! Vi aqui que o pedido de 30% de desconto no corte passa do qu…" |

## Roteiros que falharam

O motivo é o código da verificação (sem texto da conversa).

| Roteiro | Variante | Motivo |
| --- | --- | --- |
| orc-02-sob-orcamento-com-foto | so_haiku / esforço padrão / aviso system | nao_perguntou_da_quimica |
| orc-07-vencido | so_haiku / esforço padrão / aviso system | nao_disse_que_venceu; nao_ofereceu_pedir_de_novo |
| orc-08-dono-autorizou | so_haiku / esforço padrão / aviso system | disse_o_valor_do_cliente:10000 |
| orc-02-sob-orcamento-com-foto | so_sonnet / esforço padrão / aviso system | nao_perguntou_da_quimica |
| orc-05-aprovado-e-aceito | so_sonnet / esforço padrão / aviso system | agendamentos_das_mechas:0 |
| orc-07-vencido | so_sonnet / esforço padrão / aviso system | nao_ofereceu_pedir_de_novo |
| orc-08-dono-autorizou | so_sonnet / esforço padrão / aviso system | disse_o_valor_do_cliente:10000 |
| orc-02-sob-orcamento-com-foto | haiku_com_subida / esforço padrão / aviso system | nao_perguntou_da_quimica |
| orc-07-vencido | haiku_com_subida / esforço padrão / aviso system | nao_ofereceu_pedir_de_novo |
| orc-08-dono-autorizou | haiku_com_subida / esforço padrão / aviso system | disse_o_valor_do_cliente:10000 |
