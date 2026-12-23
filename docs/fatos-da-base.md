# Fatos da base

Armadilhas já medidas neste repositório, com origem e data. Só entra o que foi visto acontecer; suposição e regra ficam em `premissas.md`. As armadilhas de row-level security e PostgreSQL estão em [banco.md, seção "Armadilhas"](banco.md#armadilhas) e não se repetem aqui.

## Banco e desempenho

- **JIT desligado no pool do app.** As funções de tabela têm custo estimado alto e o JIT custava ~600 ms numa consulta de ~6 ms. Por isso `src/db/pool.ts` abre toda conexão com `-c jit=off`. Origem: fatia 1.3b, 16/12/2026; medida registrada no comentário do pool.
- **Número de migração colide entre fatias feitas em paralelo.** Duas fatias criaram a mesma data de migração; a do pedido do financeiro foi renumerada para `20261227000001`. Antes de criar migração, olhar a última em `db/migracoes/` na `main` atualizada, e lembrar que o branch `modulo-funcionarios` precisa renumerar a dele para depois da última da `main`. Origem: fatias 2.1a e 2.5b-1, 17/12/2026.
- **Teste de impasse com pares de transações não basta.** A mudança por mensagem travava a empresa antes do serviço e só dava `40P01` com três operações juntas (19 em 250 rodadas); os testes de duas passavam. Gravar o mesmo valor não gera linha de auditoria nem toca a linha da empresa (a FK da auditoria), e sem isso a carga não forma o impasse: a carga misturada (MP-K8) só acusa se muda valor a cada rodada (descrição e desconto máximo do serviço). Com essa mudança, o esquema antigo dá `40P01` em 4 de 4 execuções (14 a 21 por execução); o atual, nenhum em 400 rodadas. Origem: fatia 2.1c-1 PR A, rodadas 3 e 4 (21 e 22/12/2026).
- **`INSERT ... ON CONFLICT DO NOTHING` espera a transação que está alterando aquela linha.** Um teste de trava pode passar por causa dessa espera, sem provar o `FOR NO KEY UPDATE` que vem depois. Origem: fatia 2.1c-1 PR A, 21/12/2026.
- **Teste de impasse com duas decisões ao mesmo tempo (`Promise.all`) pode não pegar a inversão de travas.** Com a 7302 tomada antes da linha da pergunta, o arquivo inteiro passou numa rodada. Um teste determinístico (uma transação segura a linha, a segunda decisão chega, e ao soltar a linha o ciclo se fecha) deu `40P01` com a inversão e passou com o código certo. Origem: PR A de "responda assim sempre", etapa 2, 23/12/2026.
- **Gatilho AFTER que soma a própria tabela enxerga a linha que a instrução acabou de gravar.** O teto de respostas (`respostas_guardadas_teto`) soma `app.tamanho_das_respostas()` depois do INSERT e conta a linha nova. Origem: PR A de "responda assim sempre", etapa 1, 23/12/2026.
- **Lista de respostas: uma resposta de 200 e 600 letras ocupa 826 no contexto.** O cabeçalho `- Pergunta: ` tem 12 letras, `\n  Resposta: ` tem 13 e a quebra final tem 1, mais a pergunta e o texto. Com uma base de 3.174 letras (`encherAte` nos testes), uma resposta de 826 cabe exatamente no teto de 4.000, e a seguinte não cabe. Origem: PR A de "responda assim sempre", etapas 1 e 2, 23/12/2026.

## Testes

- **O banco de testes é zerado a cada execução.** `test/global-setup.ts` recusa qualquer banco cujo nome não termine em `_teste` e roda as migrações do zero. Origem: `test/global-setup.ts`, conferido em 21/12/2026.
- **Os arquivos de teste rodam um de cada vez** (`fileParallelism: false` em `vitest.config.ts`), porque compartilham o banco. `pnpm test` completo leva de 8 a 11 minutos neste ambiente (480 a 664 s, 148 arquivos). Origem: fatia 2.5a, 17/12/2026; medido de novo na 2.1b, 21/12/2026.
- **Na 2.1c-1, `pnpm test` levou de 13 a 17 minutos neste ambiente** (784 e 1.004 s, 154 arquivos, 4.479 testes). Um comando em primeiro plano para em 10 minutos: rode em segundo plano com a saída num arquivo. Origem: fatia 2.1c-1 PR A, 21/12/2026.
- **Na CI, a suíte leva de 8 a 15 minutos conforme a máquina do GitHub.** Com o limite de 15 minutos, uma rodada foi cortada sem nenhum teste falhar; o limite passou a 25 (`timeout-minutes` em `.github/workflows/ci.yml`, ok do Felipe em 22/12/2026). Origem: PR 31, 22/12/2026.
- **Em 23/12/2026 a CI levou 20 dos 25 minutos** (6.585 testes, 186 arquivos). Desde então ela roda em três partes (`--shard=n/3`), cada uma com o próprio PostgreSQL, e o trabalho `verificar` só fica verde se as três passarem. Arquivo de teste novo entra sozinho numa das partes. Origem: PR 41, 23/12/2026.
- **`vitest` 5.1.2 não aceita `--reporter=basic`, e `console.log` dentro do teste não aparece na saída por padrão.** Para ver, use `--silent=false --disable-console-intercept`, ou grave num arquivo em `/tmp`. Origem: fatia 2.1c-1 PR A, 21/12/2026.
- **A suíte inteira leva de 5 a 11 minutos em três partes**, com `vitest run --shard=n/3` e um PostgreSQL próprio para cada parte (três containers, portas diferentes, `DATABASE_URL_*_TESTE` de cada um). No mesmo banco, duas execuções juntas se apagam. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **Teste com "hoje + N dias" quebra na virada do mês:** `semearContaAvulsa` vence em hoje + 10 por padrão, e no fim do mês a conta sai do balanço do mês. Prenda a data ao mês. Lançamento com data futura é recusado, então nos dias 1 e 2 não há três datas passadas no mês corrente. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **`pnpm lint` termina com código 0 mesmo com avisos do Biome:** leia a saída, não só o código. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **O índice pode esconder a falta de `ORDER BY`:** em `avisos_email` o índice parcial já entrega a ordem. Para testar a ordem, desligue `enable_indexscan` e `enable_bitmapscan` na transação. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **No SMTP, desistir depois de entregar a mensagem não cancela o e-mail:** o `socketTimeout` do nodemailer corre também à espera do "aceito", e a repetição manda outra cópia. Origem: fatia 2.1c-1 PR B, 22/12/2026.
- **A suíte de conversas (`pnpm secretaria:suite`) também zera o banco de testes:** não rode junto com `pnpm test`. Origem: suíte real da secretária, 17/12/2026.
- **Leitura como dono do banco em teste passa por `comoDono(dono, empresa, ...)`** (FORCE RLS, ver `banco.md`): sem empresa, o SELECT volta vazio, sem erro. E o `zapat_app` não tem UPDATE em `public.empresas` (desativar empresa em teste, só como dono). Origem: fatia 2.1b PR C, 21/12/2026.
- **"ok" vale como "sim" no Modo Dono:** depois de um resumo, "ok" grava a ação. Origem: fatia 2.1b PR C, 21/12/2026.
- **Modelo falso:** cada chamada esperada precisa de um passo; sem passo, `criarModeloFalso` lança "o modelo falso ficou sem roteiro". Origem: fatia 2.1b PR C, 21/12/2026.
- **`\b` do JavaScript não casa depois de letra acentuada** (`/\bRô\b/` falha em "com o Rô."). Para nomes, use `(?<!\p{L})Nome(?!\p{L})` com a flag `iu`. Origem: fatia 2.1b PR C, 21/12/2026.
- **Suíte de dono (`pnpm modo-dono:suite`):** a conferência do dono-01 e do dono-02 lê o texto da resposta com regras fixas; o relatório só tem códigos. `ver_agenda` devolve início e fim de cada item, e o modelo escreve "uma linha por item" com rótulo antes de ":" ou entre parênteses. Se a rodada real mostrar `nao_cita_faixa_livre` ou `nao_cita_os_atendimentos`, conferir primeiro os limites conhecidos do resumo da fatia. Origem: fatia 2.1b PR C, 21/12/2026.

- **Teste de catálogo lista as colunas alteráveis de `empresas`.** `agenda-banco.test.ts` e `secretaria-banco.test.ts` enumeram todas as colunas com `UPDATE` para o app. Cada coluna nova em `empresas` com grant quebra os dois testes, e a lista tem de ser atualizada junto com a migração. Origem: fatia A1 PR A (colunas `estilo` e `cor_principal`), 22/12/2026.
- **A fronteira da rota pública do link é por grafo de imports.** `link-fronteira.test.ts` e `link-marcacao-fronteira.test.ts` seguem os imports a partir de `link-publico.ts` e proíbem chegar a `guardas.ts`, `sessao.ts` e `agenda.ts`. Um import novo de `guardas.ts` para ler algo da empresa quebra o teste, mesmo sem tocar em sessão. Lógica de leitura que a rota pública precise fica no módulo de `db`. Origem: fatia A1 PR A, 22/12/2026.
- **Mutante de `≥` por `>` contra 4,5 não é morto por cor hexadecimal.** Varredura de 16.777.216 cores: nenhuma tem contraste exatamente 4,5 contra o creme ou a cor clara (tolerância 1e-12). Ou seja, a troca de `≥` por `>` (e de `<` por `<=`) não muda nenhum resultado possível. Origem: fatia A1 PR A, 22/12/2026.
- **`pnpm test` inteiro levou 603 s** neste ambiente (161 arquivos, 4.707 testes) na fatia A1 PR A, 22/12/2026.
- **O laço não chama o modelo de novo depois de uma `preparar_`.** A resposta da ferramenta já é o resumo. Um passo de texto que viria logo depois da `preparar_` no mesmo turno não é usado, e o passo seguinte cai no turno seguinte. Origem: suíte de dono, roteiros 13 a 26, 22/12/2026.
- **Serviço sob orçamento pode ter preço guardado.** Um serviço que passa a sob orçamento guarda o preço anterior (o Corte fica com R$ 50,00 guardado). A volta a preço fixo tem de trazer preço novo. Origem: suíte de dono, roteiro 24, 22/12/2026.
- **A suíte de dono só vê a configuração se `diferencas` a ler.** Sem as tabelas de configuração, `afirmou_sem_gravar` acusava todo "sim" de configuração confirmado, porque nenhuma linha mudava para a suíte. Origem: suíte de dono, 22/12/2026.
- **`horarios_funcionamento` devolve `time` como "08:00:00".** Ler com `to_char(inicio, 'HH24:MI')` para comparar com "08:00". Atendimento fora do funcionamento é recusado pelo banco. Origem: briefing da C-2 (medição da coordenação), 22/12/2026.
- **Fuso e `mesmoDia`.** Trocar o fuso da empresa por SQL depois de marcar um atendimento que cruza a meia-noite local muda a leitura: sábado aberto até 23:30, atendimento das 22:45, fuso `America/Noronha`, lido como 23:45 a 00:15 com `mesmoDia` falso. Pelo painel a troca é recusada com atendimento futuro, então o caso não acontece por ali; o risco é o aviso "fica fora do horário" contar a menos. Origem: revisão 3 da PR C, 22/12/2026.
- **`zapat_owner` não cria banco.** Teste de migração sobre base com linhas roda numa transação no `zapat_teste`: desfaz o que a migração criou, semeia, executa o `migrate:up` do arquivo, confere e termina em `ROLLBACK`. Origem: fatia 2.1c-2 PR A, 22/12/2026.
- **`a.ator` dos testes não é dono de empresa nenhuma:** nome de autor sai "Axiordos". Origem: fatia 2.1c-2 PR A, 22/12/2026.
- **Empresa de teste nova nasce desligada** (`ligada = false`): teste no canal `whatsapp` precisa de `ligarSecretaria` (`test/ajudantes/ligar.ts`). `montarMundoDoLaco` não liga. Origem: fatia 2.1c-2 PR A, 22/12/2026.
- **Erro dentro de ferramenta de agenda não derruba o turno:** `executarFerramenta` o devolve ao modelo como resultado de erro. Para simular queda com ferramenta em aberto, falhe em `anexarHistorico` com papel `user`. Origem: fatia 2.1c-2 PR A, 22/12/2026.
- **A ordem das mensagens não diz o que foi respondido.** Se o cliente escreve B enquanto A é respondida, a transcrição fica A, B, resposta de A. Para saber se algo ficou sem resposta, compare a hora do banco (`ficouSemResposta`). Para testar: falhe em `registrarChamada`, que derruba o turno com a linha do cliente já no histórico. Origem: fatia 2.1c-2 PR A, revisão 3, 22/12/2026.

- **Permissão de coluna vem antes do gatilho.** UPDATE do app em coluna sem GRANT dá 42501 e o gatilho BEFORE nem roda; para testar o gatilho, grave como dono. Origem: fatia B1 PR A, 22/12/2026.
- **`servicos` tem `GRANT UPDATE` na tabela inteira** (`20261218000002_configuracao.sql`): coluna nova já nasce alterável pelo app, ao contrário de `empresas`, que lista colunas. Origem: idem.
- **O relógio do banco (`clock_timestamp()`) não deixa testar o instante exato de um limite.** Mutante de `>=` por `>` contra ele sobrevive; teste um pouco antes e um pouco depois. Origem: idem.
- **Dois clones no mesmo ambiente:** crie um banco `*_teste` por clone (dono `zapat_owner`) e aponte `DATABASE_URL_*_TESTE` para ele; o Vitest não sobrescreve variável já definida. O dbmate exige `?sslmode=disable`. Origem: idem.
- **`mp_pagamento` só aceita de 1 a 20 dígitos**; identificador de teste como "B1" é recusado. Origem: idem.
- **Reserva `proposto` em teste: use `semearReserva`** (`test/ajudantes/pagamento.ts`). O banco só aceita `proposto` com ator do link ou da secretária e com a cobrança na mesma transação. Origem: fatia 2.1c-2 PR B, 23/12/2026.
- **`aplicar` recusa item com `antes` igual a `depois`** (`dado_invalido`). Para testar divergência, o `depois` precisa mudar. Origem: idem.
- **`UPDATE` de semeadura em empresa sem linha em `secretaria_config` não muda nada e não avisa** (`forcarLigadaComoDono`). Crie a linha antes, com `darNomeAtendente`. Origem: idem.
- **O cenário de orçamentos já cria a profissional "Bia"**, e `semearProfissional` usa "Ju". Outro nome igual na empresa dá `23505`. Origem: idem.
- **Com `exactOptionalPropertyTypes`, campo `.optional()` do zod pede `?: T | undefined` na interface.** Origem: idem.
- **Desativar serviço não confere o mínimo da secretária:** ela fica ligada, mas parada (R20). Origem: idem.
- **A suíte inteira leva mais de 25 min num contêiner de 4 núcleos com outra tarefa rodando.** O reporter só escreve no fim: arquivo de log vazio não é travamento. Origem: idem.
- **Teste que recria um CHECK muda o banco dos testes seguintes.** Um teste que derruba e recria um CHECK dentro de `comoDono` ou `comoDonoAtor` (que faz COMMIT) deixa o banco alterado para todos os testes seguintes da mesma execução. Ao criar um tipo novo, o restauro desses testes tem de receber o tipo novo, e o restauro tem de devolver o CHECK completo. Origem: PR A de "responda assim sempre", etapas 1 e 2, 23/12/2026.
- **Para testar a forma de um CHECK de estado, desligue o gatilho BEFORE antes.** Como dono, `ALTER TABLE ... DISABLE TRIGGER` numa transação que termina em `ROLLBACK`. Sem isso, o gatilho recusa antes do CHECK e o teste não prova o CHECK. Origem: PR A de "responda assim sempre", etapa 1, 23/12/2026.
- **Conexão devolvida com transação abortada manda `25P02` para o próximo uso.** Em teste, faça `ROLLBACK` antes do release. E `ALTER TABLE` com `zapat_app` dá `42501` ("must be owner"): DDL de teste vai pelo dono. Origem: PR A de "responda assim sempre", etapa 1, 23/12/2026.
- **Teste com janela de 29 segundos não separa criação de alteração.** Um mutante que olhava só `criada_em` sobreviveu. Para separar, envelheça o registro (`envelhecerResposta`) e confira que uma desativação recente entra no aviso e uma resposta criada há 120 segundos, sem alteração, não entra. Origem: PR A de "responda assim sempre", etapa 2, 23/12/2026.
- **Para fechar uma janela de conversa em teste, desloque `aberta_em` e `janela_fim` juntos.** O CHECK `conversas_janela_24h` exige `janela_fim = aberta_em + 24 horas`; use 25 horas para trás nos dois. Origem: PR A de "responda assim sempre", etapa 3b, 23/12/2026.
- **`MODELOS_DE_RAMO` não é congelado em tempo de execução.** O `Readonly` de `src/dominio/ramos.ts` é só de tipo. Um teste pode trocar o modelo e restaurar no `finally`. Origem: PR A de "responda assim sempre", acertos 5 e 6, 23/12/2026.

## Código do Modo Dono e das respostas

- **`executarAcao` devolve `ok: true` também quando a ação termina `falhou` ou `interrompida`.** O resultado real fica em `estado`, e quem chama precisa olhar `estado`. Origem: PR A de "responda assim sempre", etapa 3b, 23/12/2026.
- **Pedido recusado antes do primeiro resumo sai com `TEXTO_PEDIDO_SEM_RESUMO` antes da frase de "há mais pedidos".** Já era assim; o teste "três pedidos" do acerto 5 espera essa ordem. Origem: PR A de "responda assim sempre", acertos 5 e 6, 23/12/2026.
- **`jaEstaNoTexto` compara o texto inteiro ou uma linha inteira.** Uma frase dentro de uma linha conta como mudança, e não como "já está escrito". Origem: PR A de "responda assim sempre", acerto 5, 23/12/2026.
- **Emoji conta diferente em dois lugares.** O banco e as respostas contam pontos de código; `lerTextoObrigatorio` (`src/dominio/agenda.ts`) conta unidades UTF-16, em que um emoji vale 2. Ele recusa 101 emojis num campo de 200 letras (100 passam). Nas respostas, 150 emojis (600 bytes) passam como pergunta e 151 são recusados pelo limite de 600 bytes. Origem: PR A de "responda assim sempre", etapas 2, 3a e 3b, 23/12/2026.
- **A guarda de saída recusa "gratuito" fora da comodidade.** "Temos estacionamento ao lado, gratuito para clientes." é recusada como `valor_fora_da_tabela`, e "Temos estacionamento gratuito." passa. A regra de gratuidade chega na PR B. Origem: PR A de "responda assim sempre", etapa 3a, 23/12/2026.
- **"Fica a 200 metros do metrô." só é recusada com orçamentos desligados.** Com `orcamentosLigados: true`, a guarda deixa passar, então a classificação de valor depende dessa flag. Origem: PR A de "responda assim sempre", etapa 3a, 23/12/2026.
- **A guarda de saída fica em `src/secretaria/guardas-saida.ts`** (função `aplicarGuardas`), e não em `guardas.ts`. Origem: PR A de "responda assim sempre", etapa 3a, 23/12/2026.

## Modelo e ferramentas

- **Com `strict: true`, o modelo escreve os campos na ordem de `properties`.** Um campo opcional que vem antes de outro que o modelo escreve primeiro some, sem erro. Em ordem alfabética, `hora_fim` nunca chegou em `preparar_bloqueio` (0 de 16; 16 de 16 na ordem natural, Haiku 5.5 e Sonnet 5.5) e `validade_dias` sumiu em 8 de 8 no Haiku. Declare os campos na ordem em que uma pessoa os escreveria. As ferramentas da secretária de clientes (`src/secretaria/ferramentas.ts`) ainda ordenam tudo: hoje só `ver_horarios` tem opcional no meio (`profissional_id`). Origem: suíte real do dono, 22/12/2026.
- **Teste com modelo falso não vê esse defeito:** o modelo falso manda os campos que o teste escreveu. Só a suíte real pega. Origem: idem.
- **A chave da API está no ambiente como `ZAPAT_ANTHROPIC_API_KEY`:** rode `ANTHROPIC_API_KEY="$ZAPAT_ANTHROPIC_API_KEY" node --env-file=.env scripts/modo-dono-suite.ts`. Os 26 primeiros roteiros custam cerca de R$ 0,08 e levam perto de 2 min; os 8 da entrevista (27 a 34), de R$ 0,13 a R$ 0,34 (eram 12, de R$ 0,09 a R$ 0,24, antes da correção dos campos obrigatórios). Origem: suíte real do dono, 22/12/2026.

- **Ferramentas estritas têm teto na API.** Com 22 estritas, a API recusa com "Too many strict tools"; com 20, com "compiled grammar is too large"; com 14, passa. As de configuração do Modo Dono (11 desde a 2.1c-2) vão com `estrita: false` e o Zod confere (D61). Origem: PR C, medido pela coordenação em 22/12/2026.
- **Campo opcional no meio de uma lista estrita some.** Em `preparar_bloqueio`, `profissional` era opcional e vinha antes de outro campo obrigatório: o modelo pulava e não voltava (0 de 7 certas no Haiku). Obrigatório no esquema, 11 de 11. O Zod continua aceitando sem ele (D88). Origem: correção 5 da PR C, medido com a API em 22/12/2026.
- **Preço escrito igual a uma duração não vira preço.** Em "Cadastra sobrancelha, 30 min, 40 reais", o valor "30" (o da duração) é recusado pela ferramenta de serviço novo e nada é criado. Origem: suíte de dono, roteiro 18, 22/12/2026.

- **Carga de marcação pelo link precisa de um telefone por rodada.** O link recusa o 3º agendamento futuro do mesmo telefone; com nove telefones, a carga esgotava a marcação paga. Origem: B1 PR A (PG35), 23/12/2026.
- **Teste de carga precisa exigir um mínimo de sucessos por operação.** No PG35 a mudança por mensagem voltava `dado_invalido` em 200 de 200 (o item tinha `antes` igual a `depois`) e o teste passava, porque descartava o resultado. Origem: B1 PR A, 23/12/2026.
- **`UPDATE` que espera outra transação reavalia o `WHERE` com a linha nova.** Repita no `WHERE` o status que você leu, não uma lista de status aceitos: com a lista, cancelar uma reserva cancelava a que acabara de ser paga. Origem: B1 PR A, 23/12/2026.
- **Sinal já cancelado não segura o pedido.** Com `Promise.race`, um `fetch` que responde na hora ganha do cancelamento: confira `signal.aborted` antes de chamar. E resposta 204 tem `body` nulo. Origem: B1 PR B, 23/12/2026.
- **`vitest run <trecho>` casa por trecho do nome, não por asterisco.** Use `vitest run pagamento-`. Origem: idem.
- **Mutante desfeito pela primeira ocorrência pode trocar a linha errada** se o trecho se repete no arquivo. Desfaça pela posição e confira contra uma cópia. Origem: idem.
- **Suíte em partes paralelas:** `vitest run --shard=n/3`, cada parte com o seu banco `*_teste`. O teste 17b de `pool.test.ts` exige o nome `zapat_teste` e falha nas outras: rode-o à parte. Origem: idem.
- **`ligarConexao` (ajudante) cria a conta sem chave.** Para o caminho feliz use `ligarComChave`; sem chave o link cai em `?pagamento=falhou`. Origem: idem.
- **Fila com vencimento fixo antes do prazo gira sem parar se o prazo for menor que a folga.** A renovação vencia 30 dias antes; com validade de 6 h, 359 renovações em 4 s. Teste sempre o prazo menor que a folga. Origem: idem, revisão do Opus.
- **Em rota que não existe, a checagem de origem roda antes do 404:** um POST de fora recebe 403. Origem: idem.
- **Uma passada certa na suíte real não prova o roteiro.** O roteiro 32 passou nas primeiras rodadas e falhou em 3 de 8 quando repetido (a forma de pagamento se perdia). Roteiro novo: rode com `--repeticoes 8` antes de confiar. Origem: 2.1c-2 PR C, 23/12/2026.
- **O modelo junta `ver_configuracao` com uma `preparar_` na mesma resposta e o resto do pedido some**, porque o turno acaba no resumo. Diga na linha do turno quais ferramentas chamar juntas. Origem: idem.
- **O modelo às vezes repete a mesma `preparar_` na mesma resposta.** O laço faz uma vez só (`repetido`). Teste de fila precisa de pedidos diferentes entre si. Origem: idem.
- **Preço por extenso corrigido em seguida sobe para o Sonnet** (`cliente_repetiu`): "corte cinquenta reais" e depois "corte 50 reais" parecem repetição. A conversa passa de R$ 0,02 para R$ 0,10 a R$ 0,25. Origem: idem.
- **`forcarLigadaComoDono` não faz nada se a empresa não tem linha em `secretaria_config`:** o `UPDATE` muda 0 linhas, sem erro. Com a linha e sem o mínimo, o gatilho dá erro. Origem: idem.
- **A espera de 3 s da fila vale para o "sim" e, na oferta de ligar, para o "não".** Em teste, passe `esperaDoResumoDaFilaMs: 0`. `envelhecerAcao` recua só a ação, não as mensagens. Origem: idem.
- **Para duas mensagens do dono no mesmo turno em teste**, use um gancho em `pendentesDoDono` (EL66). Origem: idem.
- **Variável `SECRETARIA_*` nova quebra `secretaria-modelo.test.ts`**, que compara a configuração inteira. Origem: idem (só a CI pegou).

## Ambiente de nuvem (sessões do Claude)

- **O `dockerd` precisa ser iniciado com `sudo`** e cai quando a sessão fica parada; suba de novo antes dos testes. Depois: `.env` gerado como no passo "Gerar .env com senhas aleatórias" de `.github/workflows/ci.yml` e `pnpm db:up`. Origem: fatias 1.1, 1.3 e 1.5a-B, 16 e 17/12/2026.
- **O servidor não sobe sem `CHAVE_MESTRA`** (falha fechada, `src/main.ts`). Os testes não precisam dela. Origem: fatia 1.3c, 16/12/2026.

## Estado momentâneo da CI

Nada em aberto em 21/12/2026. Problema passageiro da CI entra aqui com data e sai quando a causa for resolvida.
