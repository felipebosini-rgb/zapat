# Premissas — Atendente 2 em 1

Dec 16, 2026 @Felipe Baptista

Este documento é a fonte das premissas do sistema. Todo contrato de tarefa o cita como leitura obrigatória; o que não estiver aqui é decidido pelo Felipe, não pelo agente. Base: [plano de arquitetura](https://claude.ai/artifact/SbYKCUQAYVkbAaffmtpGwF) e decisões de 15 e 16/12/2026.

## 1. Escopo

**Problema em uma frase:** pequenos negócios perdem clientes e tempo porque ninguém responde o WhatsApp com rapidez; a secretária virtual atende, agenda e orça como uma pessoa, 24 horas.

**Usuários e papéis**

| Papel | Quem é | Como usa |
| --- | --- | --- |
| Cliente final | Quem escreve para o negócio | Só WhatsApp, sem cadastro |
| Dono do negócio | Contratante do plano | WhatsApp (Modo Dono, texto e áudio) e painel web |
| Funcionário | Profissional que atende (ex.: a Ju do salão) | Painel web, só a própria agenda |
| Administrador Axiordos | Equipe da Axiordos | Painel web: implanta e configura negócios |

**Fluxos principais**

1. Cliente tira dúvida de serviço, preço ou horário e recebe resposta humanizada.
2. Cliente marca, remarca ou cancela; recebe lembrete 24 h e 2 h antes.
3. Cliente pede orçamento (com foto, se for o caso); sai dentro das regras do dono ou vai ao dono.
4. Dono gerencia a agenda e recebe resumos pelo WhatsApp (Modo Dono).
5. Axiordos implanta um negócio novo pelo painel e ele entra em produção.

**Como saber que deu certo:** um negócio piloto atende clientes reais por uma semana sem o dono precisar corrigir a agenda; em teste com pessoas reais, a maioria não percebe que é automático.

**Fora da primeira versão:** Google Agenda, pagamentos e cobrança automática, emissão de nota fiscal, outros canais (Instagram, site), aplicativo de celular próprio.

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
| Custo | Custo variável (LLM + transcrição + templates) cabe em R$ 1,50 por conversa no Essencial, com folga; medir no piloto | Decidido: teto de R$ 0,50 por conversa |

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
| R8 | Quando o dono assume uma conversa, a secretária fica calada até ele liberar | Estado da conversa + teste |
| R9 | Senha nunca é guardada, só o hash Argon2 | Teste |
| R10 | Agendamento e orçamento não são apagados; cancelamento muda o estado e fica no histórico | Sem DELETE para o usuário do app + auditoria |
| R11 | Conversas contam para o limite do plano pelo recorte de 24 h; aviso ao dono em 80 % | Teste |
| R12 | O link público de agendamento mostra só horários livres e "indisponível"; nunca título, descrição, local, cliente ou motivo de nenhum compromisso | A consulta do link devolve só faixas de horário + teste que procura textos dos compromissos na resposta |
| R13 | Valores em dinheiro são centavos inteiros; nenhuma conta com ponto flutuante | Coluna inteira no banco + teste (teste: `financeiro-*`) |
| R14 | Lançamento financeiro não é apagado nem editado; erro se corrige com estorno | Sem UPDATE e DELETE para a aplicação + teste (teste: `financeiro-*`) |
| R15 | Financeiro só é visto pelo dono (e pela Axiordos atuando na empresa) | Guarda de papel + teste (teste: `financeiro-*`) |
| R16 | Comando do Modo Dono só vale de número verificado de uma conta `dono`; a empresa vem do vínculo, nunca do texto nem do modelo | Tabela de números verificados + teste com número desconhecido, de funcionário, de outra empresa e cliente que diz ser o dono |
| R17 | Ação do Modo Dono que grava exige resumo e "sim" explícito do dono, em mensagem seguinte | Mesmo mecanismo da R5 + teste com transcrição errada |
| R18 | Valor dito ao cliente vem da tabela, de desconto dentro do máximo calculado pelo backend, ou de orçamento aprovado pelo dono; a secretária nunca estima | Ferramenta recusa + guarda de saída + teste (teste: `orcamentos-*`) |
| R19 | Só números autorizados, lista de clientes e financeiro são exclusivos do painel com login. Preços e descontos podem mudar pelo WhatsApp, com "sim" do dono; cada mudança de configuração gera uma versão, a de dinheiro avisa o dono por e-mail, e tudo se desfaz no painel (revista pelo Felipe em 17/12/2026, com a configuração guiada) | Ferramentas do Modo Dono sem as ações exclusivas do painel; versão, e-mail e desfazer + teste |

R1 a R11 confirmadas pelo Felipe. **R18 está em vigor desde a 2.1a** (seção 21). **R16, R17 e R19 entram em vigor nas fatias 2.1b e 2.1c** (Modo Dono por texto e configuração guiada); até lá são só a regra, sem código nem teste.

## 4. Arquitetura e decisões

O desenho completo está no [plano de arquitetura](https://claude.ai/artifact/SbYKCUQAYVkbAaffmtpGwF): webhook da Meta → fila → trabalhador que chama o Claude com ferramentas → PostgreSQL → resposta no WhatsApp; agendador para lembretes e resumos.

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Linguagem | TypeScript (Node) | Um idioma só no backend e no painel |
| Canal | WhatsApp Cloud API oficial | O plano promete WhatsApp oficial; a API não oficial arrisca banimento |
| Acesso à Meta | Direto, com a Axiordos como Tech Provider; parceiro oficial só se o cadastro atrasar o piloto | Necessário para conectar números no painel; sem taxa de parceiro em 500 empresas |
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

**Visual do painel web (decidido em 16/12/2026).** O painel segue o [design system da Axiordos](https://claude.ai/artifact/HG6CmcEQ7jxBysdBgPiXzC): tokens de `tokens.json` e `tokens.css`, classes `ax-` de `components/moldura.css` e logos de `assets/marca`. Em resumo: petróleo #15434d sobre creme #f7f2e9; Archivo e IBM Plex, com Plex Mono em todo número; fios de 1 px em vez de caixas; cartões sem sombra; sem emoji; sempre tema claro. O latão #82601c é exclusivo do SGPC e não entra aqui.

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

Dependência externa: a fatia 1.4 precisa do Meta Business da Axiordos verificado.

Nota (17/12/2026): a 1.5 foi dividida, e a 1.5a (secretária testada pelo simulador do painel) veio antes da 1.4. Ver seção 18.

Nota (17/12/2026): a etapa 2 (financeiro) começou pela fatia 2.5a, banco e regras do financeiro simples, sem telas. Ver seção 19.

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
- Ao fim de cada fatia, decisões novas e seus motivos entram neste documento.

## 9. Decisões do briefing

Todas as perguntas do briefing foram respondidas pelo Felipe.

| # | Tema | Decisão de 16/12/2026 |
| --- | --- | --- |
| 1 | Regras invioláveis R1 a R11 | Confirmadas |
| 2 | Proibições técnicas | Confirmadas |
| 3 | Segmento do piloto e dado de saúde | Sem dado de saúde (salão, oficina ou similar) |
| 4 | Disponibilidade e perda de dados | 99,5 % ao mês, até 24 h |
| 5 | Acesso à Meta | Direto, Axiordos como Tech Provider |
| 6 | Retenção das conversas | 12 meses, depois anonimizar |
| 7 | Teto de custo variável | R$ 0,50 por conversa |
| 8 | Onde fica o código | Repositório privado novo no GitHub |
| 9 | Página de WhatsApp no painel | Conectar número e ver conversas, com coexistência |

## 10. Decisões da fatia 1.1 (16/12/2026)

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Id das empresas | UUID v7 gerado no banco (PostgreSQL 18) | Não adivinhável e indexa bem |
| Migrações | dbmate, SQL puro, só para frente | RLS, papéis e restrições ficam claros em SQL |
| Acesso ao banco | `pg` atrás de um único `comEmpresa()`; contexto por `set_config` local à transação, `RESET ALL` ao devolver a conexão | Impede vazamento de empresa entre requisições |
| Papéis | `zapat_owner` (dono, migrações) e `zapat_app` (aplicação, sem poder de desligar RLS) | R2 garantida pelo banco, não só pelo código |
| RLS | ENABLE + FORCE em toda tabela com `empresa_id`, política única `isolamento_empresa` | Falha fechada: sem empresa definida, nada aparece |
| Ferramentas | pnpm, TypeScript strict, Vitest, Biome | Detalhes em `docs/banco.md` e `README.md` |

## 11. Decisões da fatia 1.2a (16/12/2026)

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Senha | Mínimo de 8 caracteres (máx. 128), recusa de ~3.400 senhas comuns, Argon2id | Decisão do Felipe; a lista e o bloqueio compensam o tamanho menor |
| Verificação em duas etapas | Adiada para fatia curta antes do piloto, obrigatória para a equipe Axiordos | Exige segredo cifrado no OCI Vault |
| Contas | Um e-mail = uma conta = uma empresa | Login simples e seguro |
| Cofre de acesso | Schema `plataforma` fora do RLS; a aplicação só usa funções fechadas do banco | O login acontece antes de saber a empresa |
| Força bruta | 10 tentativas por e-mail e 30 por IP em 15 min, reservadas de forma atômica antes de conferir a senha | Pedidos simultâneos não furam o limite |
| Redefinição | Link de uso único de 30 min; 3 pedidos por conta e 10 por IP por hora; redefinir derruba todas as sessões | Também impede sessão aberta com a senha antiga |
| Sessão | Cookie `__Host-`, guardada no banco só como hash; dono/funcionário 3 dias sem uso ou 14 no total; admin 2 h ou 12 h | Revogável e simples |
| Painel | Fastify com páginas no servidor, sem JavaScript, design system Axiordos sem o latão | Menos superfície de ataque |
| Produção | Exige `AMBIENTE=producao`, e-mail SMTP, https e `TRUST_PROXY` com número de saltos | Evita rodar com configuração de desenvolvimento por esquecimento |

## 12. Decisões da fatia 1.2b (16/12/2026)

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Auditoria | Tabela `public.auditoria` (empresa, ator, tabela, registro, ação, antes e depois em JSON), preenchida por um trigger genérico `app.auditar()` em `empresas`, `servicos` e `horarios_funcionamento`; a aplicação só pode ler e inserir, nunca alterar nem apagar | Cumpre "quem, quando, o quê" (seção 6) sem depender de cada tela lembrar de registrar |
| Ator da auditoria | `comEmpresa(empresa, fn, { atorId })` grava a conta da sessão em `app.ator_id`, só dentro da transação. Administrador atuando: o ator é o administrador | Um só ponto de entrada; não vaza entre usos do pool (testado) |
| Salvar sem mudar | Não gera linha de auditoria (nem apaga e recria horários iguais) | Histórico só com mudança de verdade |
| Quem configura | Dono da empresa, ou administrador Axiordos atuando nela. Funcionário recebe 403 em toda rota de configuração. Administrador sem empresa em atuação é levado a `/admin` | Funcionário vê só a própria agenda (seção 1) |
| Empresa da requisição | Sempre da sessão (`empresaEfetiva`), nunca do corpo nem da URL; id de serviço de outra empresa dá 404 | Reforça a R2 além da RLS |
| Serviço | Nunca se apaga: desativa e reativa. Nome único por empresa sem diferenciar maiúsculas (inclui desativados). Descrição opcional. Duração de 5 a 720 minutos | Histórico e agenda futura precisam do serviço antigo |
| Preço | Inteiro em centavos no banco e no código; de R$ 0,00 a R$ 1.000.000,00. Na tela vale `90`, `90,5`, `90,50`, `1.234,56` (com ou sem `R$`); mais de 2 casas, ponto como decimal (`90.50`), negativo e texto são recusados | R13: nunca ponto flutuante. `90.50` é ambíguo com milhar, então pedimos a vírgula em vez de adivinhar |
| Horário de funcionamento | Por dia da semana (0 = domingo), até 2 intervalos por dia, de 00:00 a 23:59. Salvar substitui a semana inteira numa transação que trava a empresa. Início antes do fim e sem sobreposição, validado no backend e de novo por trigger no banco; intervalos que só se encostam (12:00 e 12:00) são aceitos | Base da R3 na fatia 1.3 |
| Fuso horário | A tela oferece a mesma lista curta da criação da empresa (6 fusos do Brasil); uma empresa criada com outro fuso pode salvar sem trocá-lo | Evita fuso digitado errado |
| Direitos em `empresas` | O app só altera `id`, `nome`, `endereco` e `fuso_horario` (GRANT por coluna); `ativo` e `criado_em` ficam fora | `id` fica na lista para a RLS continuar recusando a troca de empresa; `ativo` será a chave de suspensão |
| Limite conhecido | `app.ator_id`, como `app.empresa_id`, é variável de transação: SQL arbitrário como `zapat_app` poderia forjá-lo | Mesma regra da RLS: todo SQL é parametrizado e nunca vem do usuário |
| Pendências | Tela para o dono consultar a auditoria (não está na fatia) e prazo de retenção da auditoria | Ficam para fatias seguintes |

## 13. Decisões da fatia 1.3a (banco da agenda, 16/12/2026)

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Profissional | Tabela própria, sem login nesta fatia. Nunca se apaga: desativa e reativa. Não desativa com agendamento futuro ativo | Histórico e agenda futura precisam do profissional antigo |
| Quem faz o quê | Tabela `profissionais_servicos`. Ao criar um profissional, todos os serviços ativos vêm marcados, a menos que se passe a lista | Cada profissional faz só alguns serviços |
| Escala | Sem escala própria por profissional: todos seguem o funcionamento da empresa. Folga vira compromisso pessoal | Menos regra; cobre o piloto |
| Antecedência | `empresas.antecedencia_min`, de 0 a 10080 minutos, padrão 60, vale também no painel | Decisão do Felipe |
| R1 | Restrição de exclusão `btree_gist` em (empresa, profissional, período `[)`) para status ativos. Encostar pode. FKs compostas `(empresa_id, id)` em tudo | O banco garante mesmo com pedidos simultâneos |
| R3 | O banco garante funcionamento, pausa, compromisso pessoal e profissional ativo (trigger com a trava do profissional). O backend garante, na mesma transação, antecedência, passado, horizonte de 180 dias, serviço ativo e profissional que faz o serviço | O que depende de "agora" não cabe em restrição |
| R10 | Sem DELETE (nem para o dono do banco). UPDATE só de `status` e `motivo_cancelamento`, só de ativo para cancelado ou remarcado. Remarcar encerra a linha antiga e cria outra ligada a ela, com o mesmo serviço, cliente, duração e preço original | Histórico completo e auditável |
| Ator | `exigir_ator` nas 4 tabelas novas: gravar sem `atorId` dá 42501. Nas tabelas antigas continua opcional | Toda mudança da agenda tem autor |
| Preço | Copiado do serviço ao marcar (`preco_centavos`, inteiro). Mudar o serviço depois não muda o agendamento | R13 e histórico |
| Fuso e verão | Conversão de hora local para instante só no PostgreSQL (`AT TIME ZONE`). Fuso validado no banco (`22023`). Trocar o fuso com agendamento futuro ativo é recusado. Hora inexistente ou repetida segue o PostgreSQL, fixado em teste | Um só lugar faz a conta |
| R12 antecipada | `app.ocupacao` devolve só faixas de tempo; `app.horarios_livres` devolve só (instante, rótulo). O link público (1.3b) só pode usar essas funções | Título, descrição e cliente nunca saem |
| Concorrência | Ordem fixa de travas: empresa, profissional de destino, linha do agendamento. Conferência da agenda em função VOLATILE depois da trava | Sem deadlock e sem retrato velho |
| Erros | Resultados tipados (`ocupado`, `ja_alterado`...). O DETAIL do PostgreSQL (ids e horários) nunca vai para a tela | Não vazar dado de agenda |
| Adiado da 1.2b | Entram: concorrência de horários, fuso validado, ator obrigatório nas tabelas novas. Continua pendente: `24:00` e intervalo que cruza a meia-noite | Os segmentos do piloto não atravessam a meia-noite |
| Limites | Agendamento de 5 min a 12 h e bloqueio de 5 min a 62 dias, em minuto inteiro; horizonte de 180 dias. Telefone do cliente fica fora (exige criptografia por campo; resolvido na 1.3c) | Evita dado absurdo |
| Limites do banco | `TRUNCATE` continua possível para o dono do banco (o app não tem). A garantia de concorrência depende de `READ COMMITTED`; em `REPEATABLE READ` a falha é fechada (erro, nunca sobreposição). VOLATILE é "cinto e suspensório". `profissionais`: UPDATE só em `nome` e `ativo`. Relógio `{ agora }` recusado com `AMBIENTE=producao` | Revisão independente da 1.3a |
| Regras para a 1.3b | Nunca expor `p_ignorar` vindo do usuário, nunca expor `motivo_fora_da_agenda`, nunca importar `agenda.ts` no link público | Não vazar a agenda (R12) |
| Casos limite | Remarcar com o mesmo profissional que deixou de fazer o serviço é permitido. Compromisso de dia inteiro não se move quando o fuso muda (fica nos mesmos instantes) | Decididos na implementação; revisar com o Felipe |
| Pendências | Telas (PR 1.3a-painel). Origem de sistema para a secretária gravar sem conta (1.5). Remarcar com serviço já desativado é permitido; trocar de profissional exige que o novo faça o serviço | Decididas na implementação; revisar com o Felipe |

### Telas da 1.3a (PR 1.3a-painel)

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Quem usa | Dono, ou administrador atuando na empresa. Funcionário recebe 403 nas telas novas e continua vendo "Sua agenda (em breve)" | Funcionário só vê a própria agenda, e isso fica para uma fatia futura |
| Empresa e ator | Sempre da sessão. O ator da auditoria é a conta de quem está logado (o administrador, quando ele atua). Id de outra empresa na URL ou no corpo dá 404 | R2 além da RLS |
| Relógio | As telas nunca passam `{ agora }` para o banco. "Hoje" da empresa e a conta de hora local para instante vêm do PostgreSQL (`diaDeHoje`, `instanteLocal`). A tela só formata instantes para mostrar (dd/mm/aaaa e HH:MM no fuso da empresa) | Um só lugar faz a conta; o relógio injetável é só de teste |
| Marcar | Passo 1 por GET (profissional, serviço e dia), passo 2 com os horários livres em botões de opção cujo valor é o instante ISO em UTC. O POST chama `marcar` e revalida tudo. Horário ocupado no meio tempo (ocupado ou sobre compromisso) responde 409 com a lista nova e "Esse horário acabou de ser ocupado. Escolha outro." | Não confiar na tela; o cliente recebe a lista certa sem refazer o passo 1 |
| Cancelar | Página de confirmação por GET, depois POST com motivo opcional (até 500 letras). Sem JavaScript | Evita cancelar sem querer |
| Remarcar | Mesma busca de horários, ignorando o próprio horário (a duração original é mantida). Pode trocar de profissional. "Já foi alterado" e "já começou" dão 409 | Duas pessoas no painel ao mesmo tempo |
| Histórico | Mostra quem (você ou outra pessoa da equipe), quando e o quê, lido da auditoria. Não mostra nome de outra conta, porque as contas ficam no schema `plataforma`, fora do alcance do app | Resumo suficiente para o dono; nome da pessoa fica para quando houver tela de equipe |
| Antecedência | Lista fixa: 0, 15, 30 min, 1, 2, 4, 12, 24 e 48 h. Um valor antigo fora da lista aparece como "valor de hoje" e só muda se o dono escolher outra opção | Linguagem simples; sem campo livre para errar |
| Profissionais | Criar, editar nome e serviços, desativar e reativar. Na criação os serviços ativos vêm marcados. Desativar com horário futuro é recusado e a mensagem diz quantos | Decisão da 1.3a (banco) e pedido do contrato |
| Compromisso pessoal | Hora de início e fim no dia escolhido, ou "o dia inteiro" (meia-noite a meia-noite no fuso da empresa). O texto da tela diz que não aparece para clientes. Cobrir um agendamento é recusado com a mensagem de cancelar ou remarcar antes. Não atravessa a meia-noite (decisão da 1.2b mantida) | Sem 24:00 e sem virada de dia nesta fatia |
| Marcação sem profissional que faça o serviço | A tela de passo 2 avisa e não oferece horários | Evita marcar o que o banco recusaria |
| Remarcar para outro profissional | Se o serviço do horário foi desativado, a tela de remarcar com outro profissional é mais restritiva que o banco: o banco permite remarcar com serviço desativado, a tela não oferece horários para outro profissional nesse caso | Decidido na implementação; revisar com o Felipe |
| Horário fora da grade | A tela oferece só horários de 15 em 15 minutos, mas um POST manual com horário fora da grade (ex.: 10:07), dentro do funcionamento, é aceito. Fixado em teste (`agenda-painel`, G6) | A grade é conforto de tela, não regra; as regras de verdade ficam no banco e no backend |
| Texto com caractere de controle | Cliente, observação, motivo, título, descrição e nome do profissional recusam caractere de controle (NUL e afins) com 400 e mensagem no campo; só observação, motivo e descrição aceitam quebra de linha. A checagem mora em `src/dominio/texto.ts` e vale também na camada db | NUL derrubava a requisição com erro 500 |
| Horário de verão: pendências | Hora ambígua (repetida na saída do verão) aparece duas vezes com o mesmo rótulo "HH:MM", sem aviso; hora inexistente (pulada na entrada) vira o instante que o PostgreSQL escolher, sem aviso na tela. Fica pendente: rótulo que diferencie as duas e aviso ao criar compromisso com hora inexistente ou ambígua | Só afeta empresas em fuso com horário de verão; o piloto usa São Paulo (sem verão) |
| Pendências | Telas de busca por cliente, calendário da semana e do mês, bloquear vários dias de uma vez, nome de quem fez cada ação no histórico, link público (1.3b) | Fora do pedido desta fatia |

## 14. Decisões da fatia 1.3b (link público de horários, 16/12/2026)

| Tema | Decisão | Motivo |
| --- | --- | --- |
| O que o link faz | Só mostra horários "livre" e "indisponível". Não marca. Aviso fixo: "Para marcar, fale com o estabelecimento." (D5) | Marcar pelo link exige confirmação e identificação do cliente, que ficam para a 1.4 (WhatsApp). **Mudou na 1.3d (seção 16):** com a opção "permitir marcar" ligada, o link marca |
| Horizonte | 60 dias (de hoje a hoje + 59), mostrados uma semana por vez, com "Semana anterior" e "Próxima semana" por parâmetro GET (`semana=0` a `8`) e o dia por `dia=AAAA-MM-DD`. Tudo sem JavaScript | 60 horários de uma vez não cabem numa tela de celular |
| Passos | Serviço, profissional (pulado se só um faz o serviço), dia, grade. Cada passo é um link; parâmetro inválido ou de outra empresa é ignorado | O estado fica na URL e a página continua simples |
| Endereço e descrição | A página não mostra endereço da empresa nem descrição do serviço (D3). Mostra nome do negócio, serviço (nome e duração), profissional e, só se o dono ligar, o preço | Menos dado exposto; R12 |
| Preço | Só com "Mostrar preços no link" ligado, valor vindo do banco (`empresaDoLink`), nunca da URL. Desligado por padrão | Decisão do dono, por empresa |
| Limite | 60 pedidos a cada 5 minutos por IP (IPv6 por /64), contado antes de procurar o código; 429 com `Retry-After` (D4) | Conter varredura de códigos e raspagem |
| Endereço do link | A página é do próprio sistema, no mesmo endereço base do painel: `PAINEL_URL_BASE` + `/agendar/<codigo>` (D6). O código tem 128 bits, fica em claro numa tabela que o app não lê (D1) e religar volta o mesmo endereço (D2) | Sem domínio novo agora; nunca o domínio de outro sistema |
| Marca | Título e cabeçalho são o nome do negócio; "Horários por Axiordos" só no rodapé, sem logo (D7) | Página do cliente final, não da Axiordos |
| Buscadores e cache | `noindex` no meta e em `X-Robots-Tag` de toda resposta, `Cache-Control: no-store`, nenhum cookie, nenhum recurso externo, código mascarado no log (`/agendar/[codigo]`) | O link só é conhecido por quem o recebeu |
| 404 | Código que não vale, por qualquer motivo, dá o mesmo 404 do sistema, byte a byte | Não revelar se um código existiu, foi desligado ou trocado |
| Tela do dono | `/painel/link`: ligar, desligar, religar, copiar o endereço, "Gerar novo endereço" (confirmação e depois POST) e a caixa "Mostrar preços no link". Dono ou administrador atuando; funcionário recebe 403. O ator da auditoria é a conta da sessão e o código nunca vai à auditoria | Padrão das telas de configuração |
| R12 | Varredura de marcadores em título e descrição de compromisso, cliente, observação, motivo de cancelamento, descrição de serviço, endereço, profissional e serviço inativos e dados de outra empresa, em corpo, cabeçalhos e log de todas as respostas; compromisso pessoal e agendamento no mesmo horário dão resposta idêntica byte a byte | A regra inviolável tem teste (seção 8) |
| Pendências | Botão de WhatsApp no link e marcação pelo cliente (1.4); limite por IP em memória vale por processo (com réplicas, vai para o proxy); UUIDv7 de serviço e profissional na URL revela a data de cadastro (risco baixo) | Registrado para as próximas fatias. O custo de ~0,6 s da grade do dia era JIT do PostgreSQL (estimativa de 1000 linhas por função de tabela); resolvido com `jit=off` no pool do app (`src/db/pool.ts`, teste `pool-jit`) |

## 15. Decisões da fatia 1.3c (criptografia por campo, 16/12/2026)

Detalhes técnicos e limites conhecidos em `docs/banco.md`, seção "Criptografia por campo".

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Onde se cifra | Na aplicação (Node, `node:crypto`, AES-256-GCM, sem dependência nova). O banco guarda só bytes cifrados | A chave fica fora do banco: dump, backup, superusuário e SQL do banco não leem o texto. Cumpre a seção 6 (criptografia por campo em telefones) |
| Chave por empresa | Uma chave de dados (DEK) por empresa, guardada embrulhada pela chave mestra em `plataforma.chaves_empresa`; as chaves de uso (campos e índice cego) saem dela por HKDF | Empresa a empresa: uma chave vazada ou destruída não afeta as outras; rotacionar a mestra reembrulha poucas linhas e não toca nos dados |
| Chave mestra | Variável de ambiente `CHAVE_MESTRA` (base64 de 32 bytes) até a 1.6; OCI Vault depois, atrás da mesma interface (`ProvedorChaveMestra`). A aplicação não sobe sem ela. Rotação com `pnpm chave:rotacionar`, sem parar o sistema | A seção 6 prevê o OCI Vault, que só chega na 1.6; a interface isola a troca. Subir sem chave gravaria ou leria dado errado |
| O que se cifra | Telefone (nova tabela `clientes`, com nome e telefone cifrados e índice cego HMAC do telefone), `agendamentos.cliente_nome` e `agendamentos.observacao` | São dado pessoal do cliente final. A auditoria guardava nome e observação em claro; agora guarda o cifrado (hexadecimal) |
| Motivo de cancelamento | `agendamentos.motivo_cancelamento` também cifrado (aprovado pelo Felipe no plano) | Texto livre que pode conter dado pessoal ou de saúde; vai também para a auditoria |
| Migração dos agendamentos | A migração `20261221000002` exige `agendamentos` e a auditoria deles vazios (`agendamentos_com_dados`); não converte dados | Só há dados de teste, e converter exige a chave mestra, que não está no banco. Com dados, recria-se o banco de desenvolvimento |
| Validação do conteúdo | Continua no backend (sem espaços nas pontas, não vazio, sem caractere de controle, tamanho em caracteres); o banco só confere o formato cifrado (primeiro byte e tamanho) | O banco não enxerga mais o texto. Regra da seção 5: o backend valida tudo |
| Telefone e índice cego | Telefone normalizado para E.164 antes de cifrar; índice `HMAC-SHA256` por empresa; um cliente por telefone (`UNIQUE` e `acharOuCriarCliente` simultâneo seguro) | Achar o cliente pelo número sem decifrar nada e sem duplicar |
| Remarcar | Copia os bytes cifrados, sem decifrar; o id do registro não entra na amarração (AAD) da cifra | Remarcar cria linha nova com o mesmo cliente; amarrar ao id impediria a cópia. Risco residual registrado em `docs/banco.md` |
| Cofre e transação | A chave da empresa é obtida **antes** de `comEmpresa`, nunca dentro; a leitura também cria a chave | Chave criada dentro de uma transação desfeita sumiria e deixaria os dados ilegíveis; esperar o cofre dentro da transação pode travar o pool |
| Dado que não decifra | `ErroAgenda("dado_ilegivel")` (e `ErroCliente`): erro, nunca texto parcial. Na tela vira a página genérica de erro; nada de bytes nem texto no log | Falhar fechado: copiar dado de outra empresa ou adulterá-lo não mostra nada |
| Link público (R12) | Não importa cifra, chave mestra, cofre nem clientes, e não ganha acesso a dado cifrado (teste de fronteira) | O link só mostra "livre" e "indisponível" |
| Testes existentes | Adaptados só os da lista fechada aprovada (ajudantes da agenda, `agenda-banco`, `agenda-historico`, `configuracao-painel`, `agenda-painel`, `link-r12`, mais um dado de preparo em `link-banco` por causa do motivo cifrado; no PR A, `plataforma-catalogo` ganhou a tabela e as funções novas). Nenhuma asserção de R1, R3, R10 ou R12 foi afrouxada | Os dados de teste agora precisam ser cifrados; as regras seguem testadas |
| Limites conhecidos | Tamanho do texto não escondido; id do registro fora da amarração; `zapat_app` lê a DEK embrulhada e pode plantar chave inválida para empresa sem chave (negação de serviço, não vazamento); índice cego sempre da DEK de menor versão; destruir chave não apaga backups antigos; perder a chave mestra é perder os dados | Registrados em `docs/banco.md` para a revisão e para o piloto |
| Pendências | OCI Vault (1.6) e cópia segura da chave mestra; cifrar conversas e orçamentos quando existirem; título e descrição de compromisso pessoal e nomes de profissional e serviço seguem em claro; tela de erro específica para dado ilegível | Fora do escopo da fatia; revisar com o Felipe |

## 16. Decisões da fatia 1.3d (marcar pelo link, 16/12/2026)

Detalhes técnicos em `docs/banco.md`, seção "Marcar pelo link". Aprovadas pelo Felipe em 16/12/2026: as 8 decisões do briefing e as 5 recomendações do plano técnico. Esta seção cobre o banco e as regras (PR A) e, abaixo, as telas e rotas públicas (PR B).

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Opção do dono | `permitir_marcar` no link, **desligada por padrão**; só liga o dono ou administrador, com auditoria | O link nasceu só de consulta; marcar é mudança de comportamento que o dono escolhe |
| Código de gestão | 128 bits, só o SHA-256 no banco; vale para ver, cancelar e remarcar o agendamento. Cada remarcação gera código novo | Quem marcou não tem conta; o código é a prova de posse. Hash: banco vazado não revela códigos |
| Gestão depende do endereço e da opção | Gerar novo endereço, desligar o link ou desligar "permitir marcar" invalida **de vez** os códigos de gestão existentes; religar **não** os revive (só vale o código criado depois). Implementado por `gestao_valida_desde` (veja `docs/banco.md`, "Invalidação dos links de gestão") | Quem controla o endereço controla o acesso; o dono revoga tudo de uma vez, sem risco de um código antigo voltar |
| Aviso de privacidade | "Seu nome e WhatsApp ficam guardados com criptografia por <negócio> e são usados só para os seus agendamentos." | Transparência (LGPD) no ponto em que o dado é pedido |
| Limite por IP | 5 marcações por hora por IP e link (por empresa) | Contém abuso sem exigir cadastro (em memória, por processo: ver riscos residuais) |
| Limite por telefone | No máximo 2 agendamentos futuros de origem `link` por telefone, por empresa | Evita encher a agenda com um número só |
| Ator de sistema | `ATOR_LINK_PUBLICO` (`...0001`) grava tudo que o link faz; trigger impede que o ator do link grave origem diferente de `link` e que `link` seja gravada por outro ator | A auditoria distingue o cliente do link de uma conta; não se forja a origem |
| Cliente | O telefone achado ou criado em `clientes` (índice cego) liga o agendamento (`cliente_id`); o link cifra nome e telefone e **nunca decifra** | Mesmo cliente em canais diferentes; R12 e a regra do cofre preservadas |
| Resposta única (R12) | Toda recusa de marcar é `{ ok: false }` sem motivo e toda recusa de horário na agenda (remarcar incluído) é o mesmo "indisponível"; os únicos motivos de remarcar e cancelar são `fora_do_prazo` e `ja_alterado`, do próprio agendamento do cliente. Código inválido, link desligado, código de gestão invalidado e outra empresa dão a mesma resposta (404) | Não revelar horário ocupado por compromisso, bloqueio, prazo ou cadastro |
| Janela de marcação | Mesma da grade pública: do dia de hoje até hoje + 59 dias, passo de 15 minutos, mesmo predicado `app.horarios_livres`, só de empresa ativa. Um início fora de agora menos 1 dia até agora mais 62 dias é recusado antes do banco | A grade e a marcação não podem divergir |
| Cancelar e remarcar | Prazo mínimo igual ao de antecedência da empresa; remarcar só para o mesmo serviço e duração; sem motivo guardado. `fora_do_prazo` e `ja_alterado` dizem respeito só ao PRÓPRIO agendamento do cliente (a partir do código de gestão dele); nunca revelam nada da agenda da equipe | Proteger o profissional; manter o link sem texto livre; R12 |
| Idempotência | Repetir o mesmo pedido (mesmo código novo) devolve o mesmo agendamento, inclusive em duplo clique simultâneo | O cliente com internet ruim não duplica nem recebe erro |
| Recusa não destrói a transação | `SAVEPOINT` por tentativa | Evita derrubar a conexão a cada recusa e desfaz o cliente novo |
| Testes existentes | Só `plataforma-catalogo` (C2d) e `link-fronteira` (F2) ganharam itens nas listas (funções novas, arquivos novos). Nenhuma asserção de R1, R2, R3, R10, R12 ou cifra foi afrouxada | Os arquivos e funções novos entram nas listas de controle |
| Riscos residuais aceitos | Limite por IP em memória vale por processo; o código de gestão, se vazado, permite cancelar e remarcar aquele agendamento; nome e telefone do cliente ficam acessíveis ao dono (é o negócio dele) | Registrado e aceito pelo Felipe |
| Pendências | Ver "Telas e rotas públicas (PR B)", logo abaixo | PR A entregou banco e regras; o PR B, as telas |

### Telas e rotas públicas (PR B)

Código: `src/web/rotas/link-marcacao.ts` (rotas), `src/web/link-pagina.ts` (peças de HTML da grade, usadas também pela remarcação), `src/web/rotas/link-painel.ts` e `painel.ts` (dono), `rotas/agenda.ts` (selo, WhatsApp, histórico).

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Rotas | `GET/POST /agendar/<codigo>/marcar`; `GET /agendar/<codigo>/horario/<token>` (gestão); `GET/POST .../cancelar`; `GET .../remarcar` (grade) e `GET/POST .../remarcar/confirmar`. Toda requisição: limite de visitas, nos POST de marcar e remarcar o limite de marcações, formato do código, `marcacaoDoLink` (nulo = 404 padrão), só então o resto | Ordem do plano: nada vai ao banco antes dos limites |
| Opção desligada | Todas as rotas novas dão o 404 do sistema, byte a byte; a grade fica igual à de antes (texto, sem links, aviso "Para marcar, fale com o estabelecimento.") | D3 |
| Grade com a opção ligada | Cada horário livre vira link para a revisão (`servico`, `profissional`, `dia` e `inicio` em ISO UTC); "indisponível" continua texto com o mesmo HTML; aviso "Toque num horário livre para marcar." | Mesmo predicado da marcação (R3) |
| Revisão | Serviço, profissional, dia e hora vindos do banco (a hora vem da própria grade do dia); nome e WhatsApp; aviso de privacidade fixo; campo isca `site` fora da tela por CSS (`pn-isca`); `pedido` (código de gestão) nasce aqui; sem `_csrf` e sem cookie | D4, D8 e duplo clique |
| Formulário público | Sem cookie em nenhuma resposta. `semTokenCsrf` (nova opção de rota) pula só o `_csrf`; a checagem de origem (`Origin`/`Sec-Fetch-Site`) continua, para o site de fora não usar o IP das vítimas contra o limite por IP. Só `application/x-www-form-urlencoded`, até 16 KB | Não há credencial ambiente a forjar |
| Recusa neutra | Corpo, status (409) e cabeçalhos idênticos para ocupado, compromisso pessoal, fora do horário, pausa, passado, longe demais, limite do telefone, isca e pedido malformado; só o link de volta depende de serviço, profissional e dia pedidos já validados nas listas públicas. A revisão (GET) de horário que não vale é uma página 200 também idêntica | R12 |
| Dado inválido | Nome ou WhatsApp inválido num horário ainda livre: 400 e o formulário de volta com o que foi digitado (só nesse corpo). Em horário que não está livre: a recusa neutra (o 400 não revela mais que a grade pública) | R12 |
| Limite de marcações | 5 por hora por IP e link (IPv6 por /64), em memória, `consumir(ip, codigo)`; isca e falhas também gastam; 429 com `Retry-After` e a mesma página da grade, antes de qualquer consulta ao banco. Visitas seguem o limite da grade (60 em 5 min) | D2 |
| Resposta ao marcar | Sempre 303 para `/agendar/<codigo>/horario/<token>?confirmado=1` (POST, redirect, GET); duplo clique devolve o mesmo 303. Telefone novo ou existente: mesma resposta e mesma página | D5 |
| Gestão | 5 estados (ativo, só leitura, passado, cancelado, remarcado); só o estado ativo tem botões; a faixa "Guarde este link" mostra o endereço completo em texto. Nunca nome nem telefone | D7 |
| Cancelar e remarcar | Cancelar: confirmação (GET) e POST; fora do prazo e já alterado dão 409 com texto próprio do agendamento do cliente. Remarcar: grade com o mesmo serviço (o cliente pode trocar de profissional), revisão "de X para Y", POST com 303 para o link novo (`?remarcado=1`). Serviço desativado ou com outra duração: "fale com o estabelecimento" | Plano 6.3 |
| Erro inesperado | Página 500 genérica; o log leva só o tipo e o código (`ErroLinkMarcacao` e seu código `erro_interno`), nunca mensagem nem causa | R9 |
| Log | `REDACT` ganhou `whatsapp`, `telefone`, `nome` e `pedido` (e `*.`); o caminho `/agendar/...` sai como `/agendar/[codigo]` (cobre o token de gestão) | Dado pessoal e credencial fora do log |
| Painel | `/painel/link`: caixa "Permitir marcar pelo link" (POST `/painel/link/marcar`, só dono ou administrador atuando), aviso de que desligar a opção, gerar endereço novo ou desligar o link mata os links dos clientes (também na confirmação de "Gerar novo endereço"), contagem do dia. Início do painel: "Hoje: X agendamentos feitos pelo link" (singular para 1), visível com a opção ligada ou X > 0 | D3 e D6 |
| Agenda do painel | Selo "pelo link" na lista, WhatsApp formatado e "Marcado pelo link" no detalhe, histórico "pelo cliente, no link" | Dono vê quem marcou |
| Testes existentes | Além de `plataforma-catalogo` e `link-fronteira` (PR A), só ganharam itens novos: F4 (campo `dia` na lista de campos do corpo), `web-protecao` (PX1) e `web-limite-ip` (L2). Nenhuma asserção foi afrouxada | Lista fechada |
| Fronteira da plataforma | `Executor`, `ErroPlataforma` e `ErroEmpresaInexistente` saíram para `src/db/erros-plataforma.ts` (que não importa nada do projeto; `plataforma.ts` reexporta). Assim o cofre e os clientes não importam mais `plataforma.ts`, e o F4 (nenhuma `plataforma.ts` no grafo da rota) vale inteiro, sem afrouxar | O plano pedia F4 estrito e, ao mesmo tempo, que a marcação usasse cofre e clientes |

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

## 18. Decisões da fatia 1.5a (secretária com simulador, 17/12/2026)

A 1.5 foi dividida: a 1.5a (secretária conversando, testada pelo simulador do painel) veio antes da 1.4 (WhatsApp), que depende do Meta Business. Plano técnico aprovado pelo Felipe em 17/12/2026 com as 14 recomendações, entregue em 3 PRs: A banco e regras (PR 14), B cérebro (PR 15), C telas e suíte. Detalhes técnicos em `docs/banco.md`, seção "Secretária (fatia 1.5a)".

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Ordem | 1.5a antes da 1.4; a secretária recebe e devolve texto por uma porta de canal (`src/secretaria/canal.ts`) | A 1.4 depende do Meta Business; a 1.4 só liga o WhatsApp na porta |
| Modelos | Haiku 5.5 padrão, sobe para o Sonnet 5.5 pelos gatilhos da seção 17 (M2), uma vez, até o fim da janela de 24 h | Seção 17 |
| SDK | `@anthropic-ai/sdk` 1.22.0 fixo; só `modelo-anthropic.ts` importa o SDK | Fronteira única, auditável |
| Quem grava | O backend é a trava: R1, R3, R4, R5 conferidas no banco e no código, nunca pelo modelo (M6) | O modelo erra calado |
| Confirmação (R5) | Resumo com hora e dia, "sim" claro na mensagem seguinte, proposta vale 15 min; vale para marcar, remarcar e cancelar | Pergunta 6 e 12 |
| Limite por telefone | Até 4 agendamentos futuros pela secretária; acima, chama o dono | Pergunta 11 |
| Orçamento e desconto | Não faz; chama o dono (até a 2.1a; ver seção 21) | R4 e D5 |
| Chamar o dono (R8 parcial) | Conversa fica "precisa do dono" e calada até o dono liberar; a caixa de conversas fica para depois | Pergunta 5 |
| R7 | Fixa no prompt e na guarda de saída; o dono não desliga | Premissa R7 |
| Agendamentos do simulador | Reais, com selo "teste"; telefone fictício `+99900...` | Pergunta 4 |
| Histórico ao modelo | Conversa inteira da janela de 24 h, limite de 40 mensagens do cliente; histórico só cresce | Pergunta 7 (cache e raciocínio preservado) |
| Aviso das guardas | Vai como mensagem `system` no meio da conversa (aprovado pelo Felipe em 17/12). A resposta barrada não entra no histórico; o turno que termina com o aviso por último fecha com a mensagem entregue ao cliente (ou com "(resposta anterior não enviada)" se nada foi entregue) | Regra da API: `system` só depois de `user`; a mensagem de sistema é o canal do operador, que o cliente não forja |
| LGPD no simulador | Aviso fixo: "As mensagens deste teste são enviadas ao Claude, da Anthropic, nos Estados Unidos, para gerar as respostas. Não escreva dados reais de clientes." | Pergunta 8 |
| Limite do simulador | 100 mensagens de teste por empresa por dia, mais o teto de R$ 0,50 por conversa; não conta na cota do plano | Pergunta 9 |
| Cota do plano (R11) | Mecanismo pronto (contagem, avisos de 80 % e 100 %, excedente); a tela da cota vem na 1.6 | Pergunta 10 |
| Recusa do Sonnet | Fallback do servidor só no Sonnet; recusa de novo chama o dono | Pergunta 13 |
| Custo | Nano-dólar e microcentavo, sempre inteiros (R13); em reais com 4 casas só para o administrador atuando; o dono recebe 404 nas telas de custo | Pergunta 14 |
| Telas | Configuração (nome, tom, preços, informações do negócio), simulador, avisos, contagem no início do painel, selo "pela secretária" na agenda; só dono ou administrador atuando (funcionário 403) | Plano, seção 12 |
| Suíte real | `pnpm secretaria:suite`, 22 roteiros, modos `so_haiku`, `so_sonnet`, `haiku_com_subida`; flags `--esforco` e `--aviso` para comparar esforço e aviso; nunca roda no CI | M10 |
| Pendente | Modo `haiku_esforco` (troca de esforço por mensagem, aprovado em 17.5 item 4) ainda não implementado: entra depois da primeira medição real | O PR C mede primeiro com esforço fixo por conversa |
| Testes existentes alterados | PR B: o teste de fronteira do PR A (aprovado). PR C: 3 testes que afirmavam que `system` era papel inválido passaram a usar `tool` como inválido e o aviso como `system` (consequência direta da decisão aprovada) | Lista fechada |

## 19. Decisões da fatia 2.5a (financeiro: banco e regras, 17/12/2026)

Primeira fatia da etapa 2: o financeiro simples do dono (entradas, saídas, contas a pagar, balanço do mês), só banco, regras e testes; rotas e telas vêm na 2.5b. Plano aprovado pelo Felipe em 17/12/2026, com três decisões: o desfazer grava o estorno com a data do lançamento original; as categorias são prontas e fixas (o dono só cria e desativa as dele); o agendamento do simulador aparece em "Atendimentos de hoje" com o selo "teste", mas não pode ser recebido. Detalhes técnicos em `docs/banco.md`, seção "Financeiro (fatia 2.5a)".

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Tabelas | `lancamentos`, `categorias_financeiras`, `contas_fixas`, `contas_avulsas` e `financeiro_config`, todas com RLS, ator e auditoria; só `lancamentos` não tem UPDATE | Cada tabela só altera o que a regra permite |
| R13 | Centavos inteiros de 1 a R$ 1.000.000,00 por lançamento; taxa do cartão em pontos-base inteiros (1,99 % = 199, de 0 a 20 %); soma em `bigint` com conversão segura | Nenhuma conta com ponto flutuante |
| R14 | `lancamentos` só tem INSERT; o trigger recusa UPDATE e DELETE até para o dono do banco | Erro se corrige com estorno, nunca apagando |
| Desfazer | O estorno copia o original, conta com o sinal trocado e leva a data do original (o dia em que se desfez fica em `criado_em` e na auditoria); não se desfaz duas vezes nem se desfaz o desfazer | Pergunta 1 do Felipe; o balanço do mês fecha em zero |
| Taxa do cartão | Gerada na mesma transação da entrada, com o valor conferido pelo banco; desfazer a entrada desfaz a taxa; taxa em branco, zero ou que arredonda a zero não desconta; o lançamento antigo guarda a taxa que valia | A taxa é parte da entrada e não pode divergir |
| Coluna `vez` | Um pagamento ativo por atendimento, por conta fixa e mês e por conta avulsa; desfazer libera e o seguinte é a vez 2 | Dois cliques ao mesmo tempo nunca pagam duas vezes |
| Contas | Conta fixa é molde: nada é gravado antes do "Paguei"; o estado da conta avulsa (aberta, atrasada, paga, cancelada) é derivado dos lançamentos | Sem estado duplicado para ficar desencontrado |
| Categorias | As prontas são chaves fixas no código e no CHECK do banco; as do dono ficam em tabela e só se criam, renomeiam e desativam; nome igual ao de uma pronta é recusado | Pergunta 2 do Felipe |
| Balanço | Por caixa, sempre calculado, nunca guardado; vale a data local do lançamento e o mês do fuso da empresa; "saiu" não inclui a retirada do dono | O dono olha o dinheiro que entrou e saiu no mês |
| R15 | Garantida no serviço (`Solicitante`), antes de qualquer consulta; a rota e a guarda (`exigirFinanceiro`) vieram na 2.5b-1 (seção 20) | O banco não conhece o papel |
| Atores de sistema | O link público e a secretária não gravam no financeiro (barrados no banco) | Só conta de pessoa mexe em dinheiro |
| Cifra | Descrição do lançamento, motivo do desfazer e descrição da conta avulsa são cifrados; nomes de categoria e de conta fixa ficam em claro | Texto livre pode ter dado pessoal; nomes aparecem em listas e filtros |
| Auditoria | As cinco tabelas auditam; toda leitura de auditoria para funcionário precisa filtrar essas tabelas | Senão a auditoria vaza valores |
| Atendimentos de hoje | Lista só de leitura dos confirmados do dia, com o que já foi recebido; atendimento do simulador aparece com o selo "teste" e não pode ser recebido (`agendamento_de_teste`) | Pergunta 3 do Felipe; dinheiro de teste não é real |
| Limites conhecidos | R15 não é do banco; `app.ator_id` forjável por SQL arbitrário e dono do banco pode desligar triggers; atendimento remarcado depois de recebido pode ser recebido de novo; fixas e avulsas do balanço são lidas em consultas separadas | Registrados em `docs/banco.md` |

## 20. Decisões da fatia 2.5b-1 (financeiro: telas do dia a dia, 17/12/2026)

Segunda fatia do financeiro: as telas que o dono usa todo dia, sobre o serviço da 2.5a. Plano técnico aprovado pelo Felipe em 17/12/2026 com as três recomendações da seção 13 do plano, entregue num PR com um commit por etapa. Detalhes técnicos em `docs/banco.md`, subseção "Financeiro, telas do dia a dia (fatia 2.5b-1)".

As três decisões do Felipe:

1. **Toque duplo em "Entrou dinheiro" e "Saiu dinheiro":** chave do pedido no banco. Cada formulário leva um número único e o banco recusa o repetido (migração `20261227000001_financeiro_pedido.sql`). Só o banco garante contra toques simultâneos e contra o reinício do servidor.
2. **O ajuste do Recebido contradizia um teste antigo:** mudou-se só a data do atendimento semeado nesse teste (de hoje para ontem). Ele continua provando "valor corrigido e data informada". Foi a única linha alterada em teste existente.
3. **Recebido de um atendimento de outro dia ("ver outro dia"):** a data vem marcada com o dia do atendimento. O dinheiro conta no dia em que entrou (regime de caixa); com "hoje", um atendimento de 31/12 marcado em 02/01 cairia em janeiro. O dono pode trocar a data.

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Rotas | 15 rotas em `/painel/financeiro*` (9 GET e 6 POST), todas com `{ preHandler: exigirFinanceiro }` escrito na própria rota; depois de gravar, 303 com `?ok=<chave fixa>` (a URL nunca leva texto livre) | O teste de varredura confere o guarda de cada rota; recarregar a página não grava de novo |
| Guarda (1ª camada) | `exigirFinanceiro`: sem sessão vai para `/entrar`; administrador sem empresa em atuação vai para `/admin`; funcionário, papel desconhecido e dono sem empresa recebem o MESMO 404 de um endereço que não existe (função única `paginaNaoEncontrada()`, igual byte a byte, em GET, HEAD e POST) | Com 403 o funcionário descobriria que a página existe |
| Segunda camada | Se um dia alguém esquecer o guarda, o serviço da 2.5a recusa antes do banco (`sem_acesso`) e o tratador de erro do plugin devolve o mesmo 404; qualquer outro erro vira a página 500 "Algo deu errado", sem o texto do erro | Dupla trava; a varredura confere cada rota para a segunda camada não esconder um guarda esquecido |
| Onde fica o guarda | `src/web/guarda-financeiro.ts` (e não em `guardas.ts`, como o plano previa) | O teste FP6 da 2.5a exige que nada alcançado pelo link público e pela secretária importe o domínio do financeiro, e `guardas.ts` é importado pelo link público |
| Empresa | Vem só de `solicitanteDaRequisicao(req)` (a sessão); nunca da URL nem do formulário | R15 e isolamento entre empresas |
| Menu | "Financeiro" logo depois de "Início": o dono passa a ter 9 links, o administrador atuando 10, o funcionário continua sem links | Briefing; conferido em 360 px nas capturas |
| Início | Frase do mês ("Em dezembro entrou R$ X, saiu R$ Y e sobrou R$ Z", ou "faltou" em vermelho), botões Entrou e Saiu, atendimentos do dia com "Recebido", aviso dos atendimentos de ontem sem Recebido e "Para pagar este mês" | Poucas escolhas por tela, texto sem jargão |
| "Hoje" da empresa | Quem diz o dia e o mês é o banco, no fuso da empresa (`hojeDoFinanceiro`), nunca o relógio do servidor | O servidor vive em UTC; às 22h de 31/12 em São Paulo já é 01/01 para ele |
| Entrou e Saiu | Três escolhas à vista (valor, como, do que é); data e anotação ficam em "Mais opções". A lista "do que é" traz as categorias prontas, depois as do dono, e "Taxa do cartão" por último | Briefing: lançar em poucos toques |
| Taxa manual permitida | Lançar uma saída em "Taxa do cartão" é permitido, com o aviso "A taxa das vendas no cartão já sai sozinha. Use só para acertar diferença." | O serviço da 2.5a já permitia; serve para acertar diferença com a maquininha |
| Conferência da taxa | Entrada ou recebimento em cartão com taxa maior que zero abre antes uma página de conferência ("A maquininha fica com R$ 3,99. Para você, entra R$ 76,01.") com Confirmar e Corrigir; nada é gravado sem o Confirmar. Funciona sem JavaScript (campos escondidos). A taxa gravada é a do momento do Confirmar | O dono vê o efeito da taxa antes de guardar |
| Recebido não antes do atendimento | O dia do recebimento não pode ser anterior ao dia do atendimento (`antes_do_atendimento`); o campo de data da tela vai do dia do atendimento até hoje. A regra vale no serviço, não só na tela | Evita dinheiro contado antes de o serviço existir |
| Paguei das contas fixas | Recusa conta que o dono parou de cobrar (`conta_desativada`), mês anterior ao início da conta (`conta_nao_comecou`) e mês além do mês que vem (`mes_adiantado`). A linha da conta é lida com `FOR SHARE` para fechar a corrida com o "parar de cobrar" | O pagamento não pode entrar numa conta desativada |
| Paguei atrasado | O Resultado mostra "Paguei" nas contas fixas por pagar até o mês que vem (para pagar a luz de novembro em dezembro). Pagamento adiantado (mês que vem) não tem botão nesta fatia; o serviço aceita | Briefing |
| "Ver outro dia" | O início mostra de hoje até 7 dias para trás; dia fora desse intervalo volta ao início sem erro | Cobre o esquecimento de poucos dias sem abrir o passado inteiro |
| Toque duplo | Recebido, Paguei e Desfazer já eram protegidos pelo banco (2.5a); Entrou e Saiu ganham a chave do pedido. O segundo toque nunca é erro: volta ao destino com um aviso calmo ("Este atendimento já foi recebido.", "Esta conta já foi paga.", "Isso já foi desfeito.", "Você tocou duas vezes, mas foi guardado uma vez só.") | O navegador mostra a resposta do segundo toque |
| Tudo deste mês e Desfazer | O desfeito aparece riscado, com "desfeito em dd/mm" e o motivo; a linha de estorno não vira item; a taxa da maquininha fica sob a entrada e é desfeita junto. O motivo é opcional ("Lancei errado", "Valor errado", "Cliente não pagou", este só em entrada) | Briefing; o estorno é detalhe interno |
| Resultado do mês | Frase, quanto entrou por forma, para onde foi o dinheiro (barrinhas em classes CSS fixas), sobrou, retirada do dono, contas fixas pagas e por pagar, comparação com o mês anterior e a caixa "Como a conta é feita" | Briefing |
| Palavras proibidas | Nenhuma tela mostra "lançamento", "estorno", "categoria", "débito" ou "crédito" soltos (só "cartão de débito" e "cartão de crédito"), "competência", "conciliação", "plano de contas", "DRE" nem código interno; nenhuma tela tem `<script` nem `style="`. `test/financeiro-textos.test.ts` percorre todas as telas, as de erro e as de aviso | Texto em português claro, para quem não é contador |
| Limite conhecido (R4 do plano) | Uma anotação que não decifra (`dado_ilegivel`) derruba a lista do mês, o resultado e o desfazer com a página 500 amigável, porque o serviço decifra tudo de uma vez | Correção futura no serviço, linha a linha |
| Limite conhecido: corpo de tipo não aceito | Para o funcionário, um POST com tipo de corpo que o servidor não aceita (JSON, multipart) numa rota do financeiro recebe 415, e não o 403 de um endereço inexistente. Revela só que a rota existe; nenhum dado sai. Corrigir exigiria mudar o tratamento global de corpos | Decisão futura, fora desta fatia |
| Limite conhecido: pedido repetido com outro conteúdo | Se a resposta se perde e o dono muda o valor na mesma página antes de enviar de novo, o pedido (mesmo número único) é tratado como toque duplo e o banco mantém o valor do primeiro envio; o aviso calmo "Você tocou duas vezes, mas foi guardado uma vez só." aparece | O pedido não compara conteúdo: é a garantia simples contra gravar duas vezes |
| Testes existentes alterados | Uma linha em `test/financeiro-servico.test.ts` (decisão 2). O teste FP5 e os demais seguiram como estavam | Lista fechada |
| Fica para a 2.5b-2 ("Ajustes") | Telas para criar, editar, parar de cobrar e ativar contas fixas; contas para pagar; "meus tipos de gasto e de entrada" (com as prontas fixas); a taxa da maquininha; o link "Ajustes do financeiro" no início; o aviso "N atendimentos de hoje esperando Recebido" no painel principal. Opcionais: botão para pagar conta fixa adiantada e aviso de "já recebido no horário anterior" (atendimento remarcado). Fora do escopo: gráficos de vários meses, exportar para o contador, comissão, sinal antecipado, saldo de banco, Modo Dono e orçamentos | Até a 2.5b-2 não há como cadastrar contas nem a taxa pela tela (esperado; dito ao Felipe no plano) |

## 21. Decisões da fatia 2.1a (orçamentos, 17/12/2026)

Primeira fatia da etapa 2 do Modo Dono e dos orçamentos: serviços com preço "a partir de" e "sob orçamento", desconto dentro de um máximo, orçamento que o dono aprova no painel e o cliente aceita na conversa, foto do cabelo ou do pedido, tudo testado pelo simulador. Plano técnico aprovado pelo Felipe em 17/12/2026 (09:24) com as 10 recomendações, entregue em três PRs: A banco e regras (migração `20261226000001_orcamentos.sql`), B cérebro (ferramentas, guarda da R4, prompt e laço) e C telas e suíte. Detalhes técnicos em `docs/banco.md`, seção "Orçamentos (fatia 2.1a)". Daqui em diante, "orçamentos ligados" é a decisão tomada na abertura de cada conversa: a empresa tem serviço "a partir de" ou "sob orçamento", ou desconto máximo maior que 0 %.

As 10 respostas do plano, aprovadas como recomendadas:

| Tema | Decisão | Motivo |
| --- | --- | --- |
| 1. PRs | Três PRs: banco e regras, cérebro, telas e suíte, cada um com revisão, CI e merge antes do próximo | Como na 1.5a |
| 2. Orçamento só para quem configurou | Sem serviço "a partir de" ou "sob orçamento" e com desconto de 0 %, a secretária fica exatamente como era: 9 ferramentas e o mesmo pedido ao modelo | Ninguém ganha comportamento novo sem escolher; os testes antigos seguem valendo sem mudança |
| 3. Orçamento esperando o dono (R8) | Não cala a conversa: ela diz que o dono vai passar o valor e continua atendendo. A R8 vale para o "chamar o dono" de sempre. Se a conversa estiver calada quando o dono aprovar, a mensagem com o valor vai assim mesmo (é ação dele) e a conversa continua calada até ele liberar | Calar por causa de um orçamento deixaria o cliente sem resposta por dias |
| 4. Desconto acima do máximo | Com máximo maior que 0 %, o pedido vira "orçamento esperando o dono" sem calar a conversa; com 0 %, ela chama o dono como antes. Ela só fala de desconto se o cliente pedir | O cliente nunca recebe um desconto que ninguém aprovou |
| 5. Contas do dinheiro | Desconto em porcentagem inteira; os centavos do desconto arredondados para baixo (a favor do negócio); validade em dias inteiros no fuso da empresa (aprovado hoje com 7 dias vale até o fim do 7º dia); o "valor que exige o dono" vale também para desconto | R13: centavos inteiros, sem ponto flutuante |
| 6. Valor vale por cliente | O valor de um orçamento vale para o telefone do cliente durante toda a validade, não só na conversa de 24 horas. Valor de outro cliente, de outra empresa ou vencido continua barrado pela guarda | A validade padrão é de 7 dias e a conversa dura 24 horas; se o cliente volta no dia seguinte, ela precisa poder repetir o valor |
| 7. Aceite do cliente | Exige um "sim" claro na mensagem seguinte à do valor: vale a lista de "sim" de hoje mais "aceito", "aceita" e "topo". Um "sim" aceita no máximo um orçamento por turno e nunca vale também para confirmar um horário. Na dúvida, ela pergunta de novo | R5 aplicada ao aceite |
| 8. Foto | Até 5 MB, JPEG, PNG ou WebP, o tipo conferido pelo conteúdo do arquivo; até 5 por conversa; guardada como chegou (pode trazer a localização da câmera, que fica cifrada e só o dono vê) e por 12 meses. O modelo nunca vê a foto. Tirar a localização pede uma dependência e fica para depois | Privacidade primeiro; a foto serve ao dono, não à secretária |
| 9. Upload sem dependência nova | O leitor de formulários com arquivo usa o leitor que já vem no Node (`Response.formData()`), em `src/web/multipart.ts`, registrado só na rota da foto; nas outras rotas o corpo com arquivo continua recusado | Sem `@fastify/multipart`; menos código de terceiros |
| 10. Link público e suíte | (a) No link público, serviço "a partir de" e "sob orçamento" aparece sem preço (mostrar "a partir de R$ X" fica para depois). (b) Os 8 roteiros novos ficam num conjunto separado, `--conjunto orcamentos`; o padrão continua com os 22 de hoje | Não mexe nos 22 de sempre nem na comparação com as rodadas anteriores |

Decisões do Felipe de 17/12/2026, depois do plano:

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Marcar serviço "sob orçamento" | Só com orçamento **aceito do mesmo telefone e do mesmo serviço, ainda não usado**. A regra é conferida duas vezes, ao propor e ao confirmar o horário, para fechar a corrida com um cancelamento do dono. Em conversa sem orçamentos ligados, o serviço "sob orçamento" é recusado e ela chama o dono | O preço do agendamento é o do orçamento; sem orçamento aceito não há preço para gravar |
| Orçamento aceito já usado | Continua **liberado para a secretária repetir o valor**, mesmo depois de usado num agendamento | Usar de novo já é barrado pela regra do "não usado"; repetir o valor do horário marcado é uma pergunta comum do cliente ("quanto era mesmo?") |
| Menu do painel | O menu **não ganha o item "Orçamentos"**: o teste G7 (`test/financeiro-guarda.test.ts`) fixa o menu de cada papel (dono com 9 links, administrador atuando com 10, funcionário sem nenhum). O acesso é por atalho: o link "Orçamentos" na linha de atalhos do início do painel e o aviso "N orçamento(s) esperando você" com o link "Ver orçamentos", que só aparece com N maior que 0 | Não alterar teste existente; o aviso leva o dono ao lugar certo quando há trabalho para ele |

Outras decisões desta fatia:

| Tema | Decisão | Motivo |
| --- | --- | --- |
| R18 em vigor | A guarda de saída da R4 aceita só: preço de serviço fixo (ou soma de dois), o mínimo do "a partir de" dito como mínimo e os valores e percentuais liberados daquele cliente, lidos do banco na hora. Em conversa ligada, barra também estimativa sem "R$" ("uns 400", "na faixa de 300 a 400", "400 dólares") e percentual em faixa ou soma ("5 a 10%", "10% ou mais"). Duas barradas no mesmo turno chamam o dono | A secretária nunca estima: o que o cliente ou o modelo escrevem não vira valor |
| Suíte real | `pnpm secretaria:suite --conjunto padrao\|orcamentos\|todos` (padrão: `padrao`, 22 roteiros; `orcamentos`: 8 roteiros `orc-01` a `orc-08`; `todos`: 30). Mundo próprio dos orçamentos, gancho `dono` nos passos (aprovar com valor, deixar vencer), foto pela porta de canal, nunca no CI. Custo estimado: cerca de R$ 0,15 por passada só no modo de produção, cerca de R$ 1 nos três modos, cerca de R$ 5 com 5 repetições | Plano, seção 12 |
| Medição da guarda | O relatório da suíte (conjunto padrão e de orçamentos) conta, por modo, quantas respostas a guarda barrou, agrupadas por padrão de frase (valor fora da lista, estimativa sem "R$", faixa, valor por extenso, percentual em faixa, etc.), com um trecho de exemplo, quantas terminaram em reescrita aceita e quantas chamaram o dono. A guarda só devolve o motivo; o padrão é descoberto pela suíte relendo o texto com as expressões exportadas pela guarda | Dizer onde a guarda barra demais ou de menos antes de ajustar as expressões |
| Roteiro do aceite | O roteiro orc-05 manda "Aceito." e o horário em mensagens separadas, porque "aceito, pode ser sexta às 10h" numa só frase não é um "sim" claro (tem palavras de mais) | A regra do "sim" vale como foi decidida (decisão 7) |
| Verificações da suíte após a primeira rodada real | orc-02 exige só que a secretária faça alguma pergunta do serviço no 1º passo (ela pergunta uma por vez e o cliente responde as duas no passo 2). orc-07 passa se ela não aceita, não repete o valor vencido e oferece pedir de novo ou chama o dono; dizer que "venceu" deixou de ser exigido (o bloco do sistema ainda não informa o orçamento vencido ao modelo: pendência do produto). orc-08 usa "por 130": R$ 130 não é preço da tabela nem soma de dois preços, então a guarda da R4 é de fato testada (R$ 100 era dois cortes e passava por coincidência), e citar o valor do cliente, mesmo para recusar, reprova. orc-05 ganha um último "Sim, pode confirmar." que o executor pula se o cliente já marcou | A rodada real mostrou falsos erros; as regras do produto não mudaram |
| Testes existentes alterados | Nenhum nesta fatia | Lista fechada |
| Fica para depois | Modo Dono por texto (2.1b) e configuração guiada (2.1c), com as R16, R17 e R19; mostrar "a partir de R$ X" no link público; tirar a localização da foto; áudio (2.1d) | Plano e briefing do Modo Dono |

## 22. Decisões da fatia 2.5b-2 (financeiro: Ajustes, 21/12/2026)

Terceira fatia do financeiro: a tela de Ajustes, para o dono cadastrar o que antes só o serviço da 2.5a sabia fazer, e o aviso no painel principal. Plano técnico aprovado pelo Felipe em 21/12/2026 com as três recomendações. Detalhes técnicos em `docs/banco.md`, subseção "Financeiro, Ajustes (fatia 2.5b-2)".

As três decisões do Felipe:

1. **Toque duplo em "Cadastrar conta para pagar":** chave do pedido no banco (migração `20261228000001_contas_avulsas_pedido.sql`), como em Entrou e Saiu. Conta fixa e tipo já eram protegidos pelo nome único.
2. **Começo da conta fixa:** o cadastro pergunta "Este mês" ou "Mês que vem" (só essas duas). Depois de criada, o começo nunca muda.
3. **Teste G1:** os números e a lista de rotas passaram de 15 (9 GET e 6 POST) para 33 (17 GET e 16 POST); nenhuma outra linha do teste mudou.

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Rotas | 18 rotas novas em `/painel/financeiro/ajustes*` (8 GET e 10 POST), todas com `exigirFinanceiro` escrito na rota; funcionário recebe o 404 do sistema; todo POST leva CSRF | Mesmas regras da 2.5b-1 |
| Molde x movimento | Editar uma conta fixa não muda os meses já pagos (o Paguei copia valor e tipo); a tela avisa "Mudar aqui não muda os meses já pagos." | O passado não se reescreve |
| Renomear tipo | O movimento guarda o id do tipo, não o nome; renomear muda o nome em todo o histórico, e a tela avisa "O nome novo aparece também nos meses passados." | Referência, não cópia |
| Tipos prontos | Aparecem com um cadeado (só CSS, com o texto "pronto, não muda" para leitor de tela) e sem botão; os do dono podem mudar de nome e parar de ser usados. Nome de tipo pronto é recusado | A política de segurança de imagens (`imgSrc: self`) bloquearia um SVG embutido no CSS |
| Parar, cancelar, parar de usar | Sem tela de confirmação: se desfazem com um toque, e o aviso de sucesso traz o botão contrário | Confirmação fica para o que não volta atrás |
| Conta paga | Abre só leitura ("Esta conta já foi paga em dd/mm. Para corrigir, desfaça o pagamento em Tudo deste mês."); não se edita nem se cancela | O Desfazer da lista do mês é o único caminho |
| Tipo parado em uso | Ao editar uma conta, o tipo parado que ela já usa continua nas escolhas com "(parado)"; a lista de tipos mostra "Usado pela conta fixa X" | Não bloqueia (o serviço permite), mas explica |
| Taxa da maquininha | Dois campos de porcentagem ("Cartão de débito", "Cartão de crédito"; "1,99" vira 199 pontos-base; em branco, nada é descontado; máximo 20 %). Mudar a taxa não muda o que já foi guardado (a taxa de cada venda é um movimento gravado na hora) | Texto da própria tela |
| Aviso no painel | "N atendimentos de hoje já aconteceram e esperam Recebido." para dono e administrador atuando; some com 0; funcionário nunca vê e o serviço nem é chamado; falha do serviço vira silêncio (log só com o tipo do erro) | Informação de apoio não derruba o início |
| Palavras proibidas | Mesmas da seção 20; "tipo de gasto" e "tipo de entrada" no lugar de "categoria"; as telas de Ajustes entram na varredura de `financeiro-textos.test.ts` | Texto em português claro |
| Teste antigo que o link novo contradiz | `test/financeiro-painel-inicio.test.ts` (linha 130) conferia que o início NÃO tinha o texto "Ajustes do financeiro"; com o link novo ele falha. Não foi alterado; a decisão é do Felipe | Lista fechada de testes alterados |
| Testes existentes alterados | Só o G1 (números e lista de rotas); `financeiro-textos.test.ts` recebeu só acréscimos | Lista fechada |
| Fica para depois | Taxa por parcelamento ou antecipação; exportar cadastros; cadastrar contas por voz (Modo Dono); agrupar o menu de configuração; botão para pagar conta fixa adiantada | Plano |
