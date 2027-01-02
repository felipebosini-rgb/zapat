# Premissas — Atendente 2 em 1

Dec 16, 2026 @Felipe Baptista

Este documento é a fonte das premissas do sistema. Todo contrato de tarefa o cita como leitura obrigatória; o que não estiver aqui é decidido pelo Felipe, não pelo agente. Base: [plano de arquitetura](https://claude.ai/artifact/SbYKCUQAYVkbAaffmtpGwF) e decisões de 15 e 16/12/2026.

As decisões de cada fatia, com motivo, estão em [decisoes.md](decisoes.md) (seções 9 a 16 e 18 a 26, mesma numeração de antes). Como trabalhar neste repositório: [CLAUDE.md](../CLAUDE.md). Armadilhas já medidas: [fatos-da-base.md](fatos-da-base.md).

## 1. Escopo

**Problema em uma frase:** pequenos negócios perdem clientes e tempo porque ninguém responde o WhatsApp com rapidez; a secretária virtual atende, agenda e orça como uma pessoa, 24 horas.

**Usuários e papéis**

| Papel | Quem é | Como usa |
| --- | --- | --- |
| Cliente final | Quem escreve para o negócio | Só WhatsApp, sem cadastro |
| Dono do negócio | Contratante do plano | WhatsApp (Modo Dono, texto e áudio; por texto desde a 2.1b, áudio na 2.1d) e painel web |
| Funcionário | Profissional que atende (ex.: a Ju do salão) | Painel web, só a própria agenda |
| Administrador Axiordos | Equipe da Axiordos | Painel web: implanta e configura negócios |

**Fluxos principais**

1. Cliente tira dúvida de serviço, preço ou horário e recebe resposta humanizada.
2. Cliente marca, remarca ou cancela; recebe lembrete 24 h e 2 h antes.
3. Cliente pede orçamento (com foto, se for o caso); sai dentro das regras do dono ou vai ao dono.
4. Dono gerencia a agenda e recebe resumos pelo WhatsApp (Modo Dono; por texto desde a 2.1b, áudio na 2.1d).
5. Axiordos implanta um negócio novo pelo painel e ele entra em produção.

**Como saber que deu certo:** um negócio piloto atende clientes reais por uma semana sem o dono precisar corrigir a agenda; em teste com pessoas reais, a maioria não percebe que é automático.

**Fora da primeira versão:** Google Agenda, cobrança automática (a exceção é o pagamento na reserva pelo Mercado Pago, aprovado pelo Felipe em 22/12/2026: `decisoes.md`, seção 26), emissão de nota fiscal, outros canais (Instagram, site), aplicativo de celular próprio.

## 2. Requisitos não funcionais

| Requisito | Valor | Situação |
| --- | --- | --- |
| Volume | Até 500 empresas no mesmo sistema; pior caso \~400 mil conversas/mês, \~1,5 mensagem/s em média e picos de 10× | Decidido |
| Tempo de resposta ao cliente | Resposta em segundos, com espera proposital de "digitação" para parecer humano | Decidido |
| Disponibilidade | 99,5 % ao mês (até \~3,6 h fora do ar) | Decidido |
| Perda de dados aceitável (RPO) | Até 24 h com backup diário; mensagens recebidas nunca se perdem porque ficam na fila | Decidido |
| Offline | Não se aplica: tudo depende de internet (WhatsApp e LLM) | Decidido |
| Dispositivos | Cliente e dono: WhatsApp. Painel web responsivo (computador e celular) | Proposta |
| Fuso horário | America/Sao\_Paulo por padrão, configurável por empresa | Decidido |
| Custo | Custo variável (LLM + transcrição + templates) cabe em R$ 1,50 por conversa no Essencial, com folga; medir no piloto. As mensagens cobradas pela Meta também entram nesta conta: são embutidas no preço do plano (21/12/2026, `decisoes.md`, seção 24) | Decidido: teto de R$ 0,50 por conversa, só para as chamadas ao Claude (M8) |

## 3. Modelo de dados e regras invioláveis

**Entidades principais:** empresa, usuário (com papel), funcionário, agenda, serviço, cliente final, conversa, mensagem, agendamento, bloqueio de agenda, orçamento, configuração da secretária, registro de auditoria. Toda tabela de dado de negócio tem `empresa_id`.

**Regras invioláveis (confirmadas em 16/12/2026; cada uma vira restrição no banco ou teste automático)**

| # | Regra | Como é garantida |
| --- | --- | --- |
| R1 | Dois agendamentos ativos da mesma agenda nunca se sobrepõem | Restrição de exclusão no PostgreSQL + teste de concorrência |
| R2 | Uma empresa nunca vê nem altera dado de outra | Row-level security + teste de isolamento |
| R3 | Agendamento só cabe dentro do funcionamento, da antecedência mínima e fora de bloqueios | Validação no backend + teste |
| R4 | Preço e desconto ditos ao cliente vêm das regras do dono; desconto nunca passa do máximo configurado | Ferramenta recusa + teste |
| R5 | Nada é gravado na agenda sem confirmação explícita do cliente na conversa | Estado "proposto" antes de "confirmado" + teste |
| R6 | Mensagem recebida pelo webhook nunca se perde nem é respondida duas vezes | Fila com id único da mensagem da Meta + teste |
| R7 | A secretária nunca nega ser automática quando perguntada a sério | Regra no prompt + teste de conversa |
| R8 | Quando o dono assume uma conversa, a secretária fica calada até ele liberar. Dúvida que a secretária não sabe responder não cala: ela pergunta ao dono e continua. | Estado da conversa + teste; a dúvida: `respostas-conversa.test.ts`, RV-1 |
| R9 | Senha nunca é guardada, só o hash Argon2 | Teste |
| R10 | Agendamento e orçamento não são apagados; cancelamento muda o estado e fica no histórico | Sem DELETE para o usuário do app + auditoria |
| R11 | Conversas contam para o limite do plano pelo recorte de 24 h; aviso ao dono em 80 % | Teste |
| R12 | O link público de agendamento mostra só horários livres e "indisponível"; nunca título, descrição, local, cliente ou motivo de nenhum compromisso. Exceção do valor (Felipe, 28/12/2026): o serviço que cobra ao reservar mostra o valor só na página de confirmar, mesmo com os preços escondidos; a lista segue a escolha da empresa (com os preços escondidos, não mostra preço). Se o valor ou a forma de pagamento mostrados mudarem até o clique, a reserva é recusada e a página mostra a condição nova (Felipe, 29/12/2026) | A consulta do link devolve só faixas de horário + teste que procura textos dos compromissos na resposta |
| R13 | Valores em dinheiro são centavos inteiros; nenhuma conta com ponto flutuante | Coluna inteira no banco + teste (teste: `financeiro-*`) |
| R14 | Lançamento financeiro não é apagado nem editado; erro se corrige com estorno | Sem UPDATE e DELETE para a aplicação + teste (teste: `financeiro-*`) |
| R15 | Financeiro só é visto pelo dono (e pela Axiordos atuando na empresa) | Guarda de papel + teste (teste: `financeiro-*`) |
| R16 | Comando do Modo Dono só vale de número verificado de uma conta `dono`; a empresa vem do vínculo, nunca do texto nem do modelo | Tabela de números verificados + teste com número desconhecido, de funcionário, de outra empresa e cliente que diz ser o dono |
| R17 | Ação do Modo Dono que grava exige resumo e "sim" explícito do dono, em mensagem seguinte | Mesmo mecanismo da R5 + teste com transcrição errada. Vale também para as mudanças de configuração: cada pedido tem o seu resumo e o seu "sim" (`decisoes.md`, seção 25) |
| R18 | Valor dito ao cliente vem da tabela, de desconto dentro do máximo calculado pelo backend, ou de orçamento aprovado pelo dono; a secretária nunca estima | Ferramenta recusa + guarda de saída + teste (teste: `orcamentos-*`) |
| R19 | Só números autorizados, lista de clientes e financeiro são exclusivos do painel com login. Preços e descontos podem mudar pelo WhatsApp, com "sim" do dono; cada mudança de configuração gera uma versão, a de dinheiro avisa o dono por e-mail, e tudo se desfaz no painel (revista pelo Felipe em 17/12/2026, com a configuração guiada) | Ferramentas do Modo Dono sem as ações exclusivas do painel; versão, e-mail e desfazer + teste |
| R20 | A secretária só responde cliente quando está ligada e com o mínimo completo (nome da atendente, um serviço ativo, um horário de funcionamento e um profissional ativo que faça um serviço ativo). Só o dono ou a Axiordos liga. Rascunho de modelo de ramo nunca chega ao cliente | Conferência antes de abrir a conversa e durante cada turno, trava no banco ao ligar + teste (teste: `secretaria-r20`, `secretaria-ligar-*`) |
| R21 | A aparência é escolhida pelo dono: um estilo (Firme ou Delicado) e uma cor principal. O sistema deriva a paleta e garante contraste de 4,5 entre letra e fundo; a cor nunca vira CSS livre (só a folha `/tema/v1/<rrggbb>.css`, montada a partir da paleta); e a empresa nunca recebe a aparência de outra (revista em 22/12/2026, fatia A1) | Derivação com teste de tabela e de propriedade em amostra; folha só com valores da paleta; leitura do tema pela sessão ou pelo código do link; testes `aparencia-*` |
| R22 | Horário que exige pagamento só é confirmado depois de o sistema conferir, direto no Mercado Pago, que o valor certo foi pago; pagamento repetido não tem efeito duas vezes | Gatilhos de `agendamentos` e `pagamentos` + testes (testes: `pagamento-*` e `cobranca-*`) |
| R23 | A Axiordos nunca recebe nem guarda dinheiro das empresas; o valor cobrado sai sempre do servidor, em centavos | Cobrança na conta da própria empresa; o gatilho exige o valor igual ao do agendamento + teste (teste: `pagamento-*`) |

R1 a R11 confirmadas pelo Felipe. **R18 está em vigor desde a 2.1a** (`decisoes.md`, seção 21). **R16 e R17 em vigor desde a 2.1b** (no simulador; a separação pelo número é testada com números falsos e liga de verdade na 1.4). **R19 em vigor inteira desde a PR C da 2.1c-1 (a conversa)**, no simulador até a 1.4 ligar o WhatsApp: preço e desconto mudam por mensagem, com o "sim" do dono; financeiro, lista de clientes e telefones ficam só no painel. Versão, e-mail e desfazer vêm das PRs A e B. Ver `decisoes.md`, seções 23 e 25. **R20 em vigor desde a PR A da 2.1c-2**: o canal de clientes já confere, e vale de verdade quando a 1.4 ligar o WhatsApp; os modelos de ramo já estão no código (PR B), fora do alcance da secretária de clientes (teste `ramos-fronteira`) (`decisoes.md`, seção 27). **R22 e R23 (B1, 22/12/2026):** o banco e o servidor já as cobram. Desde a PR C2 (24/12/2026), a secretária reserva e manda o link de pagamento no simulador, com conta de teste; com conta de produção, a conversa do simulador é de teste e sai sem link. Mesmo assim, nenhuma empresa cobra na reserva antes do fim da B3 (`decisoes.md`, seção 26, PR C2).

## 4. Arquitetura e decisões

O desenho completo está no [plano de arquitetura](https://claude.ai/artifact/SbYKCUQAYVkbAaffmtpGwF): webhook da Meta → fila → trabalhador que chama o Claude com ferramentas → PostgreSQL → resposta no WhatsApp; agendador para lembretes e resumos.

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Linguagem | TypeScript (Node) | Um idioma só no backend e no painel |
| Canal | WhatsApp Cloud API oficial | O plano promete WhatsApp oficial; a API não oficial arrisca banimento |
| Acesso à Meta | Direto, com a Axiordos como Tech Provider; parceiro oficial só se o cadastro atrasar o piloto | Necessário para conectar números no painel; sem taxa de parceiro em 500 empresas. **Em revisão desde 21/12/2026:** pagar a Meta pelas empresas exige linha de crédito, que Tech Provider não tem (`decisoes.md`, seção 24) |
| LLM | API da Anthropic, chave da Axiordos; modelo maior para conversa, menor para resumos | Nuance onde importa, custo baixo no resto |
| Banco | Um PostgreSQL compartilhado, separado por `empresa_id` com row-level security | Mais simples que um banco por cliente para 500 empresas |
| Agenda | Própria primeiro, Google Agenda depois | Regras sob nosso controle |
| Hospedagem | OCI do Felipe (4 núcleos ARM, 12 GB, 100 GB), Docker; mídia e backups no Object Storage | Servidor já disponível |
| Segredos | OCI Vault | Nada de chave no código |
| Público | Generalista, por modelos de segmento configuráveis | Sem código específico por segmento |
| "É robô?" | Não se anuncia, mas não mente; oferece o dono; interruptor de aviso pronto para lei futura | CDC e PL 2338/2023 |

**WhatsApp dentro do painel (decidido em 16/12/2026).** O painel terá uma página de WhatsApp com duas funções:

- **Conectar o número** da empresa pelo [Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/) da Meta, sem a Axiordos tocar em senha ou código do dono.
- **Caixa de conversas** no estilo WhatsApp: o dono e os funcionários veem o que a secretária conversa, assumem uma conversa e respondem pelo painel (R8).

Com o modo [coexistência](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users), o dono continua usando o app WhatsApp Business no celular no mesmo número. O que ele responde pelo celular chega ao sistema como eco, então a secretária sabe que ele assumiu. Limites da coexistência: sem grupos, chamadas e listas de transmissão pela API; histórico importado só dos últimos 180 dias. Uma cópia completa do WhatsApp Web, com grupos e chamadas, não é possível pela API oficial.

Embedded Signup e coexistência exigem que a Axiordos seja Tech Provider na Meta, ou que use um parceiro oficial (BSP).

**Visual do painel web e da página do cliente (decidido em 16/12/2026; alterado em 22/12/2026, fatia A1).** O visual parte do [design system da Axiordos](https://claude.ai/artifact/HG6CmcEQ7jxBysdBgPiXzC): tokens de `tokens.css`, classes `ax-` de `moldura.css`. Em resumo: Archivo e IBM Plex, com Plex Mono em todo número; fios de 1 px em vez de caixas; cartões sem sombra; sem emoji; sempre tema claro. O latão #82601c é exclusivo do SGPC e não entra aqui.

**O que mudou em 22/12/2026.** A cor deixou de ser fixa. A empresa escolhe um de **dois estilos**: **Firme** (o visual de 16/12: cantos retos, petróleo #15434d sobre creme #f7f2e9 quando a cor é a padrão) e **Delicado** (cantos redondos, letra com serifa Cormorant Garamond, cor padrão terracota #8a6f5a). Dentro do estilo, o dono escolhe **uma cor principal** (do seletor ou de oito atalhos) e o sistema deriva o resto (regra R21). A tela é `/painel/aparencia`, com prévia antes de publicar. O nome do negócio entra no cabeçalho no lugar do logo da Axiordos; a Axiordos segue no rodapé. Logo, capa e fotos ficam para a A2. Decisões e alternativas em `decisoes.md`, seção 31.

## 5. Negativas

**Regras de negócio (o sistema nunca faz)**

- Inventar horário, preço, serviço ou política que não esteja na configuração do dono.
- Dar desconto acima do limite ou fechar orçamento acima do valor que exige aprovação do dono.
- Falar de assuntos fora do negócio (exigência da Meta desde 15/01/2026).
- Enviar mensagem ativa fora da janela de 24 h sem template aprovado.
- Mostrar dado de um cliente final a outro, ou de uma empresa a outra.

**Proibições técnicas (padrão FABLE, confirmadas em 16/12/2026)**

- Não apagar nem editar registro de agendamento, orçamento ou cobrança: só cancelamento ou estorno.
- Não confiar em validação feita na tela nem no LLM: o backend valida tudo.
- Não guardar segredo no código nem no repositório.
- Não alterar produção manualmente: só por migração versionada e implantação.
- Não usar API não oficial do WhatsApp.

**Para todo agente de desenvolvimento**

- Não alterar nem apagar teste para fazê-lo passar.
- Não mexer fora da fatia combinada.
- Não inventar dado, API ou comportamento: quando não sabe, reporta bloqueio.

## 6. Segurança e LGPD

- **Login** por e-mail e senha com papéis (administrador Axiordos, dono, funcionário); verificação em duas etapas opcional. Senha só como hash Argon2.
- **Redefinição de senha** por link de uso único, válido por 30 minutos.
- **Criptografia** em trânsito (HTTPS), em repouso (disco) e por campo em telefones, conversas e orçamentos, com chave no OCI Vault.
- **Isolamento** por row-level security no PostgreSQL, além do filtro no código.
- **Webhook** só aceita chamadas com assinatura válida da Meta.
- **Auditoria** de toda ação que muda agenda, orçamento ou configuração: quem, quando, o quê.
- **LGPD:** o dono é controlador dos dados dos clientes dele, a Axiordos é operadora. Exige contrato de tratamento de dados, exclusão a pedido e aviso de transferência internacional (o LLM roda fora do Brasil). Conversas guardadas por 12 meses e depois anonimizadas.
- **Dado de saúde** é sensível: se o piloto for clínica, as regras endurecem (consentimento específico, menos dado guardado). O piloto não envolve dado de saúde.

## 7. Plano de entrega em fatias

A etapa 1 do MVP (atende e agenda) foi quebrada em fatias de uma sessão cada. As etapas 2 a 4 serão fatiadas quando a etapa 1 terminar.

| Fatia | Entrega | Pronto quando |
| --- | --- | --- |
| 1.1 Base | Repositório, Docker, PostgreSQL, migrações, empresas e row-level security, testes rodando no CI | Teste prova que uma empresa não lê dado de outra (R2) |
| 1.2 Login e painel | Login, papéis, redefinição de senha, painel mínimo de configuração da empresa | Dono entra, configura serviços e horários; testes de R9 passam |
| 1.3 Agenda | Agenda, serviços, bloqueios, horários livres, marcar, remarcar, cancelar (sem WhatsApp) | Testes de R1, R3 e R10 passam, inclusive concorrência |
| 1.4 WhatsApp | Webhook assinado, fila, envio de mensagens, número de teste da Meta | Mensagem de teste chega, é respondida uma vez só (R6) |
| 1.5 Secretária | Claude com ferramentas, persona, confirmação antes de gravar, chamar o dono, dono assume conversa | Conversas simuladas marcam certo; testes de R4, R5, R7, R8 passam |
| 1.6 Lembretes e piloto | Lembretes 24 h e 2 h por template, contagem de conversas, implantação no OCI | Piloto real por uma semana sem o dono corrigir a agenda |

Dependência externa: a fatia 1.4 precisa do Meta Business da Axiordos verificado e do caminho de cobrança da Meta definido (`decisoes.md`, seção 24).

Nota (17/12/2026): a 1.5 foi dividida, e a 1.5a (secretária testada pelo simulador do painel) veio antes da 1.4. Ver `decisoes.md`, seção 18.

Nota (17/12/2026): a etapa 2 (financeiro) começou pela fatia 2.5a, banco e regras do financeiro simples, sem telas. Ver `decisoes.md`, seção 19.

Nota (21/12/2026): o Modo Dono por texto (fatia 2.1b) entrou pelo simulador do painel, em "Falar como dono". Ver `decisoes.md`, seção 23.

## 8. Testes, implantação e desenvolvimento com IA

**Testes**

- Unitários e de integração com PostgreSQL real (em container), não simulado: as regras R1, R2 e R10 vivem no banco.
- Teste de concorrência para marcação dupla.
- Banco de conversas simuladas por segmento, rodado a cada mudança de prompt.
- Teste de "parece gente" com pessoas reais antes do piloto.

**Implantação**

- Ambientes separados de teste e produção, cada um com número de WhatsApp próprio.
- Implantação por script versionado; migrações sempre para frente, compatíveis com a versão anterior.
- Backup diário do banco no Object Storage, com teste de restauração mensal.

**Checklist de produção**

- [ ] Meta Business verificado e número aprovado
- [ ] Templates de lembrete aprovados pela Meta
- [ ] HTTPS com certificado válido
- [ ] Segredos no OCI Vault
- [ ] Backup e restauração testados
- [ ] Monitoramento e alerta de fila parada
- [ ] Contrato de tratamento de dados com o piloto

**Desenvolvimento com IA (FABLE)**

- Todo contrato de tarefa cita este documento como leitura obrigatória.
- Uma fatia por sessão, com "pronto quando" definido antes de programar.
- Regra inviolável sem teste é "deve corrigir" na revisão.
- Ao fim de cada fatia, decisões novas e seus motivos entram em `decisoes.md`; regra nova em vigor (R, M, negativa) entra neste documento.

## 17. Roteamento de modelos (decidido em 16/12/2026)

Base: seção "Trocar de modelo no meio da conversa" do briefing da 1.5a e quatro artigos enviados pelo Felipe em 16/12: (1) [OpenRouter](https://openrouter.ai/blog/tutorials/model-routing-for-support-bots-cheap-first-faq-handling/), (2) [Khimananda Oli](https://khimananda.com/blog/llm-model-routing-and-cascading-cut-cost-without-cutting-quality), (3) [Prompt20](https://blog.prompt20.com/posts/llm-routing-and-model-cascades-complete-guide/), (4) [Explore Agentic](https://www.exploreagentic.ai/insights/claude-haiku-vs-sonnet/). Preços e fatos da API são os verificados em dezembro de 2026, não os dos artigos.

### 17.1 O conceito

**Roteamento** é escolher o modelo *antes* de responder, olhando só a pergunta: uma chamada por mensagem. **Cascata** é deixar o modelo barato responder, conferir a resposta e, se ela não passar, refazer no modelo forte: a mensagem que sobe paga duas chamadas e demora mais. Os dois economizam pelo mesmo motivo: a maior parte das mensagens é simples ("que horas abre?") e o Haiku 5.5 custa 20 vezes menos que o Sonnet 5.5 (US$ 0,10/0,50 contra 2/10 por milhão de tokens).

**O risco principal é o barato errar calado.** Uma resposta errada não gera erro técnico; ela só sai errada, e o painel de custos mostra economia enquanto a qualidade cai. No nosso caso, a diferença entre os modelos é de centavos por conversa, e um horário marcado errado custa um cliente ao dono. Por isso a economia nunca pode depender de o modelo acertar sozinho: quem garante a agenda é o backend.

A proposta é um meio-termo: a conversa começa no barato e **sobe por sinais observados pelo backend**, sem gerar cada resposta duas vezes.

### 17.2 Premissas propostas

Origem: **Consenso** = várias fontes independentes; **Comercial** = fonte que vende roteamento ou plataforma; **Nossa/API** = decisão nossa ou fato da API.

| # | Premissa | Motivo | Origem |
| --- | --- | --- | --- |
| M1 | Toda conversa começa no Haiku 5.5. | É 20 vezes mais barato e mais rápido; a maioria das mensagens é simples. | Consenso (barato primeiro) + Nossa/API (preço) |
| M2 | A conversa sobe para o Sonnet 5.5 quando: o backend recusa 2 ferramentas seguidas; a mesma ferramenta é repetida com argumentos idênticos; passam 8 trocas sem resolver; o cliente repete a pergunta ou mostra irritação; o Haiku chama `pedir_reforco`. | São sinais de que o modelo está se enrolando. A fonte 4 relata que o Haiku se perde em conversas longas e aceita erro de ferramenta sem notar. | Nossa/API; gatilhos de repetição e de 8 trocas apoiados por fonte Comercial (4), sem dados mostrados |
| M3 | `pedir_reforco` é sinal auxiliar, nunca o único. | A confiança que o modelo declara sobre si mesmo não é confiável até ser medida contra acertos reais. | Consenso (1, 3) |
| M4 | Quem decide a subida é o backend, por regras determinísticas. Não há classificador por LLM na primeira versão. | Regras são baratas, explicáveis e não mudam sozinhas; um classificador exige dados rotulados que ainda não temos. | Consenso (1, 2, 3) |
| M5 | Depois de subir, a conversa fica no Sonnet até o fim da janela de 24 h. Ela sobe no máximo uma vez e não desce sozinha. | O cache é por modelo: cada troca paga as instruções de novo (escrita a 1,25x). O vai-e-volta sai caro. | Nossa/API; apoiada pela fonte 3 |
| M6 | Nenhuma ação que grava na agenda depende do modelo. As travas (R1, R3, R4, R5) são do backend e valem igual para qualquer modelo. | A verificação por programa é a única que pega o erro calado. Trocar de modelo não muda o que é permitido. | Consenso (1, 3, 4) + Nossa/API |
| M7 | Erro técnico ou recusa de segurança do Haiku faz o backend tentar uma vez no Sonnet. Se falhar de novo, a ação final é sempre `chamar_dono`. | O Haiku 5.5 não tem troca automática no servidor. As fontes separam "queda por erro" de "subida por qualidade" e pedem uma ação final definida, para não haver laço. | Nossa/API + Consenso (1, 3) |
| M8 | O teto é R$ 0,50 por conversa. Em R$ 0,40 o sistema registra alerta. Ao atingir o teto, a secretária chama o dono e para de responder sozinha naquela conversa; ela nunca some sem avisar. | Estourar o teto indica laço ou abuso, não conversa normal. Nenhum artigo trata de teto por conversa. | Nossa/API |
| M9 | Cada chamada registra: modelo, tokens (entrada, saída, cache), custo em reais e motivo da subida. Cada conversa registra o desfecho (resolveu, chamou o dono). A taxa de subida é acompanhada. | Sem isso não se sabe se a economia é real nem se a qualidade caiu. Na subida, somam-se as duas chamadas. | Consenso (1, 2, 3, 4) |
| M10 | Antes de decidir, a suíte de conversas compara só Haiku, só Sonnet e Haiku com subida, em acerto e custo. Em produção, uma amostra de conversas do Haiku é revisada periodicamente. A suíte roda de novo a cada troca de modelo ou de prompt, com a versão do modelo fixada em configuração. | A subida só se justifica onde transforma erro em acerto a custo aceitável. A amostra pega a queda silenciosa de qualidade. | Consenso (1, 2, 3) |
| M11 | Não usamos cascata clássica (gerar duas vezes cada mensagem). Mede-se o tempo do turno inteiro, da mensagem do cliente até a resposta. | A cascata soma a ida e volta do barato a cada subida, o que pesa em conversa ao vivo. A espera de "digitação" absorve a subida ocasional. | Consenso (1, 2, 3) |
| M12 | Ficam fora: outro provedor (ex.: Gemini), intermediários de roteamento e roteador treinado. A ferramenta *advisor* (beta, conselho cifrado e não auditável) e a troca de esforço (*effort*, beta, não perde o cache) entram só como experimento na suíte. | A premissa da seção 4 é a API da Anthropic. Menos peças, tudo auditável. | Nossa/API |

### 17.3 Números dos artigos

Nenhum número abaixo vem de atendimento por WhatsApp nem dos modelos atuais.

| Número | Fonte | Base mostrada? |
| --- | --- | --- |
| 95 % da qualidade do modelo forte mandando só cerca de 14 % das perguntas a ele; economia de 85 %, 45 % e 35 % conforme o teste | Estudo acadêmico RouteLLM, citado por (2) e (3) | Sim, mas em testes de laboratório com modelos de 2024 |
| "Até 98 %", "mais de 50 %" de economia; "até 40 %" menos chamadas ao forte | Estudos acadêmicos FrugalGPT, AutoMix e Hybrid LLM, citados por (3) | Sim, em testes de laboratório; "até" é o melhor caso |
| 85 % do tráfego é simples | (2), consultor que vende o serviço | Não: suposição do exemplo |
| 70 % das respostas do Haiku são aceitáveis; 33 a 35 % sobem | (3) | Não: suposição declarada; o autor manda trocar pela medida própria |
| Haiku conclui 80 % das tarefas; Haiku primeiro custa 40 a 60 % menos que só Sonnet | (4), comercial | Não: um caso sem nome, sem dados; preços antigos |
| 70 a 80 % das mensagens ficam no barato | Verboo (briefing), comercial | Não |
| Nenhum percentual | (1), comercial | O artigo só diz que "pode reduzir" o custo |

Conclusão: os nossos "80 % no Haiku" e "R$ 0,12 por conversa" são hipótese até a suíte medir (M10).

### 17.4 Pontos em aberto para o Felipe

1. **Aprovar Haiku 5.5 como padrão com subida para o Sonnet 5.5 (M1, M2, M5)?** Recomendado: sim, condicionado ao resultado da suíte. Se o Haiku errar demais, a alternativa é só Sonnet.
2. **O que fazer ao atingir o teto (M8)?** Recomendado: chamar o dono, em vez de cortar o cliente ou descer de modelo.
3. **Acrescentar o gatilho "mesma ferramenta repetida" e tratar `pedir_reforco` como auxiliar (M2, M3)?** Recomendado: sim.
4. **Testar a troca de esforço como quarto modo na suíte (M12)?** Recomendado: sim, porque não perde o cache. O *advisor* fica para depois.

### 17.5 Decisões do Felipe (16/12/2026, 22:12)

1. Aprovado: Haiku 5.5 padrão com subida para o Sonnet 5.5 (M1, M2, M5), condicionado à suíte.
2. Teto de R$ 0,50 por conversa: chamar o dono, sem cobrar a empresa (é custo interno da Axiordos). Cota do plano (R11), decidido em card: ao passar de 100 %, a secretária continua atendendo, o dono é avisado em 80 % e em 100 %, e o excedente fica registrado para a fatura seguinte (cobrança manual, já que a cobrança automática está fora da v1).
3. Aprovado: gatilho "mesma ferramenta repetida" e `pedir_reforco` só auxiliar (M2, M3).
4. Aprovado: troca de esforço como quarto modo na suíte (M12).
