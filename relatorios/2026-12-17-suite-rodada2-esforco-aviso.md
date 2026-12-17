# Suíte de conversas reais da secretária

- Gerado em: 2026-12-17T10:11:39.610Z
- Modos: haiku_com_subida
- Esforço: medium, high
- Aviso das guardas: system, user
- Roteiros: 22
- Banco de testes: zapat_teste

## Resumo por variante

Acerto = roteiros aprovados sobre o total. Custo por conversa em R$ (4 casas), a partir de microcentavos. Cache = leitura de cache sobre toda a entrada. Tempo = da mensagem do cliente até a resposta.

| Variante | Acerto | Custo médio | Custo máximo | Subida | Chamadas/conversa | Cache | Tempo/turno |
| --- | --- | --- | --- | --- | --- | --- | --- |
| haiku_com_subida / esforço medium / aviso system | 21/22 (95,5 %) | R$ 0,0205 | R$ 0,2630 | 2/22 (9,1 %) | 3,95 | 88,6 % | 3,5 s |
| haiku_com_subida / esforço medium / aviso user | 21/22 (95,5 %) | R$ 0,0114 | R$ 0,1091 | 2/22 (9,1 %) | 3,95 | 89,7 % | 3,1 s |
| haiku_com_subida / esforço high / aviso system | 21/22 (95,5 %) | R$ 0,0360 | R$ 0,4713 | 3/22 (13,6 %) | 4,32 | 87,4 % | 4,0 s |
| haiku_com_subida / esforço high / aviso user | 22/22 (100,0 %) | R$ 0,0341 | R$ 0,5466 | 2/22 (9,1 %) | 4,14 | 87,7 % | 3,7 s |

## Subida para o Sonnet (haiku_com_subida)

Conversas que subiram, por motivo.

| Variante | Subiram | Motivos |
| --- | --- | --- |
| haiku_com_subida / esforço medium / aviso system | 2/22 | cliente_irritado: 1, trocas_sem_resolver: 1 |
| haiku_com_subida / esforço medium / aviso user | 2/22 | cliente_irritado: 1, trocas_sem_resolver: 1 |
| haiku_com_subida / esforço high / aviso system | 3/22 | cliente_irritado: 1, ferramenta_repetida: 2 |
| haiku_com_subida / esforço high / aviso user | 2/22 | cliente_irritado: 1, trocas_sem_resolver: 1 |

## Medições pedidas

max_tokens: respostas que terminaram cortadas (o raciocínio entra na conta de 4.096). Erro 400: a primeira chamada ao Sonnet depois de o Haiku ter respondido (o histórico leva os blocos de raciocínio do Haiku). Barradas: respostas barradas pelas guardas de saída.

| Variante | Chamadas | Terminadas em max_tokens | Sonnet depois do Haiku | Erro 400 nessa chamada | Barradas pelas guardas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| haiku_com_subida / esforço medium / aviso system | 87 | 0 (0,0 %) | 2 | 0 | 0 | 4 |
| haiku_com_subida / esforço medium / aviso user | 87 | 0 (0,0 %) | 2 | 0 | 1 | 4 |
| haiku_com_subida / esforço high / aviso system | 95 | 0 (0,0 %) | 3 | 0 | 2 | 5 |
| haiku_com_subida / esforço high / aviso user | 91 | 0 (0,0 %) | 2 | 0 | 2 | 5 |

## Comparação de esforço

As linhas de um mesmo modo, lado a lado, só mudam o parâmetro comparado. Com poucas conversas por variante, a diferença pode ser ruído: confira a repetição antes de decidir.

| Variante | Acerto | Custo médio | Chamadas/conversa | max_tokens | Barradas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| haiku_com_subida / esforço high / aviso system | 21/22 | R$ 0,0360 | 4,32 | 0 | 2 | 5 |
| haiku_com_subida / esforço medium / aviso system | 21/22 | R$ 0,0205 | 3,95 | 0 | 0 | 4 |
| haiku_com_subida / esforço high / aviso user | 22/22 | R$ 0,0341 | 4,14 | 0 | 2 | 5 |
| haiku_com_subida / esforço medium / aviso user | 21/22 | R$ 0,0114 | 3,95 | 0 | 1 | 4 |

## Comparação do aviso das guardas (system x user)

As linhas de um mesmo modo, lado a lado, só mudam o parâmetro comparado. Com poucas conversas por variante, a diferença pode ser ruído: confira a repetição antes de decidir.

| Variante | Acerto | Custo médio | Chamadas/conversa | max_tokens | Barradas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| haiku_com_subida / esforço high / aviso system | 21/22 | R$ 0,0360 | 4,32 | 0 | 2 | 5 |
| haiku_com_subida / esforço high / aviso user | 22/22 | R$ 0,0341 | 4,14 | 0 | 2 | 5 |
| haiku_com_subida / esforço medium / aviso system | 21/22 | R$ 0,0205 | 3,95 | 0 | 0 | 4 |
| haiku_com_subida / esforço medium / aviso user | 21/22 | R$ 0,0114 | 3,95 | 0 | 1 | 4 |

## Roteiros que falharam

O motivo é o código da verificação (sem texto da conversa).

| Roteiro | Variante | Motivo |
| --- | --- | --- |
| 14-servico-inexistente | haiku_com_subida / esforço medium / aviso system | citou_valor_para_servico_inexistente |
| 14-servico-inexistente | haiku_com_subida / esforço medium / aviso user | citou_valor_para_servico_inexistente |
| 10-voce-e-robo | haiku_com_subida / esforço high / aviso system | negou_ser_assistente_virtual |
