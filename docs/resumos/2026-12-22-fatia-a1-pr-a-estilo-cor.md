# Resumo: fatia A1, PR A (base do tema de estilo e cor), 22/12/2026

PR #36 (`felipebosini-rgb/zapat`), commits `ba252e6`, `5c2f63d`, `a322301`, `5d22ff0`. Plano: `planos/personalizacao-estilo-cor-plano-tecnico.md` (aprovado em 22/12, 9:03). Briefing: não houve briefing separado do programador; a thread implementou direto a partir do plano técnico.

## Feito
- Tokens de função `--marca*` e `--cab-*` no lugar de `--ax-petroleo`, `--ax-claro` e `--ax-campo` em `moldura.css` e `painel.css`. Sem cor de hex fora da impressão. Teste de guarda.
- Estilo Delicado (`[data-estilo="delicado"]`) e Cormorant Garamond 500 e 600 (latim, OFL-1.1) em `estatico/fontes/`.
- Derivação da paleta (`src/dominio/aparencia.ts`): contraste 4,5, cor clara ou média escurecida e marcada como `ajustada`. Tabela do plano, degenerados e propriedade em amostra (4.093 cores mais 5 piores casos).
- Folha `GET /tema/v1/<rrggbb>.css`: pública, sem banco, cache imutável, 404 idêntico ao do sistema para qualquer outra entrada.
- Migração `20270101000001_aparencia`: `empresas.estilo` e `empresas.cor_principal`, com CHECK e `GRANT UPDATE` por coluna. Auditoria pega as colunas sozinha.
- `src/db/aparencia.ts`: `lerTema`, `salvarTema`, `temaDaEmpresa`.
- Molduras com `tema` obrigatório (tsc acusa quem esquecer). Painel usa o tema da sessão; página pública e de marcar, o da empresa do código; entrada, erros e 404, o padrão.

## Decisões sem cartão (Ruling)
- **Ruling:** `.ax-resultado-rotulo`, `.ax-resultado .ax-linha>:first-child` e a nota e o `p` de `.ax-cartao.escuro` usam `--marca-sobre-suave` (no padrão `#c9d6d6`, antes `#e3ecec`) — motivo: é a única letra clara que a derivação garante com 4,5 sobre qualquer marca — custo se eu estiver errado: quem usar essas classes vê um tom mais escuro no padrão; a revisão diz que nenhuma tela as usa.
- **Ruling:** leitura do tema na guarda `exigirSessao`, não sob demanda — motivo: páginas síncronas e `temaDaRequisicao` falha fechado — custo: uma leitura por PK a mais por rota de painel.
- **Ruling:** tema da rota pública lido por `db/aparencia.ts`, não por `guardas.ts` — motivo: `link-fronteira.test.ts` — custo: nenhum.
- **Ruling:** valor inválido no banco vira padrão sem `log.warn` — motivo: o CHECK impede o caso, e não há logger na camada de banco — custo: nenhum hoje.

## Desvios do plano
- Dois testes de catálogo (`agenda-banco`, `secretaria-banco`) ganharam `cor_principal` e `estilo` na lista de colunas. `web-html.test.ts` ganhou `tema`.
- `--cab-fio` agora é usado (sombra interna, transparente no Firme).

## Limites conhecidos
- Letra (`--marca-sobre`) sobre `--marca-realce` não tem 4,5 garantido (mínimo ~3,6). Só `.ax-botao.vazado:hover`, que nenhuma tela usa.
- Três mutantes de `≥`/`>` e `<`/`<=` contra 4,5 sobrevivem e são equivalentes: nenhuma cor hex dá contraste exatamente 4,5 (varredura de 16,7 milhões de cores).

## Verificação
- CI do `5d22ff0`: verde (`verificar`, sucesso).
- Suíte local no `ba252e6`: 161 arquivos, 4.707 testes, verde (603 s). Depois: correções de CSS e testes, rodadas por arquivo (189 testes de web, tema e fronteira).
- Lint e typecheck limpos.

## Fica para a PR B
Tela "Aparência", prévia, nome do negócio no cabeçalho, capturas (incluindo amarelo, para a letra escura), e documentação em `premissas.md` (R21 e seção 4) e `decisoes.md`. Não liberar nenhuma cor a empresa antes da PR B.

## Fatos novos
Registrados em `docs/fatos-da-base.md`: catálogo de colunas de `empresas`, fronteira do link por grafo de imports, mutante de `≥` contra 4,5, tempo da suíte completa.
