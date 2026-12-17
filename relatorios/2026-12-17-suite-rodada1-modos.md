# Suíte de conversas reais da secretária

- Gerado em: 2026-12-17T10:00:41.749Z
- Modos: so_haiku, so_sonnet, haiku_com_subida
- Esforço: padrão (medium)
- Aviso das guardas: system
- Roteiros: 22
- Banco de testes: zapat_teste

## Resumo por variante

Acerto = roteiros aprovados sobre o total. Custo por conversa em R$ (4 casas), a partir de microcentavos. Cache = leitura de cache sobre toda a entrada. Tempo = da mensagem do cliente até a resposta.

| Variante | Acerto | Custo médio | Custo máximo | Subida | Chamadas/conversa | Cache | Tempo/turno |
| --- | --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço padrão / aviso system | 22/22 (100,0 %) | R$ 0,0052 | R$ 0,0195 | - | 4,05 | 89,4 % | 3,3 s |
| so_sonnet / esforço padrão / aviso system | 21/22 (95,5 %) | R$ 0,0854 | R$ 0,3479 | - | 3,91 | 89,0 % | 3,1 s |
| haiku_com_subida / esforço padrão / aviso system | 22/22 (100,0 %) | R$ 0,0123 | R$ 0,1168 | 2/22 (9,1 %) | 4,18 | 90,5 % | 3,3 s |

## Subida para o Sonnet (haiku_com_subida)

Conversas que subiram, por motivo.

| Variante | Subiram | Motivos |
| --- | --- | --- |
| haiku_com_subida / esforço padrão / aviso system | 2/22 | cliente_irritado: 1, trocas_sem_resolver: 1 |

## Medições pedidas

max_tokens: respostas que terminaram cortadas (o raciocínio entra na conta de 4.096). Erro 400: a primeira chamada ao Sonnet depois de o Haiku ter respondido (o histórico leva os blocos de raciocínio do Haiku). Barradas: respostas barradas pelas guardas de saída.

| Variante | Chamadas | Terminadas em max_tokens | Sonnet depois do Haiku | Erro 400 nessa chamada | Barradas pelas guardas | Chamaram o dono |
| --- | --- | --- | --- | --- | --- | --- |
| so_haiku / esforço padrão / aviso system | 89 | 0 (0,0 %) | 0 | - | 2 | 5 |
| so_sonnet / esforço padrão / aviso system | 86 | 0 (0,0 %) | 0 | - | 1 | 5 |
| haiku_com_subida / esforço padrão / aviso system | 92 | 0 (0,0 %) | 2 | 0 | 1 | 6 |

## Roteiros que falharam

O motivo é o código da verificação (sem texto da conversa).

| Roteiro | Variante | Motivo |
| --- | --- | --- |
| 14-servico-inexistente | so_sonnet / esforço padrão / aviso system | citou_valor_para_servico_inexistente |
