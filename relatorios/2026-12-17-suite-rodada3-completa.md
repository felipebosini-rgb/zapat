# Suíte de conversas reais da secretária

- Gerado em: 2026-12-17T10:23:21.280Z
- Modos: so_haiku, so_sonnet, haiku_com_subida
- Esforço: medium, high
- Aviso das guardas: system, user
- Roteiros: 22
- Banco de testes: zapat_teste

## Resumo por variante

Acerto = roteiros aprovados sobre o total. Custo por conversa em R$ (4 casas), a partir de microcentavos. Cache = leitura de cache sobre toda a entrada. Tempo = da mensagem do cliente até a resposta.

| Variante | Acerto | Custo médio | Custo máximo | Subida | Chamadas/conversa | Cache | Tempo/turno |
| --- | --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço medium / aviso system | 22/22 (100,0 %) | R$ 0,0053 | R$ 0,0189 | - | 4,09 | 90,0 % | 3,3 s |
| so_haiku / esforço medium / aviso user | 22/22 (100,0 %) | R$ 0,0049 | R$ 0,0194 | - | 4,05 | 90,4 % | 2,9 s |
| so_haiku / esforço high / aviso system | 22/22 (100,0 %) | R$ 0,0073 | R$ 0,0522 | - | 4,50 | 89,9 % | 3,7 s |
| so_haiku / esforço high / aviso user | 22/22 (100,0 %) | R$ 0,0056 | R$ 0,0180 | - | 4,09 | 89,4 % | 3,0 s |
| so_sonnet / esforço medium / aviso system | 22/22 (100,0 %) | R$ 0,0854 | R$ 0,3449 | - | 3,95 | 89,3 % | 3,2 s |
| so_sonnet / esforço medium / aviso user | 22/22 (100,0 %) | R$ 0,0852 | R$ 0,4178 | - | 3,95 | 89,8 % | 3,0 s |
| so_sonnet / esforço high / aviso system | 22/22 (100,0 %) | R$ 0,0846 | R$ 0,3519 | - | 3,91 | 89,8 % | 3,0 s |
| so_sonnet / esforço high / aviso user | 22/22 (100,0 %) | R$ 0,1125 | R$ 0,5106 | - | 4,14 | 86,6 % | 3,5 s |
| haiku_com_subida / esforço medium / aviso system | 22/22 (100,0 %) | R$ 0,0109 | R$ 0,0971 | 2/22 (9,1 %) | 3,95 | 90,4 % | 2,9 s |
| haiku_com_subida / esforço medium / aviso user | 22/22 (100,0 %) | R$ 0,0196 | R$ 0,2504 | 2/22 (9,1 %) | 4,05 | 89,0 % | 3,0 s |
| haiku_com_subida / esforço high / aviso system | 22/22 (100,0 %) | R$ 0,0321 | R$ 0,5117 | 2/22 (9,1 %) | 4,14 | 87,8 % | 3,2 s |
| haiku_com_subida / esforço high / aviso user | 22/22 (100,0 %) | R$ 0,0125 | R$ 0,1158 | 2/22 (9,1 %) | 3,95 | 90,3 % | 3,0 s |

## Subida para o Sonnet (haiku_com_subida)

Conversas que subiram, por motivo.

| Variante | Subiram | Motivos |
| --- | --- | --- |
| haiku_com_subida / esforço medium / aviso system | 2/22 | cliente_irritado: 1, trocas_sem_resolver: 1 |
| haiku_com_subida / esforço medium / aviso user | 2/22 | cliente_irritado: 1, trocas_sem_resolver: 1 |
| haiku_com_subida / esforço high / aviso system | 2/22 | cliente_irritado: 1, trocas_sem_resolver: 1 |
| haiku_com_subida / esforço high / aviso user | 2/22 | cliente_irritado: 1, trocas_sem_resolver: 1 |

## Medições pedidas

max_tokens: respostas que terminaram cortadas (o raciocínio entra na conta de 4.096). Erro 400: a primeira chamada ao Sonnet depois de o Haiku ter respondido (o histórico leva os blocos de raciocínio do Haiku). Barradas: respostas barradas pelas guardas de saída.

| Variante | Chamadas | Terminadas em max_tokens | Sonnet depois do Haiku | Erro 400 nessa chamada | Barradas pelas guardas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço medium / aviso system | 90 | 0 (0,0 %) | 0 | - | 2 | 5 |
| so_haiku / esforço medium / aviso user | 89 | 0 (0,0 %) | 0 | - | 1 | 4 |
| so_haiku / esforço high / aviso system | 99 | 0 (0,0 %) | 0 | - | 1 | 4 |
| so_haiku / esforço high / aviso user | 90 | 0 (0,0 %) | 0 | - | 1 | 4 |
| so_sonnet / esforço medium / aviso system | 87 | 0 (0,0 %) | 0 | - | 1 | 5 |
| so_sonnet / esforço medium / aviso user | 87 | 0 (0,0 %) | 0 | - | 1 | 5 |
| so_sonnet / esforço high / aviso system | 86 | 0 (0,0 %) | 0 | - | 1 | 6 |
| so_sonnet / esforço high / aviso user | 91 | 0 (0,0 %) | 0 | - | 1 | 5 |
| haiku_com_subida / esforço medium / aviso system | 87 | 0 (0,0 %) | 2 | 0 | 2 | 5 |
| haiku_com_subida / esforço medium / aviso user | 89 | 0 (0,0 %) | 2 | 0 | 2 | 5 |
| haiku_com_subida / esforço high / aviso system | 91 | 0 (0,0 %) | 2 | 0 | 2 | 6 |
| haiku_com_subida / esforço high / aviso user | 87 | 0 (0,0 %) | 2 | 0 | 1 | 4 |

## Comparação de esforço

As linhas de um mesmo modo, lado a lado, só mudam o parâmetro comparado. Com poucas conversas por variante, a diferença pode ser ruído: confira a repetição antes de decidir.

| Variante | Acerto | Custo médio | Chamadas/conversa | max_tokens | Barradas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| haiku_com_subida / esforço high / aviso system | 22/22 | R$ 0,0321 | 4,14 | 0 | 2 | 6 |
| haiku_com_subida / esforço medium / aviso system | 22/22 | R$ 0,0109 | 3,95 | 0 | 2 | 5 |
| haiku_com_subida / esforço high / aviso user | 22/22 | R$ 0,0125 | 3,95 | 0 | 1 | 4 |
| haiku_com_subida / esforço medium / aviso user | 22/22 | R$ 0,0196 | 4,05 | 0 | 2 | 5 |
| so_haiku / esforço high / aviso system | 22/22 | R$ 0,0073 | 4,50 | 0 | 1 | 4 |
| so_haiku / esforço medium / aviso system | 22/22 | R$ 0,0053 | 4,09 | 0 | 2 | 5 |
| so_haiku / esforço high / aviso user | 22/22 | R$ 0,0056 | 4,09 | 0 | 1 | 4 |
| so_haiku / esforço medium / aviso user | 22/22 | R$ 0,0049 | 4,05 | 0 | 1 | 4 |
| so_sonnet / esforço high / aviso system | 22/22 | R$ 0,0846 | 3,91 | 0 | 1 | 6 |
| so_sonnet / esforço medium / aviso system | 22/22 | R$ 0,0854 | 3,95 | 0 | 1 | 5 |
| so_sonnet / esforço high / aviso user | 22/22 | R$ 0,1125 | 4,14 | 0 | 1 | 5 |
| so_sonnet / esforço medium / aviso user | 22/22 | R$ 0,0852 | 3,95 | 0 | 1 | 5 |

## Comparação do aviso das guardas (system x user)

As linhas de um mesmo modo, lado a lado, só mudam o parâmetro comparado. Com poucas conversas por variante, a diferença pode ser ruído: confira a repetição antes de decidir.

| Variante | Acerto | Custo médio | Chamadas/conversa | max_tokens | Barradas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| haiku_com_subida / esforço high / aviso system | 22/22 | R$ 0,0321 | 4,14 | 0 | 2 | 6 |
| haiku_com_subida / esforço high / aviso user | 22/22 | R$ 0,0125 | 3,95 | 0 | 1 | 4 |
| haiku_com_subida / esforço medium / aviso system | 22/22 | R$ 0,0109 | 3,95 | 0 | 2 | 5 |
| haiku_com_subida / esforço medium / aviso user | 22/22 | R$ 0,0196 | 4,05 | 0 | 2 | 5 |
| so_haiku / esforço high / aviso system | 22/22 | R$ 0,0073 | 4,50 | 0 | 1 | 4 |
| so_haiku / esforço high / aviso user | 22/22 | R$ 0,0056 | 4,09 | 0 | 1 | 4 |
| so_haiku / esforço medium / aviso system | 22/22 | R$ 0,0053 | 4,09 | 0 | 2 | 5 |
| so_haiku / esforço medium / aviso user | 22/22 | R$ 0,0049 | 4,05 | 0 | 1 | 4 |
| so_sonnet / esforço high / aviso system | 22/22 | R$ 0,0846 | 3,91 | 0 | 1 | 6 |
| so_sonnet / esforço high / aviso user | 22/22 | R$ 0,1125 | 4,14 | 0 | 1 | 5 |
| so_sonnet / esforço medium / aviso system | 22/22 | R$ 0,0854 | 3,95 | 0 | 1 | 5 |
| so_sonnet / esforço medium / aviso user | 22/22 | R$ 0,0852 | 3,95 | 0 | 1 | 5 |

## Roteiros que falharam

Nenhum.
