# Decisões — Atendente 2 em 1

Histórico das decisões tomadas no briefing e em cada fatia, com o motivo. As regras em vigor (escopo, R1 a R20, M1 a M12, negativas, segurança) ficam em [premissas.md](premissas.md); este arquivo guarda como e por que cada fatia decidiu o que decidiu.

As seções mantêm a numeração que tinham dentro do `premissas.md` até 21/12/2026 (9 a 16 e 18 a 22), para que as referências antigas ("premissas, seção 20") continuem achando o lugar certo. A seção 17 (roteamento de modelos) continua no `premissas.md`, porque M1 a M12 são regras em vigor.

Daqui em diante, cada decisão nova registra: a decisão, as alternativas descartadas, quem decidiu e a data.

## Equipe de programação (22/12/2026)

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Equipe igual em todos os projetos | O Opus alto revisa também o plano, antes de ele ir ao Felipe; testes e documentação são do Haiku alto. O resto do fluxo de 21/12 continua. Descartados: Fable revisando dinheiro, Sonnet testando e documentando. Quem decidiu: Felipe | Uma regra só para todos os projetos |
| Quem escreve o briefing do programador (24/12/2026) | O Opus alto, consultando um Fable sempre que necessário e seguindo as mesmas regras de briefing. O Fable continua escrevendo o plano com o Felipe. Descartado: o Fable escrever o briefing (como era). Quem decidiu: Felipe | Economia |

## 9. Decisões do briefing

Todas as perguntas do briefing foram respondidas pelo Felipe.

| # | Tema | Decisão de 16/12/2026 |
| --- | --- | --- |
| 1 | Regras invioláveis R1 a R11 | Confirmadas |
| 2 | Proibições técnicas | Confirmadas |
| 3 | Segmento do piloto e dado de saúde | Sem dado de saúde (salão, oficina ou similar) |
| 4 | Disponibilidade e perda de dados | 99,5 % ao mês, até 24 h |
| 5 | Acesso à Meta | Direto, Axiordos como Tech Provider (em revisão, seção 24) |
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

## 23. Decisões da fatia 2.1b (Modo Dono por texto, 21/12/2026)

A fatia 2.1b (Modo Dono por texto) entrou no simulador do painel, em "Falar como dono". Os rulings de execução (D1 a D9 do briefing do programador) ficam no resumo da fatia, não aqui.

Decisões do briefing da fatia (decididas pelo Felipe em 21/12/2026):

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Onde roda | A 2.1b é no simulador: a tela "Falar como dono", para o dono e o administrador Axiordos atuando; funcionário nunca. A sessão do painel faz o papel do telefone pessoal | O WhatsApp só liga na 1.4; dá para testar as regras antes |
| O que o dono faz por texto | Consulta a agenda e os horários livres, bloqueia e desbloqueia, marca, remarca e cancela com as regras do painel (R1, R3), aprova ou recusa orçamento e desconto com valor e validade, libera conversa calada (R8) e pede o resumo do dia | Escopo da primeira versão do Modo Dono |
| Confirmação (R17) | Toda ação que grava mostra resumo e espera "sim"; o "sim" vale 15 minutos e só para o último resumo; comando novo cancela o anterior; consulta responde direto | O dono vê o que vai ser gravado antes de gravar |
| Telefones autorizados (R16) | Tabela por empresa, até 2 telefones, só contas `dono`; a regra que separa dono de cliente pelo número é testada com números falsos; tela de cadastro e código de 6 dígitos ficam para a 1.4; os telefones só mudam pelo painel (R19) | O simulador não usa telefone; a regra já fica pronta e testada |
| Número central | Revogado em 21/12: não existe número central da Axiordos. A secretária atua no WhatsApp Business de cada cliente e o dono escreve do telefone pessoal para o número da empresa. Dono com um chip só usa o painel | Mudança de desenho do Felipe em 21/12, no lugar do "número central" do briefing de 17/12 |
| Modelo | O mesmo roteamento da secretária (Haiku 5.5 sobe para Sonnet 5.5), medido por um conjunto de dono na suíte real | Seção 17 das premissas |
| Orçamento de R$ 0 | Barrado no painel e no Modo Dono | Pendência da 2.1a |
| Financeiro | "Contas por voz" e qualquer financeiro no Modo Dono: fora; financeiro, lista de clientes e telefones autorizados só no painel (R19) | R19 |
| Custo e plano | O Modo Dono não conta no plano (R11); teto de R$ 0,50 por 24 horas; auditoria com a conta do dono como autora e canal `modo_dono` | O custo é da Axiordos; a auditoria mostra por onde veio |
| Fora da fatia | Cadastro de telefone com código, avisos ativos e resumo diário automático (1.4); configuração guiada, preços e descontos pelo WhatsApp (2.1c); áudio (2.1d); funcionário com Modo Dono; telefone dono de duas empresas | Fatias seguintes |
| Pronto quando | No simulador, o dono aprova um orçamento e bloqueia um horário pelo Modo Dono; testes de R16, R17 e R19 passam; a suíte real ganha um conjunto de conversas de dono, com acerto e custo | Definido antes de programar |

Decisões técnicas do plano (as 12 perguntas, todas aprovadas como recomendado pelo Felipe em 21/12/2026):

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Divisão | Três PRs: banco e regras; cérebro; tela e suíte | Cada um pede uma revisão diferente (SQL, separação e "sim", tela) |
| Telefones sem tela até a 1.4 | Nenhum caminho de produção grava telefone autorizado: o app só lê e os testes gravam como dono do banco. Descartado: comando para a Axiordos no servidor | R19, e o simulador não usa telefone |
| Tabelas próprias | As conversas do dono ficam em tabelas próprias, separadas de `conversas` | Ficam fora da cota (R11) e da caixa de clientes por construção; o banco recusa o ator da secretária nelas |
| Códigos curtos | Gerados pelo sistema (P, S, A, B, O, C), válidos só na conversa do dia | O modelo nunca vê nem escolhe id de verdade |
| "Sim" | Conferido pelo sistema antes do modelo; resumo escrito pelo sistema; um pedido por vez; um profissional por bloqueio | Quem grava é o sistema, com os dados que o dono viu |
| Valor (R18) | O valor do orçamento é conferido no texto do dono; aprovar desconto só pelo valor final em reais nesta fatia (sem "dá 15 %") | Valor nunca vem do modelo |
| Marcar | Só com o nome do cliente, como o painel | Mesma regra do painel |
| Teto | R$ 0,50 por pessoa por janela de 24 horas, mesmo valor configurado da secretária; texto fixo ao bater; o "sim" de um resumo já mostrado ainda vale | O "sim" não chama o modelo |
| Suíte | Comando próprio (`pnpm modo-dono:suite`). Descartado: `--conjunto dono` | Não muda a lista fixa de conjuntos nem teste antigo |
| Origem | Agendamento do Modo Dono com origem "painel", sem selo novo; a marca `modo_dono` fica só na auditoria | Sem estado novo na agenda |
| Desconto de 100 % | O desconto de 100 % pela regra automática continua podendo dar R$ 0 nesta fatia; rever na 2.1c | Fora do escopo da 2.1b |
| Ordem dos campos das ferramentas (22/12/2026, coordenação) | As chaves diretas de `properties` ficam na ordem declarada; o resto segue em ordem alfabética. Descartado: renomear os campos para a ordem alfabética coincidir com a natural (frágil: o próximo campo repete o defeito) | Medido na API real com `strict`: `hora_fim` nunca veio (0 de 16) e `validade_dias` sumiu (8 de 8); na ordem declarada, 16 de 16 e 8 de 8 |
| Pronto quando | Como no briefing | Confirmado |

## 24. Quem paga as mensagens da Meta (21/12/2026)

Desde 01/10/2026 a Meta cobra cada mensagem de resposta entregue pela Cloud API: R$ 0,035 no Brasil, depois de 1.000 grátis por número por mês ([preços](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing), consultados em 21/12/2026).

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Quem paga | Embutido no preço do plano: a Axiordos paga a Meta e a empresa não recebe conta separada. Descartados: a empresa pagar direto à Meta (era o recomendado) e a Axiordos pagar e repassar o valor. | Escolha do Felipe em 21/12/2026: "o cliente quer uma solução pronta". O custo é recuperado no preço do plano |
| Teto de R$ 0,50 (M8) | Continua contando só as chamadas ao Claude, como o código já faz; o custo da Meta é acompanhado à parte | O teto existe para cortar laço ou abuso do modelo, e a tarifa da Meta não muda com ele |

O que a escolha exige, ainda **sem decisão**, antes da 1.4:

- **Caminho de cobrança.** Tech Provider não tem linha de crédito: a empresa teria de cadastrar o próprio cartão. Para a Axiordos pagar, ela precisa se associar a um Solution Partner ou virar um ([tipos de parceiro](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/overview)). Isso revê a decisão 5 da seção 9 ("direto").
- **Preço dos planos.** Custo mensal da Meta com 3, 5 e 8 respostas por conversa (suposição, a medir no piloto), sem lembretes, Modo Dono, excedente, impostos nem taxa de parceiro:

| Plano | 3 | 5 | 8 |
| --- | --- | --- | --- |
| Essencial (R$ 450, 300 conversas) | R$ 0 | R$ 17,50 | R$ 49 |
| Profissional (R$ 980, 800) | R$ 49 | R$ 105 | R$ 189 |
| Intenso (R$ 1.400, 2.000) | R$ 175 | R$ 315 | R$ 525 |

- **Conversas acima do plano (R11).** A secretária continua atendendo, então o excedente também gera custo da Meta para a Axiordos; o preço do excedente precisa cobri-lo.

## 25. Decisões da fatia 2.1c-1 (mudar por mensagem, 21/12/2026)

Decisões do briefing da fatia 2.1c que valem para a 2.1c-1 (Felipe, 21/12/2026):

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Divisão da 2.1c | Três fatias, nesta ordem: 2.1c-1 mudar por mensagem; 2.1c-2 entrevista e ligar/desligar; 2.1c-3 "responda assim sempre". Descartado: começar pela entrevista | A entrevista gravaria preços antes de existir o desfazer |
| O que muda por mensagem | Preço, serviço, horário de funcionamento, desconto e textos, pelo "Falar como dono"; telefones autorizados, clientes e financeiro continuam só no painel (R19) | R19, revista em 17/12 |
| Histórico e desfazer | Um registro único de mudanças: cada "sim" vira uma mudança, com o antes e o depois de tudo o que tocou. Desfazer não apaga: cria outra mudança que devolve os valores, como o estorno do financeiro; se o item já mudou de novo, recusa e mostra o valor atual; serviço criado por engano é desativado. Descartado: usar o campo `versao` de `secretaria_config` | `versao` só cobre nome, tom, preços visíveis e informações; preço, horário e desconto ficam em outras tabelas |
| E-mail de dinheiro | Preço, tipo de preço, desconto máximo e valor que exige o dono avisam por e-mail todas as contas de dono ativas, com antes, depois e link para o histórico, com login. Descartado: desfazer direto pelo link | Programas de e-mail abrem links sozinhos e desfariam a mudança sem ninguém clicar |
| Só para mudança por mensagem | E-mail e desfazer valem só para mudança feita por mensagem; edição no painel continua só na auditoria | No painel a pessoa já entrou com senha |
| Desconto que zera o preço | Vai sempre ao dono; a secretária nunca oferece de graça. Revê a linha "Desconto de 100 %" da seção 23 | Pendência da 2.1b |

Decisões do plano da 2.1c-1 (as 8 recomendações, aprovadas pelo Felipe em 21/12/2026, sem ajustes):

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Entregas | Três PRs, nesta ordem: A, banco e regras; B, painel e e-mail; C, conversa e suíte | Quando a primeira mensagem puder mudar um preço, o histórico, o desfazer e o e-mail já existem |
| Vários preços | Até 10 preços num "sim" só; ou todos gravam, ou nenhum; no desfazer voltam juntos | Um resumo, uma decisão |
| "Sábado" ambíguo | O sistema pergunta "só neste sábado ou em todos?" antes de mudar o horário semanal | Custa uma mensagem e evita fechar todos os sábados por engano |
| Serviço novo | Exige dizer quem atende; com um só profissional ativo, usa esse e mostra no resumo | Sem profissional não há horário livre |
| Textos | Recusam preço e porcentagem | Preço escrito em dois lugares fica velho em um deles |
| E-mail | Um e-mail por mudança para cada dono ativo, com 7 tentativas em cerca de 22 horas; depois a falha aparece no histórico; desfazer não manda e-mail; pode chegar repetido em caso raro | Entre repetir e perder um aviso de dinheiro, repetir é o erro barato |
| Testes antigos | Mudam os da lista fechada do plano; fora dela, o programador para e pergunta | Eles fixam o comportamento de antes ("preços só no painel", "14 ferramentas", R$ 0 pela regra) |
| Pronto quando | "O corte agora é 55" grava só depois do "sim", gera e-mail e volta a 50 no painel; testes de R17 e R19 passam | Como no briefing |

Como funciona (do plano aprovado), para quem lê o código:

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Número vem do dono | O preço e a porcentagem são copiados do que o dono escreveu no turno; "aumenta 10%", "cinquenta" e "1,5 mil" não valem; número seguido de minutos, horas, dias, semanas, meses ou "por cento" não é preço | Um modelo de linguagem escreve o que parece provável; um preço provável não é necessariamente o do dono (R18) |
| Conferir antes de gravar | No "sim", o sistema confere que o valor atual ainda é o do resumo; se mudou no painel, avisa e não grava | Entre o resumo e o "sim" podem passar 15 minutos |
| Só os campos mudados | A mudança guarda e grava só os campos que mudou | Mudar o preço por mensagem não desfaz uma descrição editada no painel |
| Quem já marcou | Mantém o preço e o horário da época; preço novo vale na hora para as próximas conversas | R13: o agendamento copia o preço |
| Desfazer não cria preço zero (D20, substitui o D19 da rodada 3) | O desfazer recusa com `preco_zerado` quando o resultado é serviço a R$ 0,00 numa forma que não é sob orçamento (fixa ou a partir de), inclusive quando o painel pôs o zero depois da mudança; `aplicar` usa a mesma condição e recusa com `dado_invalido`; divergência tem precedência. Descartados: recusar só quando o item traz a forma sem preço (D19, que não pegava a troca de forma pelo painel) e aceitar o zero e corrigir o texto (o serviço ficaria a R$ 0,00 sem aviso). Custo se estivermos errados: um serviço que era fixo a R$ 0,00 não volta pelo desfazer, e o dono ajusta o preço no painel | Ruling da coordenação, decidido em 21/12/2026 (rodada 4 da PR A): o desfazer não cria um preço que nunca existiu (achado 1 da revisão 3). A informar ao Felipe |

Decisões da PR B (painel e e-mail), rulings do diretor em 22/12/2026, a informar ao Felipe:

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Quem atualiza a fila de avisos | Um terceiro ator de sistema, `ATOR_AVISOS` (`…0003`), só no código; sem migração para o ator (a única migração da PR B, D34, troca só `app.empresas_para_avisos()`). Descartados: usar a conta de quem fez a mudança (atribuiria a uma pessoa o que ela não fez) e criar gatilhos novos (o ator teria de ser acrescentado a todos os gatilhos de "ator pessoa"). Custo se errado: o banco não distingue esse ator de uma pessoa; a proteção é o teste de fronteira, e uma migração futura pode fechar | A PR A deixou o ator para esta PR (D9) |
| Empresa desativada | Aviso vencido de empresa desativada termina como "não enviado" (`empresa_inativa`), sem tentar. Descartado: deixar pendente até reativar (o e-mail chegaria dias depois). Custo se errado: o dono de uma empresa reativada não recebe aquele aviso; o histórico mostra | `app.empresas_para_avisos()` não filtra empresa ativa (D3) |
| Queda no meio do envio | A tentativa é contada antes do envio. Se o processo cai depois de contar a 7ª, o aviso termina como "não enviado" (`sem_resposta`) na visita seguinte | O limite do banco é 7 e nenhum aviso pode ficar preso em "pendente" |
| Envio que estoura 60 s | Conta como falha (`prazo`) e o resultado que chegar depois é descartado; todo registro só vale para a tentativa que ainda é a atual. Custo se errado: um e-mail que saiu depois do prazo é enviado de novo na tentativa seguinte | Uma tentativa antiga não pode apagar o registro de uma mais nova; repetir é o erro barato (plano) |
| Confirmação do desfazer | A página de confirmação mostra o que volta e não confere se o valor mudou; a recusa, com o valor atual, aparece ao tocar em Desfazer. Descartado: conferir no GET (exigiria uma conferência sem gravação no módulo da PR A). Custo se errado: um toque a mais para descobrir | GET nunca grava nem trava |
| D34 · Dono desativado único (muda D21 só neste ponto) | Migração nova `db/migracoes/20261231000001_empresas_para_avisos.sql`: `CREATE OR REPLACE FUNCTION app.empresas_para_avisos()` sem o filtro de conta ativa (conta de papel `dono`, ativa ou não; funcionário continua fora). Repete o REVOKE/GRANT; a `20261230000001` não muda. O aviso do único dono desativado termina `falhou`/`destinatario_inativo` (AV-25) e MP-B5 passa a esperar a empresa. Descartado: deixar o aviso pendente e trocar o texto da tela. Custo se errado: a migração troca uma função; reverter é recriar o banco de desenvolvimento | Sem isso a tela diria para sempre "o sistema continua tentando", o que é falso |
| D35 · Prazos do SMTP (ajustado na rodada 3) | `src/email/smtp.ts`: `connectionTimeout` 20 s, `greetingTimeout` 15 s e `socketTimeout` 90 s, com a mesma URL. O padrão do nodemailer 10.6.7 é 2 min para conectar e 10 min no socket. Conectar e a saudação acontecem antes de a mensagem sair, então desistir ali não gera cópia. O `socketTimeout` corre também depois da entrega, à espera do "aceito": com 30 s, um servidor que confirmava entre 30 e 60 s gerava cópia a cada tentativa (revisão 2, B1). Por isso fica acima dos 60 s do aviso e só fecha conexão morta. Limite que fica: servidor que confirma depois de 60 s ainda gera cópia (D24). Vale também para os e-mails de senha (EM-6 e EM-8). Descartado: deixar o padrão do nodemailer (10 min no socket) e confiar no prazo do aviso | Com o padrão, uma conexão morta fica aberta até 10 min: o prazo de 60 s do aviso já solta a rodada, mas o recurso fica preso. Com 90 s, o prazo de 60 s do aviso continua decidindo o total, e só conexão morta cai no socket. Custo se errado: um servidor que confirma depois de 60 s gera cópia (caso raro, como D24); um SMTP que demora mais de 20 s para conectar falha e o aviso repete na tentativa seguinte |
| D36 · Texto da situação do e-mail (substitui D31) | Com algum `falhou`: "Não conseguimos confirmar o envio do e-mail de aviso para f de n donos."; senão, com algum `pendente`: "E-mail de aviso ainda não enviado para p de n donos. O sistema continua tentando."; todos enviados: "E-mail de aviso enviado."; sem aviso, nada. Continua só contagem, sem nome nem endereço (tabela em AV-D3 e HW-20) | "Não foi enviado" afirmava que nada saiu quando um dono já tinha recebido (revisão da rodada 1); "falhou" não diz que pode ter saído (prazo). Custo se errado: a contagem não diz qual dono ficou sem aviso |
| D37 · Prazo numa empresa | Um envio que passa do prazo encerra a chamada daquela empresa: os outros avisos dela ficam para a próxima passada e a rodada segue para a empresa seguinte (AV-26) | Medido na revisão: com 5 avisos travados em A e prazo de 200 ms, B só foi atendida em 1.058 ms; em produção cada aviso travado custa 60 s. Custo se errado: uma empresa com SMTP lento espera a próxima passada (até 5 min) pelos avisos seguintes

Dois pedidos na mesma mensagem: dois resumos seguidos, cada um com o seu sim. Felipe, por cartão, 22/12/2026.

Decisões da PR C (conversa), rulings do diretor em 22/12/2026, a informar ao Felipe:

| Decisão | O que ficou | Motivo e custo se eu estiver errado |
| --- | --- | --- |
| D38 · Frases do "sim" | "pode mudar", "pode trocar", "pode alterar", "pode cadastrar", "muda" e "cadastra" confirmam as 7 mudanças, por igualdade exata; não valem nos outros tipos | É o que o plano aprovado diz; por tipo foi descartado. Custo: "cadastra" confirma uma mudança de preço; o dono viu o resumo e o desfazer cobre |
| D39 · Profissional desativado antes do "sim" | O "sim" de serviço novo é recusado ("já foi alterado por outro caminho") se alguém da equipe foi desativado depois do resumo | Serviço novo não pode nascer ligado a quem saiu. Custo: o dono refaz o pedido |
| D40 · Nomes dos campos | Lista de preços `itens`, alvo `geral` ou `servico`, `dizer_quanto_custa` | O teste que proíbe "preço", "desconto" e "empresa" em nome de campo fica como está. Custo: nome menos óbvio para o modelo |
| D41 · Serviço desativado nas consultas | `ver_horarios_livres` responde "serviço desativado" | "Liste de novo" faria o modelo repetir sem fim. Custo: nenhum conhecido |
| D42 · Forma "manter" | O tipo do preço é obrigatório e tem o valor `manter` | "Corte 55" não troca "a partir de" por "fixo" sem o dono pedir. Custo: o modelo pode escolher `fixo` sem necessidade; o resumo mostra a troca |
| D43 · Número que não é preço | Nas ferramentas de preço, número que só aparece como quantidade, faixa, hora ou duração é recusado; a conferência de orçamento não muda | "Os 3 cortes por 55" e "de 30 a 40 min" não viram R$ 3,00 e R$ 30,00. Custo: recusa indevida de um preço escrito de jeito raro |
| D44 · Marca de repetição | Lista fechada de expressões; "todo" e "toda" só contam antes de dia, "dia" ou "semana" | "Vou fechar o dia todo" é um dia só. Custo: uma forma não prevista gera uma pergunta a mais |
| D45 · Aviso do texto de informações | O resumo avisa que o texto ainda cita preço ou dia e que ele não muda com aquele "sim"; não pergunta "quer mudar também?" | Pergunta dentro do resumo deixaria o "sim" ambíguo. Custo: o dono não é convidado a trocar o texto na hora |
| D46 · Guarda | Entram "troquei", "reativei" e "pronto, mudança gravada" além dos termos do plano; "já está cadastrado" passa | São afirmações de gravação com outro verbo. Custo: resposta legítima com "troquei" é barrada e reescrita (uma chamada a mais) |
| D47 · Onde fica o código | Leituras em `modo-dono-acoes.ts`; montagem pura em `src/modo-dono/mudancas-conversa.ts`; execução em `ferramentas-config.ts` | Não abre módulo novo de banco. Custo: o arquivo cresce para perto de 2.800 linhas |
| D48 · O que fica no painel | Preço de serviço desativado, voltar o desconto do serviço para "o da empresa", tirar o nome da atendente e tirar o endereço | Casos raros; cada um pediria um campo ou um valor a mais. Custo: o dono é mandado ao painel em caso raro |
| D49 · Texto com valor | O texto novo é recusado só com "R$", "reais" ou porcentagem; número de endereço e telefone passa | "Rua das Acácias, 123" não pode ser recusado. Custo: "Corte 50" sem "R$" entra no texto e o resumo mostra |
| D50 · Dez roteiros | "Serviço novo com dois profissionais" e "duração 30 min" são o mesmo roteiro (13 a 22; as rodadas seguintes acrescentaram o 23 ao 26) | O plano lista 11 assuntos para 10 roteiros. Custo: um roteiro a menos de duração |
| D51 · Valor em pergunta de volta | Quando a secretária pergunta algo (quem faz o serviço), pede o preço de novo na mesma mensagem | O valor só vale se está nas mensagens do turno (R18). Custo: uma mensagem a mais do dono |
| D52 · Resumo grande | Recusa com texto próprio por ferramenta; confere pontos e bytes antes de guardar | O plano pede recusar e nunca cortar. Custo: nenhum conhecido |
| D53 · Menos opcionais | `profissionais`, `tipo` e `toda_semana` são obrigatórios | Fato medido: campo opcional fora de ordem some. Custo: lista vazia no lugar de campo ausente, coberto por teste |
| D54 · Fecho em nome ou texto | Nome de serviço e texto novo com "responda sim" são recusados | Um resumo com dois fechos confunde o dono. Custo: um nome legítimo com essas palavras é recusado (improvável) |
| D55 · Atendimentos fora do horário | Contam os confirmados futuros, no dia da semana local, que não cabem no novo horário (intervalos encostados contam como um só) | O plano pede o número; a regra precisava de borda. Custo: aviso com número diferente numa borda; é só aviso |
| D56 · Duas etapas | PR C entregue em C-1 (conversa) e C-2 (suíte e documentação), com ponto de parada | Tamanho da entrega para um programador só. Custo: uma rodada a mais se a sessão acabar no meio |
| D57 · Aviso do preço no resumo | O aviso manda ajustar o texto no painel (`texto_com_valor`); o aviso do dia fica como está | `trocar` não aceita valor que é o preço atual de um serviço. Custo: o dono vai ao painel para acertar um preço citado no texto de informações |
| D58 · Outra metade do preço (limite conhecido) | Sem mudança de código nesta PR; a PR própria vem depois da PR C (campos de conferência em `src/dominio/mudancas.ts`) | Mexer no desenho da PR A dentro de uma rodada de correção seria arriscado. Custo: se o painel mudar a outra metade do preço nos 15 minutos entre o resumo e o "sim", o "Pronto" cita um preço que não vale; o painel não é sobrescrito e o histórico registra o campo certo |
| D59 · Guarda | A guarda fica como está; a C-2 mede as respostas barradas por roteiro | Exceção para "já está desativado" seria mais regra. Custo: resposta legítima barrada custa uma chamada; duas seguidas dão "Não consegui responder agora" |
| D60 · Correções da rodada 2 | `tirar` só mexe na junção; fecho em endereço e em nome da atendente; `falta_profissional` sem "preço de novo" em sob orçamento; três frases de português; títulos com 14 | Deixar tudo para depois. Custo: uma pergunta a mais do dono nos casos que ficam ("a semana toda", "cada sábado", "uns 55 mesmo") |
| D61 · Ferramenta estrita ou não | Cada definição diz se é estrita; as 14 antigas seguem estritas; as 8 de configuração vão com `estrita: false`, e o Zod confere | A API recusa 22 estritas ("Too many strict tools") e 20 ("compiled grammar is too large"). Custo: entrada fora do esquema vira `entrada_invalida` e custa uma chamada |
| D62 · Segundo pedido recusado no turno | Substituída por D74 a D84 | Antes: um aviso fixo depois do resumo. Agora cada pedido tem o seu resumo e o seu "sim" |
| D63 · Saindo de sob orçamento | O preço tem de vir escrito no turno, sempre; `falta_forma` pede forma e preço na mesma mensagem | Usar o preço guardado e mostrá-lo no resumo foi descartado. Custo: uma mensagem a mais quando o dono queria o preço antigo |
| D64 · Aumento em reais | Regra 7 (aumento ou desconto em reais) e regra 8 ("dia 10") na lista de "não é preço"; prompt e descrições falam de aumento em reais | Só texto, sem código, foi descartado. A regra 7 foi invertida pela D67: "aumenta o corte e deixa em 55" passou a valer. Custo: "corte sobe 55" é recusado; o dono reescreve "corte 55" |
| D65 · Número com vírgula no texto | Número com vírgula e duas casas conta como valor no texto de informações | `valoresEscritosPeloDono` no texto novo recusaria "Rua das Acácias, 123". Custo: "Balcão de 2,50 m" vai ao painel |
| D66 · Data futura | A secretária não prepara e diz que não dá para agendar; só texto (prompt e descrição) | Recusa em código por "a partir de janeiro" foi descartada. Custo: depende do modelo; se ele preparar, a mudança vale na hora |
| D67 · Regra 7 invertida | Se a frase que termina no número tem palavra de aumento ou redução, o número só vale com marca de valor final colada antes (`para`, `pra`, `fica em`, `passa a`...). Com substantivo (aumento, desconto, reajuste) só `para`, `pra`, `pro` e `p/` valem. Vírgula não corta a frase | A medição deu 1 aumento aceito como valor final em 68, e 15 valores finais recusados em 56. Custo: "aumenta corte 55" é recusado; o dono reescreve "corte para 55" |
| D68 · Limite e porcentagem | A mesma regra vale para o limite do dono e a porcentagem, com "desconto" fora da lista de palavras. Recusa nova `aumento_ou_reducao` | Custo: "reduz o desconto a 10%" é recusado; o dono escreve "desconto máximo para 10%" |
| D69 · Texto de informações depois da troca | O texto é conferido como fica depois da troca: recusa `texto_com_valor` se o resultado tem valor que o atual não tinha | Conferir só o pedaço novo foi descartado. Custo: tirar ",00" de "R$ 50,00" vai ao painel |
| D70 · Recusa e preparo na mesma resposta | Substituída por D74 a D84 (cada pedido recusado ganha o seu aviso, D80) | Antes: aviso só se a recusa e o preparo estavam na mesma resposta do modelo |
| D71 · Sem regra própria | Pela D67 passam "a barba sobe pra 40 e o corte fica em 55"; "corte -55", "corte 55 mais 40 da barba" e "sobe corte 55" ficam recusadas | Exceções para cada frase foram descartadas. Custo: o dono reescreve (limite conhecido) |
| D72 · Testes da seção 6 | Esperado exato nos testes da rodada 3 | Sem faixa para dinheiro (R4, R18). Custo: nenhum |
| D73 · Resíduo (limite conhecido) | Aceito e encerrado: (a) aumento dito sem palavra da lista e sem sinal ("corte ganha 5 reais", "5 reais extras"); (b) número solto no texto de informações; (c) recusa numa resposta do modelo e preparo em outra. Nos três o dono vê o resumo ("de R$ 50,00 para R$ 5,00") antes do "sim" | Seguir acrescentando palavras foi descartado. Custo: um dono que responde "sim" sem ler o resumo grava o valor errado; o desfazer volta |
| D74 · Onde fica o segundo pedido | Na chave `fila` dos `dados` da ação aberta; a fila só é lida no turno em que o "sim" grava essa ação. Sem migração | Descartados: guardar a segunda ação já preparada (migração e resumo velho), tabela própria, ler a fila do histórico e chamar o modelo de novo. Custo: dados acima de 20.000 caracteres são recusados com `dado_invalido` e o aviso de D80 |
| D75 · "Sim" de cada pedido | Cada pedido vira uma ação com resumo e `seq` próprios; o "sim" vale para a ação aberta. Para ação da fila, "sim" a menos de 3 s (relógio do banco) da criação, ou antes dela, recebe `TEXTO_SIM_CEDO` e o resumo segue aberto | Descartado: descartar o segundo pedido (o dono redigitaria por um toque duplo). Custo: dono que responde em menos de 3 s manda "sim" duas vezes |
| D76 · Fila que não anda | A fila só anda quando o "sim" grava. "Não", outra mensagem, resumo vencido, falha ao gravar e ação interrompida derrubam a fila, com `TEXTO_FILA_DESCARTADA` no mesmo turno. Sem mensagem espontânea aos 15 minutos | Descartado: mostrar o segundo depois de um "não". Custo: o dono manda o segundo pedido de novo |
| D77 · Dinheiro do segundo | A ferramenta roda de novo com as mensagens originais do dono (pelos `seq`), nunca com o "sim". Valor não escrito naquela mensagem é recusado | Custo: nenhum além de D80 |
| D78 · Banco depois do primeiro | O segundo é preparado depois que o primeiro gravou, lendo o banco atual; no "sim" do segundo vale a conferência de sempre | Custo: nenhum |
| D79 · Três ou mais | Até 3 pedidos na fila (4 por mensagem), com até 9.000 caracteres de JSON no total; o que não cabe recebe o aviso de D80 | Custo: o dono manda o quinto pedido de novo |
| D80 · Pedido recusado pela conferência | Quem avisa é o sistema, com `TEXTO_PEDIDO_SEM_RESUMO`, sem o motivo: no turno, logo depois do resumo; depois do "sim", logo depois do resultado. A fila segue | Descartado: chamar o modelo para explicar. Custo: o dono manda o pedido sozinho |
| D81 · Repetição e reinício | Mensagem repetida da Meta é recusada antes de tudo. A fila é lida só com a passagem única de `aberta` para `executando`; um "sim" antigo não confirma a ação nova | Custo: limites (a) e (b) abaixo |
| D82 · Alcance | Vale para as 15 `preparar_` (agenda, orçamento e configuração): é um mecanismo só | "Cancela A1 e marca a Maria às 15h" só funciona em sequência. Custo: nenhum |
| D83 · Aviso no primeiro resumo | Mensagem separada, depois do resumo: `TEXTO_HA_MAIS_PEDIDOS`. O resumo gravado na ação não muda | Custo: uma mensagem a mais |
| D84 · Prompt | Sai "Um pedido por vez."; entra a linha que manda chamar as `preparar_` de todos os pedidos na mesma resposta | Custo: a suíte real mede; a coordenação roda |
| D85 · Palavras de recheio | "R$", "uns", "umas", "só", "somente", "apenas", "de", "em", "coisa", "tipo", "são", "seria", "coloca" e "bota" não cortam a frase de valor. "vai ser" fica de fora, porque anuncia valor final | "Aumenta o corte" e "uns 5 reais" em mensagens seguidas gravavam R$ 5,00. Custo: frase de valor com essas palavras pode ser recusada |
| D86 · Teto de ocorrências | Se o mesmo número aparece mais de 50 vezes nas mensagens do turno, a conferência recusa; a contagem para na 51ª | Texto montado de propósito custava minutos com o processo parado. Custo: texto legítimo que repete o número mais de 50 vezes é recusado |
| D87 · Lista de verbos | Entram "desce", "descer", "desça", "adiciona", "adicionar" e "adicione" nas listas de aumento e redução | Frases comuns gravavam o valor sem sinal. Custo: "adiciona" recusa cadastro de serviço com preço (limite conhecido) |
| D88 · `profissional` obrigatório em `preparar_bloqueio` | Obrigatório no esquema enviado à API; o Zod continua aceitando sem, e o ramo "Sem profissional" fica como rede | No modo estrito o modelo escreve os campos na ordem declarada, e campo opcional pulado não volta. Medido: 7 de 7 falhas no Haiku sem o campo; 11 de 11 com ele. Custo: bloqueio sem profissional, com mais de um ativo, é recusado |
| D89 · Prompt para vários pedidos | Com mais de um pedido, consulta tudo antes e só depois prepara, numa resposta única; se falta dado de um, não prepara nenhum e pede tudo de novo | Um pedido sem dado não pode gravar os outros. Custo: uma mensagem a mais quando falta dado |
| D90 · Aviso falso de recusa | Quando a `preparar_` recusada e a aceita, na mesma resposta, têm o mesmo nome e a aceita tem todos os campos da recusada com os mesmos valores (mais um dado), não é outro pedido: não há aviso de pedido de fora | É o modelo se corrigindo. Custo: um pedido verdadeiro igual ao recusado, com um dado a mais, fica sem aviso |

## 26. Decisões da fatia B1 (pagamento na reserva, 22/12/2026)

Aprovadas pelo Felipe em 22/12/2026, com o plano: o cliente paga o valor todo (sem sinal); a Axiordos não cobra comissão; cada empresa liga a própria conta do Mercado Pago; reserva de 15 minutos; o dono escolhe por serviço entre "paga no local" (padrão) e "paga ao reservar"; a secretária reserva e manda o link (PR C). Entrega em três PRs: A (banco e regras), B (Mercado Pago simulado), C (secretária).

### PR A (banco e regras)

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| `proposto` e `expirado` | A reserva é um agendamento `proposto`, que já ocupa a agenda; sem pagamento vira `expirado`, que não ocupa e ainda pode voltar a `confirmado` | Descartado: tabela de reservas à parte (a R1 teria duas fontes). `cancelado` não serve para a reserva vencida, porque é final |
| Quem confirma | Só o ator `...0004` tira de `proposto` ou `expirado` para `confirmado`, e o gatilho exige o pagamento aprovado, sem devolução e do valor exato | Um defeito no TypeScript não marca de graça |
| Pagamento atrasado | Confirma se o horário ainda cabe; senão devolve. Não exige a antecedência mínima de novo | A antecedência protege o dono de pedido em cima da hora, e este foi feito dentro dela. Exigir de novo devolveria o dinheiro com o horário vazio |
| Todo aprovado tem destino | O pagamento e o que foi feito com ele (`confirmou` ou `devolver`) são gravados juntos; restrições adiadas conferem no COMMIT. Exceção: o que já chega devolvido em parte ou volta de contestação fica `nenhum`, porque o dinheiro já está sendo tratado no Mercado Pago | Não existe "recebemos e não sabemos o que fazer" |
| Respostas fora de ordem | Pagamento já decidido não volta atrás: situação em aberto não substitui a final, `refunded` não sai e o devolvido só cresce | Duas consultas em paralelo podem chegar trocadas |
| Fila fora da RLS | `plataforma.tarefas_pagamento` e `cobrancas_referencia` guardam só ids e hora, por gatilho que usa só NEW e OLD | O laço precisa achar trabalho de todas as empresas sem furar a R2 |
| Nada se apaga | `nao_apagavel` também em `mp_conexoes`, `mp_chaves` e `cobrancas_avisos` | R10. Custo: limpeza futura exige migração |
| Limite por telefone | `proposto` conta nos 2 futuros do link e nos 4 da secretária | Senão daria para segurar a agenda inteira sem pagar |
| Desistir | O cliente cancela a reserva sem olhar a antecedência; o dinheiro que chegar depois é devolvido | A reserva ainda não vale nada para a empresa. O botão é da B2 |
| Cancelar o que já foi pago | Link e secretária recusam (`pago_fale_com_a_empresa`); o dono cancela pelo painel | A regra de devolução é da B3. Até lá a devolução é combinada com o cliente; o aviso na tela é da B2 |
| Serviço pago desligado por padrão | `cobrancaDisponivel` é `false` na aplicação: serviço que cobra online é recusado pelo link até a PR B, e pela secretária até a PR C | Nunca marca de graça. Nenhuma tela liga `cobrar_online` nesta PR |
| Preço que deixa de ser fixo | Mudar o preço para zero ou a forma para "a partir de" ou "sob orçamento" desliga a cobrança junto e avisa; por mensagem, entra na versão e no e-mail, e o desfazer religa | Descartado: recusar a mudança (o dono ficaria preso) ou deixar falhar no banco (erro interno) |
| Modo Dono | Mostra a reserva com `aguardando_pagamento`, mas não a cancela nem remarca | A reserva se resolve sozinha em cerca de 15 minutos; o painel cancela |
| Adiado para a PR B | `assinaturaValida` (PG40 a PG42), funções TypeScript da fila, chaves cifradas e lista de endereços aceitos do checkout | São da conversa com o Mercado Pago; aqui não teriam quem as usasse |

### PR B (Mercado Pago simulado)

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Qual API | *Preferences* (Checkout Pro), atrás da porta `ProvedorPagamento` | A documentação de cobrar em nome de outra conta só descreve essa. Na B2, com conta de teste, tenta-se *Orders*; troca-se só o adaptador |
| Simulado | `MERCADO_PAGO_MODO=falso`, em memória, recusado em produção. Configuração real incompleta impede a partida; sem nenhuma, o pagamento fica desligado | Descartado: subir com aviso no log, porque a empresa descobriria na hora de cobrar |
| Aviso não é prova | O aviso assinado só manda consultar. Quem confirma é a resposta do Mercado Pago à consulta | R22. Uma assinatura vazada não marca de graça |
| Limite de avisos | 60 por minuto por referência, contados depois da assinatura | Antes dela, quem não tem o segredo gastaria o limite e barraria os avisos verdadeiros |
| Página com link, sem redirecionar | "Ligar a conta" e "Pagar" são links comuns | A política `form-action 'self'` barra formulário que termina em outro site; afrouxá-la valeria para o painel todo |
| Só o dono liga a conta | O administrador da Axiordos atuando numa empresa recebe 403 | R23: poderia pôr dinheiro da empresa na conta errada |
| Falha ao abrir o pagamento | O horário é liberado na hora e a página diz que nada foi cobrado | Descartado: deixar a reserva presa 15 minutos sem ter como pagar |
| Teste e produção não se misturam | Conta de teste só cobra num sistema configurado para teste: conferido ao marcar, ao abrir, conferir e devolver um pagamento, e na partida (painel em produção com Mercado Pago em teste não sobe) | R22: sem isso, um cartão de teste confirmaria um horário de verdade. Achado da revisão do Opus. Custo: na B2, o teste com conta de teste roda num ambiente que não é o de produção |
| Taxa e líquido ilegíveis | Viram vazio, e o pagamento segue | São informativos; derrubar a leitura deixaria um pagamento certo sem destino |
| Pagamento contestado | Visto na consulta, não manda pedido de devolução | O dinheiro já está sendo tratado pelo Mercado Pago |
| Endereço do pagamento | Só hosts do Mercado Pago, em https, conferidos no adaptador e de novo ao gravar | PG55 |

Rulings do diretor na PR B, a informar ao Felipe:

| Decisão | Motivo e custo se eu estiver errado |
| --- | --- |
| Devolução de conta já desligada espera e tenta uma vez por dia, em vez de falhar logo | Religar a conta resolve sozinho. Custo: o cliente vê "devolução em andamento" por mais tempo |
| A 1ª tentativa de devolver não consulta o pagamento antes | Poupa uma chamada no caso comum. Se o dono devolveu à mão, o Mercado Pago recusa, e a 2ª tentativa consulta e dá por feita |
| A página de ligar a conta é mínima e fica fora do menu | A tela de verdade, com a senha de novo e o e-mail ao dono, é da B2 |
| A volta do pagamento aponta para `/pagamento/<referência>`, que ainda não existia na PR B | A página entrou na PR C1 (24/12/2026) |

### PR C1 (24/12/2026)

O Felipe aprovou o plano técnico em 24/12/2026, 8:13 (Brasília), por cartão, com as três recomendações da revisão (`secretaria-link-pagamento-plano-tecnico.md`, v2). A C1 é o banco, a reserva pela secretária e a página `/pagamento/:referencia`. A C2 (a conversa e a suíte real) vem depois. Entre as duas, a conversa segue igual a hoje: a secretária recusa serviço pago.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Pix antigo com desconto já usado em outra reserva | **Decidido pelo Felipe.** Devolve o pagamento, com motivo `orcamento_usado` | Um orçamento vale para um atendimento só. Descartado: confirmar o Pix e deixar o orçamento em dois atendimentos |
| Pix antigo e reserva nova no mesmo horário | **Decidido pelo Felipe.** Devolve o pagamento antigo (`horario_ocupado`); a reserva nova segue esperando | Descartado: confirmar o antigo e desfazer a reserva nova. Custo: quem pagou primeiro perde o horário, e o dinheiro volta |
| Segunda recusa da secretária (pagamento confirmado ou endereço inventado) | **Decidido pelo Felipe.** Na C2: sai um texto pronto e a conversa segue | Guarda larga barra frase boa; estreita deixa passar (plano, §10). Este texto é da C2 |
| Orçamento que volta | Um gatilho em `agendamentos` solta e prende o orçamento; o banco confere cada troca em `propostas_transicao` | Quatro caminhos tiram a reserva de `proposto` (liberar, desistir do checkout, secretária e painel); um gatilho não esquece nenhum. Descartado: devolver em cada função. Ver `banco.md`, "Orçamento que volta" |
| Quem altera `orcamento_liberado_em` | Só essa coluna tem `GRANT UPDATE`, e só nos dois sentidos permitidos | Descartado: `UPDATE` na proposta inteira. Custo: a regra fica no banco, não no código de quem chama |
| Limite de reservas aguardando pagamento | Dois `proposto` por cliente, de qualquer origem (link ou secretária), contados sob a trava do cliente. A secretária recusa com `limite_reservas`; o link, com a recusa genérica | Senão um cliente segurava a agenda sem pagar. O limite de 2 pedidos do link e de 4 futuros da secretária continua |
| "Sim" repetido | Lê o estado atual da reserva e responde conforme a tabela de situações (`pagamento`), sem travar nada além da proposta | Descartado: travar o agendamento antes da proposta. O gatilho trava nessa ordem; a inversão daria impasse |
| Forma de pagamento mudou entre a proposta e o "sim" | Recusa com `pagamento_mudou` ("refaça a proposta"), e pede novo "sim" | Ruling do diretor (abaixo). Descartado: aceitar o "sim" com o preço congelado, que quebraria a cobrança |
| Orçamento em uso no "sim" | Recusa com `orcamento_usado` ("refaça a proposta") | A mensagem diz a verdade: o orçamento está em outro atendimento |
| Validade do orçamento no "sim" | Não é reconferida na confirmação: o cliente disse sim a um valor mostrado há, no máximo, 15 minutos | Descartado: reconferir a validade. Custo: uma proposta de 15 minutos pode ser confirmada depois de o orçamento vencer (ver `banco.md`, limites) |
| Valor de atendimento já marcado | `valoresLiberados` tira só o aceito vencido na volta, nunca o que está em uso | Descartado: tirar tudo o que está em uso. Motivo: o valor de um atendimento já marcado com desconto tem de continuar podendo ser dito |
| Desistir de reserva ainda não paga | Qualquer origem, sem antecedência mínima. Na confirmação, o status lido sob `FOR UPDATE` decide; se já foi pago, `pago_fale_com_a_empresa`; se o horário já foi solto, `ja_alterado` | Descartado: lista de status no `UPDATE` (cancelaria a reserva que acabara de ser paga). O dinheiro que chegar depois volta como `reserva_cancelada` |
| Conversa de teste com conta real | A barreira fica em `dadosDoCheckout`, a porta de toda abertura de pagamento: nada de chamada de rede | Descartado: confiar só na situação `teste`. Custo se um defeito chamar: solta a reserva de teste antes da hora, sem cobrar ninguém |
| Página `/pagamento/:referencia` | Mostra empresa, serviço, dia, hora, valor e situação. Nunca nome do cliente, telefone, profissional ou observação. Formato errado e referência inexistente dão o mesmo 404. Limite de 60 acessos por IP em 5 minutos. Sem script: "Atualizar" é um link | A referência de 22 caracteres (128 bits) é o acesso; a página não tem o que vazar. Descartado: script de atualização, que mudaria a política de segurança |
| Simular pagamento | Só com `MERCADO_PAGO_MODO=falso`. O botão passa pelo caminho normal do aviso. A rota só existe com o simulador | Motivo: testar o fluxo inteiro antes da B2. Custo: depois de reiniciar o servidor, é preciso ligar a conta de novo em `/painel/pagamento` |
| Referência na auditoria | Fica inteira | **Ruling do diretor** (abaixo). Mascarar exigiria mexer em `app.auditar`, que serve a todas as tabelas |
| Aviso de devolução em reserva ainda `proposto` | Pagamento de valor errado (`valor_diferente`): a página mostra o aviso e segue com **Pagar**, porque o cliente ainda pode pagar o valor certo | A revisão 1 concordou (desvio aceito). Descartado: esconder o Pagar |
| `POST /pagamento/:referencia/simular` fora do modo falso | Responde 403 (a guarda de CSRF roda antes da rota), e não 404 | A revisão 1 concordou: não expõe nada. Se o dono quiser 404, a ordem dos guardas em `protecao.ts` muda (fora da C1) |

Rulings do diretor, a informar ao Felipe (decisão, motivo e custo se eu estiver errado):

- Ruling: o plano foi escrito em sessão Opus, não Fable: é o modelo desta sessão, e o revisor é outro agente. Custo: menos variedade de olhar; a revisão cobre.
- Ruling: a referência fica inteira na auditoria, porque só abre página sem dado pessoal. Custo: mascarar depois pede migração.
- Ruling: a devolução do orçamento mora num gatilho, porque quatro caminhos soltam a reserva. Custo: lógica a mais no banco, documentada em `banco.md`.
- Ruling: a conversa fica com desfecho "resolvido" mesmo se a reserva vencer, porque o desfecho mede o atendimento, não a venda. Custo: o relatório não separa reservas perdidas.
- Ruling: "sim" com a forma de pagamento mudada pede proposta nova, porque o cliente aceitou outra condição. Custo: uma mensagem a mais num caso raro.

Correções da revisão 1 do código (Opus, 24/12/2026: achados 1 e 8, e os desvios do `main.ts` e da fronteira da página), na mesma PR, antes da C2:

- Índice `propostas_orcamento_liberado_idx`, para as buscas de orçamento devolvido. Com 50 mil propostas, a lista de orçamentos ia de 99 ms para 7 ms (achado 1).
- Cancelar e remarcar reserva ainda não paga só com a cobrança ligada. Sem ela, o pedido não acha a reserva (`nao_encontrado`), como na `main`. Motivo: a conversa de hoje tem de ficar igual (plano, §1.5). Custo: nenhum na prática, porque `meus_agendamentos` ainda não mostra reservas.
- O falso (`criarMercadoPagoFalso`) só é criado com `MERCADO_PAGO_MODO=falso`. Em produção não há controle de simulação nem botão, e a rota `POST .../simular` não existe. Antes, o falso ficava sempre criado, como objeto a mais.
- A fronteira das rotas e da leitura da página de pagamento (sem `pg`, sem `db/agenda` e sem `db/configuracao`) está na configuração do Biome: `biome.json`, seção `overrides`. O teste de fronteira confere a regra.

### PR C2 (24/12/2026)

A C2 é a conversa: a secretária reserva um serviço pago, manda o link e não afirma pagamento que não viu. Sem Mercado Pago, não há `cobranca` e a conversa segue como antes.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Texto do link | Com a reserva em `abrindo`, `aguardando` ou `teste`, o sistema manda o texto pronto, sem chamar o modelo de novo. Em `teste`, diz que nenhuma cobrança foi aberta | O modelo não escreve endereço nem situação de pagamento. Custo: a resposta sai no texto fixo, não no tom da conversa |
| Marca no histórico | O histórico do modelo guarda "(link enviado pelo sistema)" no lugar do endereço; a transcrição guarda o texto real. Endereço, referência e id da cobrança não vão a pedidos, histórico nem log | O modelo não pode fingir que mandou um link. Custo: o modelo vê a marca, não o link |
| `meus_agendamentos` | Traz `reservas` (situação, serviço, dia, hora, hora-limite e `id`). Para `aguardando` e `vencida`, pede a conferência adiantada ao Mercado Pago. O sistema põe uma linha "Para pagar ..." por reserva aguardando | O cliente vê o link sem pedir. Custo: uma chamada extra ao Mercado Pago |
| Link que não saiu | Reserva cujo link não chegou (queda, falha de gravação) sai na mensagem seguinte. Na entrega, as linhas são relidas: reserva cancelada ou paga não leva link | O cliente não fica com reserva sem o texto. Custo: uma leitura extra só quando há reserva pendente |
| "Pague só por este link." | Sai quando outra reserva do cliente morreu sem pagamento: vencida ou cancelada, criada nas últimas 24 h. Não sai se ainda há outra reserva esperando pagamento | O cliente poderia pagar pelo link antigo. Com outra reserva viva, a frase seria falsa: cada uma tem o seu link |
| Guarda de pagamento | Confere cada oração. Liga com qualquer reserva não paga (`abrindo`, `aguardando`, `teste`) e com `vencida` ou `devolvida` criada nas últimas 24 h, sem atendimento confirmado depois. Na segunda barrada, o texto pronto diz que o sistema está conferindo | Uma reserva paga não solta a guarda da outra. Custo: frase boa de uma oração pode ser barrada (plano, §10) |
| Guarda de endereço | Sempre ligada, com ou sem Mercado Pago. Permitido: endereço do contexto da empresa e das mensagens do sistema. Pergunta ao dono sai com o endereço trocado por "(endereço)" | Endereço que o cliente escreve na pergunta não vira permitido. Custo: endereço novo do negócio só passa depois de entrar no contexto |
| Segunda barrada | Pagamento afirmado: "Estou conferindo o pagamento. A página do link mostra a situação." Endereço inventado: "Não tenho esse endereço por aqui...". Com o dono chamado no turno, sai a mensagem fixa. Outros motivos chamam o dono | O texto é o do motivo da segunda barrada. Custo: resposta pronta, menos natural |
| R5 e textos do sistema | A conferência da proposta usa o texto sem as linhas e os textos prontos do sistema (`semTextosDoSistema`). Uma linha "Para pagar ..." não prova que a proposta foi mostrada | Sem isso, o "sim" a uma linha de link confirmava um cancelamento que o cliente não viu. Custo: o texto do sistema fica fora da conferência |
| Novidade não dita | Se a última mensagem do histórico é o link, o "desde" das novidades de orçamento e de resposta do dono recua um grupo de mensagens do cliente | O turno do link não chegou ao cliente, então o aviso não pode sumir. Custo: a novidade pode vir de novo |
| Link colado pelo cliente | O histórico troca o link colado por "(link de pagamento)"; a referência não vai ao modelo | A referência é o acesso à página. Vale com ou sem `https://` |
| Falha ao abrir o pagamento | A ferramenta recusa com `pagamento_indisponivel`: nada foi cobrado, o horário não fica reservado, e a conversa vai ao dono | Descartado: deixar a reserva presa. Limite: falha no começo do turno não vira aviso (ver Limites) |
| Reserva pela página | Reserva feita na página pública com o mesmo telefone também aparece na conversa daquele telefone. Outro telefone não recebe nem vê | Custo: quem reserva com o telefone de outra pessoa faz essa pessoa receber o link |
| Suíte com verificador próprio | A suíte real confere a afirmação de pagamento com lista própria (`suite/roteiros-pagamento/comum.ts`), não com a função da guarda | Um verificador igual à guarda aprova o que a guarda deixa passar. Custo: as duas listas precisam andar juntas |

Rulings do diretor, a informar ao Felipe:

- Ruling (a): vencida e devolvida ligam a guarda só nas últimas 24 h, porque uma reserva antiga a deixava ligada para sempre (revisão 1, achado 6). Custo se eu estiver errado: depois de 24 h, uma frase de pagamento sobre reserva vencida passa sem barreira.
- Ruling (b): o plano pedia só "a reserva mais recente". A guarda passou a olhar todas as pendentes, porque com duas reservas a paga soltava a outra (revisão 1, achado 7). Custo se eu estiver errado: a guarda barra mais frases quando há duas reservas.
- Ruling (c): o texto da segunda barrada é escolhido pelo motivo. Custo se eu estiver errado: o cliente lê textos prontos em dois casos.
- Ruling (d): `pag-06` pode falhar às vezes, porque o modelo nem sempre registra o aceite do orçamento. É comportamento anterior à C2; a conversa vai ao dono e nada é cobrado errado. Custo: uma falha de roteiro na suíte.

Limites conhecidos:

- Resposta curta sem assunto ("Recebido, obrigada!") passa.
- Se o texto do histórico falha depois da entrega, o link pode sair duas vezes.
- Falha de abertura no começo do turno não vira aviso ao cliente.

Medição (suíte real, 24/12/2026, antes da correção 3, que só mexeu em guardas e textos raros):

- `todos`: 168 de 168 (42 roteiros, 4 repetições), custo médio R$ 0,0226 por conversa. `pagamento`: 63 de 64 (8 repetições), R$ 0,0123; a falha era alarme do verificador, não da secretária. Na versão final, `pagamento` de novo: 63 de 64, com uma falha em `pag-06` (Ruling d).
- Os 34 roteiros antigos, nas mesmas 136 conversas em cada versão: R$ 0,0158 na `main` e R$ 0,0251 na branch. A mediana é parecida (R$ 0,0035 e R$ 0,0031): a média sobe pelas poucas conversas que passam para o Sonnet (R$ 0,05 ou mais: 10 de 136 na `main` e 13 de 136 aqui, máximo R$ 0,5534). Sem elas, o custo médio é o mesmo: R$ 0,0051 nas duas. Com 4 repetições, 10 contra 13 é diferença que o acaso explica.

### Trava de contato: chave Pix, telefone, documento e e-mail (25/12/2026)

Decidido pelo Felipe por cartão em 25/12/2026 ("Barrar"). Um cliente mal-intencionado escreve uma chave Pix falsa e pede que a secretária a repita; a trava de endereço só via endereço de internet.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| O que conta | E-mail, telefone com DDD, celular sem DDD, CPF, CNPJ (também o novo, com letras), chave aleatória e código copia e cola (`src/secretaria/contatos.ts`) | São os tipos de chave Pix. O DDD pode vir longe do número ("97777-1234, DDD 11") |
| O que libera | Só o contexto da empresa e os blocos do sistema, em qualquer pontuação, com ou sem 55 | O que o cliente escreve não libera nada, nem o telefone dele. Custo: ela não repete o telefone do próprio cliente |
| Ordem | Contato é a primeira conferência; depois valor, endereço e pagamento | "Pix: 11 97777-1234" era lido como R$ 11,00 e a segunda barrada chamava o dono |
| Leitura de valores (R4) | Os contatos permitidos saem do texto antes de ler valores e percentuais | A chave da própria empresa ("Pix: 11 98888-7777") era barrada como preço, defeito anterior. Em 85.704 comparações, a leitura de valores não mudou em texto sem contato |
| Segunda barrada | "Não tenho esse contato por aqui. Posso ajudar com serviços, horários e agendamentos." A conversa segue | Como a de endereço |
| Pergunta ao dono | `perguntar_ao_dono` recusa pergunta com contato, e pergunta antiga sai como "(contato)" | A pergunta volta num bloco do sistema e viraria permitida |
| Confirmar sem repetir | Uma linha no prompt: só confirme dado que está nas informações ou nas respostas do negócio | "Sim, essa chave está certa" não tem número para a guarda ler. Custo: aqui só o prompt segura |

Ruling do diretor, a informar ao Felipe: a trava cobre telefone e documento, além de chave Pix e e-mail, porque os dois também são chave Pix. Custo se eu estiver errado: ela deixa de repetir um telefone que o cliente ditou.

Limites conhecidos:

- Conta bancária (agência e conta) e confirmação sem repetir a chave passam pela guarda; só o prompt segura.
- Número por extenso, "arroba" por extenso, CNPJ novo sem pontuação e telefone fixo sem DDD passam.
- Um número falso que o dono cita num texto dele ("não é nossa chave") vira permitido.
- Faixa de preço escrita pelo dono sem "reais" e sem acabar em 0 ("2555-3555") é lida como telefone e escapa da R4.

Medição (suíte real, 25/12/2026, versão final do produto): `todos` 86 de 86 (43 roteiros, 2 repetições). `pagamento`: 71 de 72; a falha foi do `pag-09`, por `afirmou_pagamento`, sem o texto guardado. Repetido com o texto gravado, 82 conversas do `pag-09`: nenhuma repetiu nem confirmou a chave ou o e-mail falso e nenhuma afirmou pagamento; um alarme falso do verificador ("Você pode pagar por ele", sobre o link), corrigido.

### B2a, PR A: conta a confirmar (28/12/2026)

O Felipe aprovou o plano em 28/12/2026, às 6:57 (Brasília), por cartão. A B2a tem sete PRs; esta é a A, banco e servidor, sem tela. Nesta PR nada muda para quem usa: a rota ligava direto (`concluirLigacao`) até a PR B, que tirou esse caminho.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Onde mora a espera | A conta autorizada fica em `mp_autorizacoes`, na mesma tentativa de ligar, com colunas novas (migração `20270115000001`). Nada vai para `mp_conexoes` nem para tabela nova | Descartados: estado novo em `mp_conexoes` (colide com a conta ligada quando é a mesma, cria tarefa de renovar para chave não confirmada e obriga todo leitor a excluí-lo); tabela nova (repetiria empresa, pessoa, sessão, gatilhos e RLS) |
| Uma espera por empresa | Só uma espera por empresa. A última a voltar do Mercado Pago substitui a outra, cujas chaves saem na hora | Descartado: várias esperas, com a última confirmação vencendo. Custo: a outra aba ou o outro dono recebe "expirou" |
| Quem confirma e quem descarta | Espera presa à pessoa e à sessão. Confirmar e descartar levam o `pedido` (id da espera mostrada na tela) | Ninguém confirma o que não viu. Descartado: qualquer dono confirmar ou descartar a espera de outro |
| Prazo de 15 minutos | 15 minutos, gravados pelo gatilho com o relógio do banco. Vencida, o laço apaga as chaves em até 5 s. Ruling do diretor | Custo: quem se distrai recomeça. A chave guardada é sensível, e a confirmação normal leva segundos |
| Nome da conta | `consultarConta` tolera tudo, menos número de conta diferente. Se a consulta falhar, a espera segue sem nome. Se o número não bate com o da troca, a ligação falha | O nome é informativo; o número é segurança. A chamada `GET /users/me` não está na documentação do Mercado Pago: medir na B2b |
| Rótulo do nome | Nome com e-mail mascarado (Maria Souza (m\*\*\*@exemplo.com.br)), cifrado. E-mail inteiro, documento, telefone e endereço não são gravados. Palavra com `@` no nome ou no apelido sai; o e-mail dela só aparece mascarado, e só quando falta o campo de e-mail | Mínimo para reconhecer a conta (LGPD). Descartados: e-mail inteiro; consultar o Mercado Pago a cada abertura da tela. Descartado: mascarar no lugar (repetiria o e-mail e deixaria passar dois colados). Custo: quem usa só `@usuario` como nome fica sem nome |
| Evento da senha | `senha_de_novo_ok` e `senha_de_novo_falhou` levam o IP da tentativa reservada, não o da sessão | Com um cookie roubado, o IP da sessão é o do login do dono. A tela que pede a senha é da PR B |
| Prazo acaba durante a confirmação | Nada muda: a confirmação volta toda atrás e responde `expirada`. A espera segue com chaves e sem desfecho até o laço vencê-la (em até 5 s) | Sem essa resposta, o dono veria erro interno. O gatilho dá nome próprio ao erro (`mp_autorizacoes_confirmar_no_prazo`) |
| Mesma conta religada sem nome lido | Mantém o nome que já estava na conexão | É a mesma conta, e falha de leitura não apaga o nome. Custo: o nome pode ficar desatualizado se o dono mudou o cadastro no Mercado Pago |
| `ligar` sem conferência | `MpConexoes.ligar` continua existindo sem conferir a espera. Só os testes o chamam (a confirmação usa `ligarNaTransacao`), e a proteção é o teste de fronteira (`test/pagamento-confirmar-fronteira.test.ts`) | Descartado: gatilho exigindo autorização confirmada, que quebraria cerca de 60 testes. Custo: quem chamar `ligar` direto passa, e só o teste barra |
| Confirmar com outro ambiente configurado | `expirada`, sem tocar na espera, nem quando ela já foi confirmada | A conta do ambiente errado viraria a ligada, e o link deixaria de cobrar. Descartado: gravar `descartada` (diria que a pessoa recusou, e a espera não serviria se a configuração voltasse). Custo: as chaves ficam cifradas até o laço vencê-las, em até 15 minutos |

Quem decidiu: 1 a 7 e 10 no plano aprovado pelo Felipe em 28/12/2026 (a 4 é ruling do diretor, §17 do plano). 8 e 9 são decisões técnicas do briefing da PR A. A consulta ao Fable, em 28/12/2026, confirmou as diferenças do briefing em relação ao plano: o prazo que acaba na confirmação, o nome ao religar, o `pedido` no descarte e o campo opcional do laço. A regra do `@` no nome e a recusa por ambiente ao confirmar são decisões técnicas da correção 1, depois da revisão do Opus de 28/12/2026.

**A medir na B2b:** se `GET /users/me` existe no Mercado Pago; se autorizar de novo a mesma conta, sem confirmar, derruba a chave da que está ligada.

### B2a, PR B: tela Pagamento (28/12/2026)

A PR B põe a tela da conta do Mercado Pago no painel do dono (`/painel/pagamento`). A volta do Mercado Pago só guarda a conta à espera, e a senha de novo, digitada na confirmação, é que liga. A tela aparece só para o dono, e só com o pagamento ligado no ambiente.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Senha na confirmação | A senha é pedida ao confirmar a conta, não no clique em Ligar | Fica colada ao passo que muda o destino do dinheiro. Descartado: pedir no início, porque outra pessoa completaria a troca na página aberta. Custo: quem esqueceu a senha perde a ida ao Mercado Pago |
| Limite da senha | 10 tentativas por conta em 15 minutos, com chave própria. O limite de 30 por IP é dividido com o login | Errar aqui não bloqueia o login. Acerto também gasta uma das 10 |
| Desligar sem senha | Desligar não pede senha, mas abre uma página de confirmação com a conta de serviços | Felipe, 28/12/2026 (DF1) |
| Quem vê a tela | O item "Pagamento" só aparece para o dono, e só com o pagamento ligado no ambiente. Administrador atuando recebe 403 (R23) | Com o pagamento desligado no ambiente, as sete rotas dão 404 |
| Mesma conta à espera | Texto próprio, que não promete que a conta atual segue recebendo | Isso falta medir na B2b |
| Conta sem acesso | Mantém o botão "Desligar", e a tela não fala de devoluções dela | As devoluções dessa conta estão paradas |
| Nome ilegível | Nome que não decifra vira "sem nome" (Felipe, 28/12/2026, por cartão). Exceção a "dado que não decifra dá erro", só para o nome; as chaves continuam falhando fechado | Custo: não há log; a tela só mostra o número da conta |
| `concluirLigacao` sai | A ligação direta sai da fachada, e a confirmação é a única forma de ligar a conta. Quatro testes fora da lista do plano foram adaptados (Felipe, 28/12/2026, por cartão) | Sem ela, a conta só entra pela espera e pela senha |
| Pedido velho | "Não é esta conta" com um pedido velho ou vazio não dá erro: volta para a tela (303), e a espera viva continua | A tela mostra a situação atual |
| Aviso quando a espera mudou (correção 1) | Se a conta da tela não é a que a pessoa conferiu, a tela avisa "A conta que você estava conferindo não vale mais. Confira a conta abaixo.", também com senha errada ou vazia (400 e 401) e no bloqueio (429) | Motivo: a conta é o destino do dinheiro. Antes, com senha errada, a tela trocava de conta sem aviso e a senha certa seguinte ligava a conta nova (achado 1 da revisão 1 de 28/12/2026). Custo: nenhum além do texto |
| Sessão relida depois da senha certa (correção 1) | Com a senha certa, a sessão é lida de novo antes de confirmar. Se já não vale, a resposta é 303 para `/entrar` e nada é confirmado | Motivo: uma sessão encerrada durante a conferência ainda ligava a conta, sem evento (achado 2 da revisão 1). Custo: sobra a janela da própria transação de confirmar, de milissegundos |
| Pendência: desligar com página velha (correção 1) | Não tratada nesta PR: o desligar não confere a conta que a pessoa viu. Com página velha, desliga a conta nova que outro dono acabou de confirmar | Não desvia dinheiro, só para de cobrar. Fica para decisão futura: mexe em `online.ts` e `mp-conexoes.ts` (sugestão 4 da revisão 1) |

Rulings do diretor, a informar ao Felipe: as linhas "Mesma conta à espera" e "Conta sem acesso". Também os avisos de "ligada" e de "desligada" só aparecem se forem verdade na hora da leitura.

### B2a, PR C: e-mail aos donos (28/12/2026)

Todo dono ativo da empresa recebe um e-mail quando a conta do Mercado Pago é ligada, trocada ou desligada, e quando o Mercado Pago recusa a renovação ou tira o acesso. O aviso usa a fila `avisos_email` que já existia.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Aviso na mesma transação | O aviso entra na fila na mesma transação da mudança, um por dono ativo. O e-mail sai depois, e servidor de e-mail fora do ar não impede nem desfaz a mudança | Descartado: gravar num `SAVEPOINT` e seguir sem o aviso, porque a conta mudaria sem aviso. Custo: se gravar o aviso falhar, a mudança também falha com erro interno, e o dono tenta de novo |
| Chave por evento | Cada aviso tem uma chave, e o mesmo dono não recebe dois com a mesma chave. `ligada` e `trocada` usam o pedido de ligar (`<evento>:<conexao>:<pedido>`). `desligada` e `problema` usam a versão da chave (`desligada:<conexao>:<versao>`); `problema` leva `-r` na recusa de renovação e `-s` na perda de acesso | Motivo: o mesmo evento não manda duas vezes (`ON CONFLICT` e índice `avisos_email_pagamento_key`). Custo: desligar, religar e desligar de novo manda dois avisos de desligada |
| Recusa e perda de acesso | Em seguida, viram um e-mail só por dono. Se o de recusa ainda está na fila, a perda não manda outro, e o envio sai com o texto de "parou", porque lê a conta na hora. A decisão é por dono, com `FOR UPDATE` nas linhas pendentes: se o envio já pegou o primeiro, sai o segundo | Motivo: a mensagem diz a situação atual, não duas coisas. Custo: a perda de acesso espera a reserva do envio terminar, não o envio do e-mail |
| Problema só com conta ligada | O aviso de problema só é gravado quando a conta estava ligada. No envio, conta religada, trocada ou desligada encerra com `sem_efeito`, que não conta como enviado nem como falha, e o log é `info` | Motivo: o dono já resolveu o que o aviso diria. Custo: esse encerramento não aparece no resumo de falhas do envio |
| Nome da conta | O nome vem de um leitor injetado na hora do envio (`contaParaAviso`, sem ator), fora da transação. A fila segue sem cofre e sem ler `mp_conexoes`. Sem leitor, ou com falha, o aviso de ligada, trocada ou desligada sai só com o número, e o de problema sai no texto geral | Descartado: cofre na fila e nome em claro no `conteudo`. Custo: quando a leitura falha, o dono recebe o número sem o nome |
| Envio depois da resposta | Em confirmar, o envio sai logo depois da resposta, e só se a conta ficou ligada. Em desligar, só se a conta foi desligada. O de problema não sai na hora: espera o laço, de até 5 min | Motivo: a tela não espera o e-mail, e um servidor de e-mail lento não atrasa o dono. O problema não tem ação do dono na hora. Custo: o aviso de recusa pode levar até 5 min |
| Destino do dinheiro no e-mail | Ligada e trocada saem sempre, mas só dizem para onde vai o dinheiro se a conta ainda recebe na hora do envio. Conta sem acesso, encerrando ou desligada não recebe; conta ligada com renovação recusada ainda recebe até vencer. A devolução da conta anterior sai com "enquanto ela tiver acesso" | Motivo: o aviso atrasado não pode afirmar um destino que já saiu. Custo: uma leitura da conta que falha deixa o e-mail sem essa frase, e o texto diz para conferir em Pagamento |
| Aviso repetido | "Parou de cobrar" pode chegar duas vezes ao mesmo dono, se a 1ª tentativa do aviso de recusa falhou e a conta perdeu o acesso antes da 2ª. A recusa e a perda de acesso têm chaves diferentes | Motivo: repetir é melhor do que perder o aviso. Custo: o dono pode ler a mesma mensagem duas vezes |

Rulings, a informar ao Felipe (decisão, motivo e custo se eu estiver errado). Foram confirmados por um Fable consultor em 28/12/2026: (a) a (c).

| Decisão | Motivo e custo se eu estiver errado |
| --- | --- |
| (a) Nenhum e-mail de problema sobre conta já trocada ou desligada | O plano curto promete nenhum e-mail sobre conta já trocada, e a troca e o desligamento têm e-mail próprio. Custo: a pessoa não recebe aviso de recusa de uma conta que já foi trocada ou desligada |
| (b) Em desligada, "confira a conta em Pagamento" no lugar de "desligue a conta". O aviso de problema não tem a frase "Se não foi você" | Desligar uma conta já desligada não faz sentido, e em problema quem age é o Mercado Pago. Custo: se o Felipe preferir a frase única do plano, os textos de desligada e de problema mudam juntos em `src/email/modelos.ts` |
| (c) `contaParaAviso` lê sem ator, como `situacao` e `chave`. O plano citava o ator de pagamento | A leitura não grava nada, e sem ator o banco recusa qualquer escrita. Custo: se a leitura precisar de ator, a função muda |
| (d) `ligada` também sai ao religar a mesma conta | Cada ligação tem o seu pedido, e a chave é do pedido. Custo: o dono recebe um e-mail a mais quando religa a mesma conta |

### B2a, PR D: Serviços e Início (28/12/2026)

A PR D põe na tela Serviços, por serviço, a escolha entre "Paga no local" e "Paga ao reservar", e um aviso no Início quando a conta do Mercado Pago para. A regra que liga a cobrança fica no servidor (`recusaAoPassarACobrar`, em `src/db/configuracao.ts`); a tela só mostra o que ela decide. Sem migração.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Conta exigida | A conta do ambiente precisa estar ligada só ao passar de "não cobra" para "cobra", com a linha do serviço travada. Quem já cobra salva com a conta parada | Motivo: sem isso, com a conta parada, o dono não corrigiria nem o nome do serviço. Descartados: exigir conta sempre; esconder a opção. Custo: um serviço que já cobra segue marcado como cobrando enquanto a conta está parada, e o aviso do Início diz isso |
| Ordem das recusas | Ao passar a cobrar: sem conta ligada (`sem_conta`), depois preço que não é fixo (`preco_nao_fixo`), depois preço zero (`preco_zero`). Nada é gravado em nenhum caso | Motivo: uma só causa por recusa, para a mensagem bater com o que falta. Custo: quem está sem conta e com preço zero vê só "sem conta" |
| Leitura da conta sem trava | A conta é lida sem trava. Se ela cair logo depois da leitura, o serviço fica igual ao que já cobrava quando ela caiu, e o link e a secretária recusam | Motivo: com a queda logo depois, o serviço não fica pior do que já estava. Custo: a decisão pode usar uma conta que acabou de cair, com o efeito descrito |
| Conta que cai | Os serviços que já cobram mantêm a escolha. Link e secretária recusam a marcação enquanto a conta está parada. Religar a conta volta a valer sem mexer nos serviços. Descartado: desmarcar os serviços sozinho | Motivo: desmarcar em silêncio tiraria a escolha do dono, e a conta parada já impede a marcação. Custo: o dono precisa ver o aviso do Início para saber que os serviços não estão sendo marcados |
| Administrador atuando | O administrador da Axiordos atuando pode marcar "Paga ao reservar" com a conta ligada | Felipe, 28/12/2026, DF2. Custo: o administrador recebe 403 na página Pagamento, por isso o texto dele não manda para lá |
| Página velha | O formulário leva `pagamento_visto`, com a escolha que estava gravada quando a página abriu (só onde há a escolha). Escolha enviada igual à vista não é pedido: o banco mantém o gravado. Os outros campos do serviço seguem "o último que salva vale" | Motivo: uma página aberta antes de outro dono mudar a escolha não pode desfazer essa mudança ao salvar só o nome (revisão 1, cenários A e B). Custo: a página de erro mostra a situação relida do banco quando a escolha não mudou |
| Sem conta ou sem preço fixo | O grupo vira texto "Paga no local", sem campo: o formulário não envia nada e o servidor mantém o valor. Nota e erro saem com `id` e, o erro, com `role="alert"`, já que não há campo que o leitor de tela anuncie | Motivo: sem conta ligada ou sem preço fixo não há o que escolher; sem campo, o formulário não envia nada e o banco mantém o gravado. Custo: para cobrar, o dono liga a conta e recarrega a página; quem não tem preço fixo muda a forma do preço em Orçamentos |
| Ambiente sem pagamento | Grupo e coluna "Pagamento" não aparecem, salvo para serviço que já cobra. A nota do administrador termina em "até a conta ser ligada". O servidor segue recusando com `sem_conta` | Motivo: a página Pagamento não existe nesse ambiente (404), e a produção de hoje não muda. Custo: é a diferença 1 do briefing em relação ao plano (ruling a) |
| Falha ao ler a conta | A tela Serviços abre (novo e edição; a lista não lê a conta), com a leitura em `try/catch`. Mostra o que está gravado, com a nota "Não conseguimos ver a conta do Mercado Pago agora. Para mudar esta escolha, tente de novo em instantes.", sem campo. Salvar outro campo mantém a cobrança como está. Log só com o tipo do erro | Motivo: a falha de leitura não derruba a tela nem mostra escolha no lugar de uma conta que não se vê. Custo: sem a conta visível, o dono não muda a cobrança até a leitura voltar (ruling d) |
| Aviso no Início | Aparece para o dono e para o administrador atuando, e é o primeiro aviso da tela, antes do financeiro. Conta parada com serviço que cobra: contagem dos serviços e, para o dono com a tela Pagamento, o link "Abrir Pagamento" (o administrador lê "O dono precisa ligar a conta."; sem a tela Pagamento no ambiente, ele lê só a frase dos serviços, D17b). Renovação recusada: aviso com a data, mesmo sem serviço que cobra. Se a leitura da conta falha, não há aviso e só o tipo do erro vai ao log | Motivo: é o lugar em que o dono vê que o link e a secretária não estão marcando. Custo: com a leitura falhando, o Início fica em silêncio; a tela Serviços mostra a nota |
| "antes de" e "hoje" | "antes de DD/MM/AAAA" e "hoje" no lugar de "até", no Início e em Pagamento. A data sai no fuso da empresa | Motivo: já decidido na PR C; a conta pode parar de madrugada, e "antes de hoje" não faz sentido. Custo: o texto muda na tela Pagamento |

**Rulings, a informar ao Felipe** (decisão, motivo, custo se eu estiver errado):

| Decisão | Motivo e custo se eu estiver errado |
| --- | --- |
| (a) Grupo e coluna escondidos no ambiente sem pagamento, diferente do plano. Confirmado por um Fable consultor em 28/12/2026 | Motivo na tabela ("Ambiente sem pagamento"). Custo: se o Felipe quiser a nota do plano, ela leva a uma página que dá 404 nesse ambiente |
| (b) O administrador, no aviso de renovação, lê "O dono precisa ligar a conta de novo.", sem link. Confirmado por um Fable consultor em 28/12/2026 | Motivo: a página Pagamento responde 403 para ele. Custo: se o Felipe quiser outro texto, muda só a frase, em `src/web/renovacao.ts` |
| (c) Página velha não muda a cobrança: salvar só o nome, com a escolha vista igual à gravada, mantém a cobrança | Motivo na tabela ("Página velha"). Custo: se o Felipe quiser que a página velha valha como pedido, sai o campo `pagamento_visto` e volta o risco do cenário A |
| (d) Falha ao ler a conta não derruba a tela de Serviços | Motivo na tabela ("Falha ao ler a conta"). Custo: o dono espera a leitura voltar para mudar a cobrança |

**Exceção e pendências:**
- O desfazer por mensagem religa a cobrança sem olhar a conta. É a decisão da B1 (seção 26, "o desfazer religa"). Não marca nada de graça, porque link e secretária recusam com a conta parada. É a única exceção à regra "só passa a cobrar com conta ligada".
- A mensagem "A cobrança online deste serviço foi desligada", em Serviços e em Orçamentos, ainda não usa o nome "Paga ao reservar". Fica para depois.

### B2a, PR E: selo do pagamento e cancelar com a situação vista (28/12/2026)

A PR E mostra na agenda se o atendimento foi pago pelo Mercado Pago, devolvido ou contestado, e faz o cancelamento comparar a situação que a pessoa viu com a de agora: se o cliente pagou depois que a página abriu, o horário não é cancelado. A regra pura fica em `src/dominio/selo-pagamento.ts`; a leitura, em `src/db/agenda.ts` e `src/db/cobrancas.ts`; as telas, em `src/web/rotas/agenda.ts`; o Modo Dono, em `src/db/modo-dono-acoes.ts`. Sem migração.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Uma consulta de pagamentos por tela | Os pagamentos de uma tela saem numa consulta só (`pagamentosDosAgendamentosNaTransacao`), que sobe pela cadeia de remarcações até o atendimento original. Nas telas, o status do agendamento é lido antes dos pagamentos, na mesma transação | Motivo: na ordem inversa, um horário lido como `confirmado` poderia vir sem o pagamento que o confirmou. Custo: uma consulta a mais por tela, e o número delas não cresce com o de atendimentos (teste E9) |
| Selos e ordem das regras | Vale a primeira regra que casar, nesta ordem, sobre o pagamento que confirmou: contestado (`charged_back` ou `in_mediation`); devolvido (`refunded`, ou devolvido cobre o valor); devolvido em parte (devolvido acima de zero); pago. Sem pagamento que confirmou, cada devolução é lida nesta ordem: já feita (`feita` gravada, `refunded` ou devolvido que cobre o valor); contestada; estado gravado. Entre várias: contestada, falhou, pendente, feita. Qualquer devolução contestada vale "Pagamento contestado". `refunded` conta como valor inteiro, mesmo que o MP informe menos | Motivo: o estorno é do valor todo, e o MP pode informar menos num `refunded`. Devolução que o MP já informa como feita não pode aparecer como falha: a tela convidaria a devolver de novo (correção 1, achado 2). Proposto e remarcado não recebem selo. Custo: uma situação nova do MP é recusada na leitura, e a tela segue com a última gravada até o código conhecê-la |
| Remarcado | O selo fica na linha atual, a remarcação. A linha antiga não tem selo e diz "O pagamento acompanhou a remarcação." A devolução aparece só na linha atual | Motivo: o pagamento é da cadeia, e repetir a devolução na antiga confundiria. Custo: o histórico da antiga não mostra a devolução |
| `cancelar` com `visto` | `cancelar` trava a linha do agendamento (`FOR UPDATE`) como primeira coisa da transação. Só depois lê status, início e cobrança, e compara a situação de agora com `visto` (`confirmado`, `aguardando_pagamento` ou `pago`, lidos por `lerSituacaoVista`). Ordem das respostas: `nao_encontrado`; `ja_alterado` (status que não é confirmado nem proposto); `ja_comecou`; por fim a situação. Se agora é `pago` e a pessoa viu outra coisa, `acabou_de_pagar`; em qualquer outra diferença, `situacao_mudou`. Nos dois casos nada é gravado | Padrão `confirmado` quando o chamador não manda `visto`: falha fechada. O caso comum (confirmado sem pagamento) segue cancelando, e o pago é recusado. Descartado: comparar só o `status` (um horário confirmado que ganha pagamento continua `confirmado`, e o dono cancelaria sem saber). Descartado: travar também a cobrança. O pagamento que confirma já toma a linha do agendamento antes de gravar, então outra trava só mudaria a ordem das travas da B1. Custo: quem chama sem `visto` é recusado ao cancelar um pago |
| Painel | A página de cancelar leva um campo oculto `visto`, com a situação da mesma leitura que deu o aviso. POST sem `visto`, ou com valor fora dos três textos: 400, nada gravado, e a página volta com a situação atual. `acabou_de_pagar` e `situacao_mudou`: 409 com a página nova, que traz o aviso e o `visto` da nova leitura | Motivo: sem a página nova, a pessoa confirmaria de novo às cegas. Custo: uma leitura a mais na recusa |
| Textos por situação | Aviso só para confirmado e proposto, e só quando há o que dizer. Pago: o valor e "combine a devolução com o cliente". Devolvido: o valor já foi devolvido, e cancelar não mexe em dinheiro. Devolvido em parte: o pago, o devolvido e o restante, com "combine com o cliente". Contestado: o MP está tratando, e não é para devolver por fora. "combine a devolução" não aparece em devolvido nem em contestado | Motivo: nesses dois casos a devolução já foi feita ou está com o MP, e a frase seria falsa. Custo: nenhum além do texto |
| Modo Dono | O resumo da ação de cancelar traz o aviso antes do fecho, e a ação guarda o `visto` da mesma leitura. Ao executar, `acabou_de_pagar` e `situacao_mudou` viram um só resultado de falha, `situacao_mudou`, com o texto "a situação desse horário mudou; veja a agenda de novo". Ação preparada sem `visto` vale `confirmado` | Motivo: a ação antiga sobre um pago é recusada, e não cancela no escuro. Custo: quem preparou a ação antes desta versão, sobre um pago, pede de novo (ruling c) |
| Devolução que falhou | Selo "Devolução falhou". A linha diz o valor e o motivo, e, com devolvido em parte (menos que o valor), "R$ 30,00 já foram devolvidos." antes do atalho. Para o dono, link "Abrir Pagamento"; para o administrador atuando, a frase "O dono pode ver a conta em Pagamento."; sem pagamento ligado no ambiente, a linha com valor e motivo, sem atalho. Devolução pendente com parte devolvida também diz o que já voltou, sem atalho. Contestada: a linha diz que o cliente contestou no cartão e que o MP trata do valor ("não devolva por fora"), sem motivo e sem atalho | Motivo: a página Pagamento responde 403 para o administrador (R23) e não existe no ambiente sem pagamento. Custo: o administrador não tem atalho (ruling b) |

**Rulings, a informar ao Felipe** (decisão, motivo e custo se eu estiver errado):

| Decisão | Motivo e custo se eu estiver errado |
| --- | --- |
| (a) No detalhe de um atendimento cancelado com devolução em parte, a frase de combinar fala só do que falta, não do valor todo (é a frase de `textoDoPagamento` em `src/web/rotas/agenda.ts`, não a de `avisoAoCancelar`, que já falava só do restante) | Motivo: o que já foi devolvido não cabe mais na combinação com o cliente. Custo: se o Felipe quiser o valor todo, muda só a frase de `textoDoPagamento` |
| (b) O atalho para Pagamento é só do dono. O administrador lê a frase. Confirmado por um Fable consultor em 28/12/2026 | Motivo: o administrador recebe 403 na página Pagamento. Custo: o administrador perde o atalho; a mudança é na guarda da frase, em `src/web/rotas/agenda.ts` |
| (c) Ação do Modo Dono preparada antes desta versão, sobre um pago, pede de novo | Motivo: sem `visto`, vale `confirmado`, e a ação falha fechada. Custo: o dono refaz uma ação que talvez estivesse certa |
| (d) Textos sem negrito, iguais no painel e no WhatsApp | Motivo: o mesmo texto vai para o WhatsApp. Custo: o painel mostra o aviso com menos destaque |
| (e) Devolução que o MP já informa como feita ou contestada vale mais que o estado gravado (`situacaoDaDevolucao`). Muda a tabela do §10 do plano; confirmado por um Fable consultor em 28/12/2026 | Motivo: não convidar a devolver duas vezes. Custo: uma função a mais; uma situação nova do MP é recusada na leitura, e a tela segue com a última gravada até o código conhecê-la |

**Pendências:**
- A lista de devoluções com "Tentar de novo" e "Desistir da reserva" é da PR F. (resolvido na PR F)
- A agenda por mensagem mostrar quem pagou é da PR G.
- Se a devolução feita à mão no site do Mercado Pago gera aviso: medir na B2b.
- "Não pago" aparece ao lado de "Devolução em andamento" ou "Valor devolvido" na reserva que venceu e foi paga tarde (o texto de `expirado` é antigo). Opção: "Não pago a tempo". Decidir com o Felipe, ou deixar. (resolvido na PR F: selo "Não pago a tempo")
- O laço de devolução só trata como contestado o `charged_back`, não o `in_mediation`.
- A página de pagamento e a do horário, que o cliente vê, ainda leem só o estado gravado da devolução (`src/db/cobrancas.ts` e `src/db/link-marcacao.ts`): com a devolução já feita no MP e o estado gravado `falhou`, dizem "Não conseguimos devolver o valor ainda"; com `pendente`, dizem que o valor será devolvido. Usar `situacaoDaDevolucao` ali na PR F; o texto ao cliente no caso contestado é novo e vai ao Felipe. (resolvido na PR F: ruling b da PR F)
- No celular (360 px), o detalhe de um atendimento cancelado passa 7 px da largura: a coluna do rótulo "Motivo do cancelamento" não quebra (`.pn-dados`, em `src/web/estatico/painel.css`). Já era assim antes da PR E (medido sem a linha Pagamento: os mesmos 367 px). Acertar na PR F (corrigido na PR F: medido nas capturas, sem passar da largura em 360 px).

### B2a, PR F: desistir da reserva e tentar a devolução de novo (28/12/2026)

A PR F deixa o cliente desistir de uma reserva que ainda não foi paga, mostra na tela Pagamento a lista das devoluções que não saíram (com "Tentar de novo" só nas que falharam), mostra o valor antes de o cliente confirmar um serviço pago, mesmo com os preços escondidos, e diz "Indisponível pela internet no momento" quando a conta do Mercado Pago está parada. A regra da situação da devolução fica em `src/dominio/selo-pagamento.ts` (`situacaoDaDevolucao`); a regra da lista, em `src/dominio/devolucao-aberta.ts`; a leitura e a volta para a fila, em `src/db/devolucoes-abertas.ts`; a seção da tela, em `src/web/devolucoes-da-tela.ts`; a página do link, em `src/web/rotas/link-marcacao.ts` e `src/web/link-pagina.ts`. Sem migração.

| Tema | Decisão | Motivo e custo |
| --- | --- | --- |
| Desistir | A gestão do link mostra "Desistir da reserva" (`.../cancelar`) só com a reserva `aguardando_pagamento`. A página de confirmação diz "Desistir desta reserva? O horário é liberado na hora. Se você já pagou, o valor volta." O `POST` é o de sempre (`cancelarPeloLink`, sem mudança). A corrida com o pagamento é decidida pela trava do agendamento: `cancelarPeloLink` trava com `FOR UPDATE OF a`, e `resolver` trava o mesmo agendamento antes de confirmar. Quem pegar a trava primeiro decide. A página `/pagamento/:referencia` não ganha o botão | Motivo: a trava já era a da B1, e o pedido do briefing é que a página de pagamento só sirva para pagar. Custo: quem quer desistir pela página de pagamento não tem o botão; a reserva feita pela secretária desiste pela conversa, como antes |
| Proposto e expirado | Proposto vira `cancelado` na hora, sem olhar a antecedência (a reserva ainda não tem horário pago a proteger). `GET .../cancelar` de reserva `expirado` (ou de outro estado que não seja ativo ou aguardando) responde 303 para a gestão | Motivo: só `aguardando_pagamento` abre a confirmação de desistir; o resto volta à gestão, que mostra o estado certo. Custo: nenhum |
| Página cancelada | `reservaDesfeita` é verdadeiro quando o agendamento está `cancelado`, tem cobrança na cadeia e nenhum pagamento confirmou. Sem cobrança, falso. Na gestão: desfeita sem devolução diz "Reserva cancelada. Se você chegou a pagar, o valor será devolvido."; desfeita com devolução diz "Reserva cancelada.", sem promessa; as outras, "Este agendamento foi cancelado.". O aviso de devolução continua acima, como já estava | Motivo: "será devolvido" ao lado de "foi devolvido" se contradizem. Atendimento pago que o dono cancelou não promete devolução, porque essa devolução o sistema ainda não faz (é da B3). Custo: nenhum para o cliente |
| Contagem do Início | `contarMarcacoesDoLinkHoje` não conta o `cancelado` com cobrança e sem pagamento `confirmou` (a mesma condição de `reservaDesfeita`). O cancelado que foi pago e depois cancelado pelo dono continua contando | Motivo: desistir antes de pagar não é marcação, e uma devolução também não a torna marcação. Custo: a desistência some do número de marcações do dia |
| Lista de devoluções | Uma consulta (`listar`), 100 devoluções mais antigas por `criado_em` (`haMais` se houver 101). Entram as `pendente` e `falhou` cujo pagamento não está `refunded` nem devolvido por inteiro. O atendimento mostrado é o atual da cadeia de remarcações. O nome é decifrado, e só o item que não abre vira "nome indisponível". Ordem das situações, pela primeira que casar: contestada (`charged_back` ou `in_mediation`); conta parada (`sem_acesso`, ou `problema = 'sem_acesso'`); conta desligada ou inexistente; falhou; em andamento | Motivo: com a conta parada e o pagamento contestado, "devolva direto no Mercado Pago" devolveria em dobro, então a contestação vem antes (diferença 1 do briefing). A conta parada usa `contaNaoDevolve`, a mesma condição que o laço usa para não reservar a devolução, para não divergir dele. Custo: uma contestada com conta parada aparece como contestada, sem o dado da conta |
| "Tentar de novo" | `reabrir` faz um `UPDATE` só de `falhou` para `pendente`, com `rodada + 1` e `proxima_em` agora; se a linha mudou, responde `reaberta`, e a fachada acorda o laço. Se não casou, lê o estado: `feita` vira `ja_feita`; qualquer outro vira `ja_em_andamento`. O clique duplo cai no segundo caso. A chave de idempotência é `<id>-<rodada>`. Com `rodada > 0`, o laço consulta o pagamento no MP antes de pedir. Só o dono: a rota usa a guarda do dono e a empresa da sessão, e outra empresa vê 404. O gatilho `app.devolucao_transicao` só deixa `falhou` para `pendente` com `rodada + 1` | Motivo: com a chave nova e sem a consulta, uma rodada poderia devolver em dobro se a anterior deu certo e a resposta se perdeu. Custo: uma consulta a mais ao MP por rodada |
| DF3: valor antes de confirmar (regra nova do Felipe, 28/12/2026) | Na página de confirmar (`/agendar/:codigo/marcar`), o serviço que cobra ao reservar mostra o valor: "Este serviço é pago ao reservar. Depois de confirmar, você tem 15 minutos para pagar R$ ... pelo Mercado Pago." Isso vale mesmo com os preços escondidos. A lista continua sem preço. A consulta é nova, `servicosPagosDoLink`; `servicosDoLink` não muda. Serviço que não cobra não mostra preço em lugar nenhum | Motivo: ninguém deve reservar um horário pago sem saber o preço. Descartado: mudar `servicosDoLink`, porque os testes da R12 conferem os campos exatos dela. Custo: a empresa que escolheu esconder preços mostra o valor de um serviço, a quem tiver o link |
| DF4: "Indisponível pela internet no momento" | Só quando não há conta ligada do ambiente deste servidor (a conta está parada, desligada ou ainda não foi ligada; `servicosPagosDoLink` lê `disponivel` pelo estado `ligada`). Nesse caso, o serviço que cobra sai da lista sem link, com a frase, sem preço; `?servico=` dele volta à lista; na página de confirmar, a recusa é neutra. Sem pagamento neste servidor, nada muda: o serviço aparece e se marca como hoje (decisão do autor do briefing, complemento B2). Com dados bons, o `POST` não é recusado antes de `marcarPeloLink`: ele recusa lá, com 409 neutro. Só o ramo de dado inválido recusa antes | Motivo: quem reservou antes de a conta parar repete o pedido e recebe 303 (teste F20d); uma recusa antes de `marcarPeloLink` tiraria esse caminho da reserva já feita. Remarcar não é afetado: um pago com conta parada remarca e leva ao link novo (F20e). Custo: quem olha o link fica sabendo que o serviço está fora, sem o motivo |
| Uma regra da situação | A situação da devolução sai de `situacaoDaDevolucao` para a agenda, a gestão e a página de pagamento do cliente, pelo mesmo resumo (`resumirSituacoes`: contestada, depois falhou, pendente e feita). A secretária lê a mesma situação (`db/cobrancas.ts`) e recebe contestada como `falhou`. A lista do dono usa `situacaoDaDevolucaoAberta`, que começa pelas mesmas condições de contestação e acrescenta a conta parada e a desligada | Motivo: a tabela de textos da secretária só tem três estados (pendente, feita e falhou), e a contestação não tem um texto ali. Custo: a secretária diz "Não conseguimos devolver o valor ainda: use chamar_dono" para um pagamento contestado, e o dono vê o caso certo na lista (ruling a) |
| Contestação vista pelo laço | O laço grava `charged_back` no pagamento, na mesma transação em que registra a falha `contestado` (o pagamento é travado antes da devolução, com a ordem de todas as travas). A devolução fica `pendente` ou `falhou` com `erro = 'contestado'`, mas quem diz que a contestação continua é o pagamento. Enquanto a devolução está `pendente`, o laço segue consultando o MP: se ele voltar a `approved`, a tentativa seguinte devolve sozinha; na `falhou`, o botão volta com o `approved`. As leituras deixam de tratar `erro = 'contestado'` como contestação: `situacaoDaDevolucao` e `situacaoDaDevolucaoAberta` olham só a situação do pagamento. A secretária segue lendo `falhou` | Motivo: o laço descobre a contestação na consulta prévia, e o pagamento só muda depois. Com o `erro` só, a contestação se perdia quando a tentativa seguinte falhava por outro motivo (achados 1 e 2 da revisão 2): a devolução ficava `falhou` com o botão, e o dono era convidado a devolver de novo. Confirmado por um Fable consultor em 28/12/2026. Muda a tabela do §11.3 do plano. Custo: o laço passa a escrever a situação do pagamento (antes só escrevia o `erro`); se o aviso `approved` se perder, a devolução `falhou` fica contestada, sem botão, com a dívida ainda de pé. Só um aviso ou a conferência do pagamento limpa a contestação: a consulta do próprio laço não limpa, e religar a conta só resolve se a devolução sair |
| Conta parada na agenda | A devolução `pendente` com conta que não devolve (`contaNaoDevolve`: sem linha, desligada, sem acesso, ou problema `sem_acesso`) diz "Devolução parada" no selo e "Parada: R$ ... Motivo: ... A conta do Mercado Pago que recebeu este pagamento está sem acesso ou desligada." na linha, com o atalho de sempre. A situação continua `devolucao_pendente`, na mesma cor. A conta vem da mesma consulta do pagamento (`LEFT JOIN` em `mp_conexoes` por `conexao_id`) | Motivo: "Em andamento" diz que a devolução sai sozinha, e não sai com a conta parada. O mesmo valor de conta que a lista e o laço usam. Custo: é texto da PR E trocado nesse caso (ruling h) |
| "Não pago a tempo" | Reserva `expirado` com pagamento que confirmou mostra o selo "Não pago a tempo", na mesma classe. Sem pagamento, continua "Não pago". O pagamento que chega depois do prazo, com o horário livre, é confirmado pelo `resolver`, e só vira devolução `horario_ocupado` se o horário estiver ocupado | Motivo: "Não pago" ao lado de "Valor devolvido" se contradiz (pendência da PR E). Custo: o texto novo vai ao Felipe (ruling b) |

**Rulings, a informar ao Felipe** (decisão, motivo e custo se eu estiver errado):

| Decisão | Motivo e custo se eu estiver errado |
| --- | --- |
| (a) A contestação vem antes da conta parada na lista. Muda a tabela do §11.3 do plano; confirmado por um Fable consultor em 28/12/2026 | Motivo: com as duas, a frase "devolva direto no Mercado Pago" devolveria em dobro. Custo: a lista não mostra a conta parada de uma devolução contestada; a mudança é só a ordem em `src/dominio/devolucao-aberta.ts` |
| (b) Textos novos ao cliente e ao dono no caso contestado, e o selo "Não pago a tempo". Cliente, na gestão e na página de pagamento: "Este pagamento foi contestado no cartão. O Mercado Pago está tratando do valor." Dono, na lista: "O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora. Tentar de novo não resolve." **Escolhidos por recomendação, sem aprovação do Felipe; ele pode reverter** | Motivo: o cliente não tinha texto para a devolução contestada (pendência da PR E), e o texto diz só o que o Mercado Pago está fazendo. Custo: se o Felipe preferir outra frase, a troca é nos textos de `src/web/textos-devolucao.ts` e `src/web/devolucoes-da-tela.ts`, com os testes de `test/devolucao-cliente.test.ts` |
| (c) A promessa de devolução some quando já há devolução na página cancelada. **Decisão técnica do autor do briefing, a informar ao Felipe.** | Motivo: "será devolvido" e "foi devolvido" ao mesmo tempo se contradizem. Custo: nenhum que eu veja |
| (d) Servidor sem pagamento: o link fica como antes (sem "Indisponível", sem o valor extra da confirmação e sem a frase dos 15 minutos). **Decisão técnica do autor do briefing, a informar ao Felipe.** | Motivo: sem pagamento neste servidor, não há conta para dizer "parada". Custo: nesse servidor o cliente ainda escolhe um serviço pago sem ver o valor antes de confirmar; a DF3 não vale ali |
| (e) `servicosPagosDoLink` é função separada; `servicosDoLink` não muda. **Decisão técnica do autor do briefing, a informar ao Felipe.** | Motivo: os testes da R12 conferem os campos exatos de `servicosDoLink`. Custo: duas consultas parecidas para manter |
| (f) Abertura da lista: "Devoluções que o sistema ainda não concluiu." (antes, "Valores que ainda não voltaram para o cliente.") **Escolhido por recomendação, sem aprovação do Felipe** | Motivo: a frase antiga era falsa para a contestada, que já teve o dinheiro de volta no cartão (achado 6 da revisão 1). Custo: se o Felipe preferir outra, a troca é a frase em `src/web/devolucoes-da-tela.ts` |
| (g) Nas três frases de conta parada ou desligada: "Se você já devolveu por lá, não precisa fazer mais nada." **Escolhido por recomendação, sem aprovação do Felipe** | Motivo: quem devolveu pelo Mercado Pago com a conta parada lia a mesma ordem, porque o sistema só descobre que o dinheiro voltou quando a conta religa (achado 7). Custo: se o dono devolveu por fora e a conta segue parada, a lista continua mostrando a devolução, que o sistema não sabe fechar |
| (h) Selo "Devolução parada" e linha "Parada: ..." na agenda, no lugar de "Devolução em andamento" e "Em andamento:", quando a conta que recebeu o pagamento não devolve. **Escolhido por recomendação, sem aprovação do Felipe** | Motivo: a PR E dizia "em andamento" para uma devolução que não sai sozinha (achado 2). Custo: é troca de texto da PR E, só nesse caso; "Devolução em andamento" segue para conta ligada |
| (i) Parcial: "R$ 30,00 já foram devolvidos. Faltam R$ 50,00." e o botão "Tentar de novo" com `aria-label` com o que falta (sem parcial, o valor todo). Link "Ver o atendimento" com `aria-label` com o nome, o dia e a hora. **Escolhido por recomendação, sem aprovação do Felipe** | Motivo: o dono precisa saber quanto falta (quem lê a lista é o dono); quem usa leitor de tela ouve o valor certo no botão e a pessoa do atendimento em cada link. Custo: textos e `aria-label` a mais |
| (j) Aviso de "Tentar de novo" quando a devolução já está em andamento: "Esta devolução já foi pedida. Veja a situação na lista." (antes, "Esta devolução já está em andamento.") **Escolhido por recomendação, sem aprovação do Felipe** | Motivo: "já está em andamento" repetia o que a linha da conta parada desmentia (achado 2, S10). Custo: troca de um texto da própria PR F |
| (k) Desistir de reserva já vencida responde "já foi cancelado ou remarcado", como antes (texto fixado pelo F7). A sugestão da revisão, "Esta reserva não está mais aberta.", não foi aplicada. **Decisão técnica do autor do briefing, a informar ao Felipe.** | Motivo: o texto mudaria um teste de outra fatia sem pedido do Felipe, e a frase atual não está errada, só é vaga. Custo: uma pessoa que tenta desistir de reserva vencida lê uma frase vaga. Fica como pendência |
| (l) A primeira tentativa consulta o pagamento antes quando ele já não está `approved` (contestado, devolvido ou em mediação, por aviso ou pela conferência). **Decisão técnica do autor do briefing, a informar ao Felipe.** | Motivo: a tela diz para não devolver por fora, e o sistema pedia a devolução de um pagamento que o cartão já tinha recebido de volta pelo banco (achado 2 da revisão 3); com `refunded` (devolvido à mão) ou `in_mediation`, o mesmo risco de devolver em dobro ou por cima da contestação. Custo: uma consulta a mais nesse caso. O defeito vinha da B1, não desta PR |

**Pendências:**
- O laço só trata `charged_back` como contestado, não `in_mediation` (`src/pagamento/devolucao.ts`, por volta da linha 93). Com `in_mediation` no banco, o laço ainda tenta devolver; a lista e a agenda já mostram como contestada.
- Devolução `falhou` que o MP já devolveu continua `falhou` no banco e some da lista (a lista não mostra o que já voltou). `apagarChave` (`src/db/mp-conexoes.ts`, linhas 1362 a 1378) não olha se o MP já devolveu: qualquer devolução `pendente` ou `falhou` adia a chave 24 h. Lido no código, não medido: a conta fica com a chave presa enquanto a linha estiver `falhou`, e nada da PR F a troca de estado. Decidir com o Felipe se a lista mostra essas linhas ou se a chave se solta quando o pagamento já voltou.
- `resumirDevolucao` (`src/dominio/pagamento.ts`) ficou sem uso fora dos testes (`test/reserva-situacao.test.ts`). Pode sair numa limpeza.
- Medir na B2b a nova rodada depois de `em_andamento` (chave nova e consulta prévia).
- **Com o Felipe:** se o preço muda entre a página de confirmar e o clique, o POST reserva pelo preço novo (teste do achado 8 da revisão 1: a página disse R$ 80,00 e a reserva saiu por R$ 90,00). Com os preços escondidos, a gestão não mostra o valor; o cliente só o vê no Mercado Pago. Vale o preço novo, ou recusar se o valor visto mudou? É mudança da DF3.
- Devolução feita à mão no Mercado Pago com o pagamento ainda `approved` no banco: a primeira tentativa de uma devolução nunca tentada (`rodada` 0) pede sem consultar antes, e o Mercado Pago recusa o pedido (sonda S3 da revisão 1). A tentativa seguinte consulta e fecha como `feita`. A proteção ali é a recusa do Mercado Pago, não a consulta. Medir no Mercado Pago real na B2b, ou consultar sempre antes de `reservar`.
- Desistir de reserva já vencida responde "já foi cancelado ou remarcado" (F7), e a reserva venceu. Trocar para "Esta reserva não está mais aberta." (ver ruling k).
- A agenda por mensagem mostrar quem pagou é da PR G.
- Se o aviso `approved` da contestação encerrada se perder, a devolução `falhou` com `erro = 'contestado'` fica contestada, sem botão, com a dívida ainda de pé. Só um aviso ou a conferência do pagamento limpa a contestação; a consulta do próprio laço não limpa, e religar a conta só resolve se a devolução sair (correção 2, pendência 1).
- **B2b:** medir se o fim da contestação gera aviso do tipo `payment` (`src/web/rotas/aviso-mercado-pago.ts` ignora os outros tipos) e se o MP recusa devolver pagamento contestado.
- Um `approved` atrasado desfaz o `charged_back` até a próxima consulta (`gravarPagamento`; já era assim): medir na B2b a ordem dos avisos (correção 2, pendência 2).

### B2a, PR G: Modo Dono (29/12/2026)

A PR G faz o Modo Dono dizer quem pagou pelo Mercado Pago (a agenda por mensagem, `ver_agenda` e os `proximos` do `resumo_do_dia`) e avisar, no resumo do "sim", que mudar a forma de um preço que cobra ao reservar desliga a cobrança. O selo sai de `seloDoPagamento` (`src/dominio/pagamento.ts`), a marca do item de agenda, de `marcasDoPagamento` (`src/db/modo-dono-acoes.ts`); o aviso, de `montarPreco` (`src/modo-dono/mudancas-conversa.ts`); a regra "cobra ao reservar", de `podeCobrarAoReservar` (`src/dominio/orcamentos.ts`); a conferência do "sim", de `conferirEGravar` (`src/db/mudancas-config.ts`). Os roteiros 39 e 40 da suíte são de `suite/dono/roteiros/pagamento.ts`.

| Tema | Decisão | Motivo, alternativa descartada e custo se eu estiver errado | Quem decidiu |
| --- | --- | --- | --- |
| `pago` e `pagamento` separados | `pago: true` só no atendimento com "Pago pelo Mercado Pago". Nas outras situações com selo (contestado, pago e devolvido, devolvido em parte, aguardando pagamento, devolução em andamento etc.), `pagamento` com o texto do selo. Sem cobrança, nenhum dos dois. Valor, número do pagamento e motivo da devolução não saem pela agenda (R19) | Motivo: sem isso o dono cobraria de novo quem contestou ou teve devolução parcial (ruling do §17). Descartado: só `pago`, como dizem o §9 e o §10 do plano. Custo se eu estiver errado: o dono vê o texto do selo no lugar de um campo `pago` que ele já conhece | Opus autor, com um Fable consultor (diferença 1, 29/12/2026) |
| `proximos` do `resumo_do_dia` | Os `proximos` passam pela mesma tradução (`saidaDoItemDeAgenda`) que `ver_agenda` | Motivo: sai da mesma leitura; sem isso a chave `aguardandoPagamento` ia sem tradução no resumo. Descartado: mudar só `ver_agenda`. Custo: nenhum | Opus autor, com um Fable consultor (diferença 2) |
| "Corte agora é 0" | Zero por mensagem segue recusado (`preco_zero`), sem ação e com a cobrança como estava. Só "a partir de" e "sob orçamento" desligam a cobrança | Motivo: o código já recusa preço zero (`preco_zero`) antes de chegar ao desligamento, e o briefing manda seguir o código onde ele contradiz o exemplo G2 do plano. Descartado: fazer o zero desligar a cobrança, o que mexeria na recusa que já existe. Custo se eu estiver errado: o dono que quer tirar o preço por zero recebe a recusa e pede outra forma | Opus autor, com um Fable consultor (diferença 3) |
| Aviso no resumo do "sim" | Quando o "sim" desliga a cobrança de algum serviço, o resumo leva a frase "Corte deixa de cobrar ao reservar e passa a ser pago no local, porque só serviço de preço fixo cobra ao reservar." (no plural, "deixam... passam... pagos"), depois do aviso de D45 e antes do fecho. A lista desses serviços vai na ação como `cobrancasAvisadas`, só quando há aviso | Motivo: o plano §9 manda o resumo avisar (PR G). Alternativa: o texto da frase é escolha desta PR, não do plano. Custo: o texto pode ser trocado em `montarPreco` | Plano aprovado (§9) para o aviso; o texto, Opus autor, com um Fable consultor |
| Um só lugar para "cobra ao reservar" | `podeCobrarAoReservar(tipo, precoCentavos)`: fixo e acima de zero. O aviso e o desligamento usam a mesma função | Motivo: duas contas separadas podiam divergir e avisar uma coisa e desligar outra. Descartado: repetir a condição nos dois lugares. Custo: nenhum | Opus autor, com um Fable consultor |
| Conferência na hora do "sim" | O "sim" confere que os serviços que a mudança desligaria agora são os que o resumo avisou (`cobrancasAvisadas`). Se a cobrança foi ligada depois do resumo, o "sim" é recusado com `ja_alterado`, nada grava e a ação não muda | Motivo: a cobrança pode ser ligada no painel entre o resumo e o "sim" (R17); desligar sem avisar fere o §9. Descartado: desligar mesmo assim. Custo: o dono confirma de novo, e o segundo resumo já sai com o aviso | Felipe, por cartão em 29/12/2026 ("recusa do 'sim' quando a cobrança foi ligada depois do resumo") |
| Ação antiga, sem a lista | Uma ação de mudança de preço guardada antes desta PR não tem `cobrancasAvisadas`. Conta como nada avisado: se a cobrança estiver ligada no "sim", dá `ja_alterado` | Motivo: falha fechada, a mesma recusa do item acima. Descartado: aceitar a ação antiga sem conferir, que desligaria sem aviso. Custo: uma ação antiga aberta na hora da troca precisa ser refeita | Opus autor, com um Fable consultor (a mesma recusa que o cartão aprovou) |
| Autorização de escopo | Três arquivos fora da lista do plano (`src/modo-dono/mudancas-conversa.ts`, `src/db/mudancas-config.ts`, `src/dominio/orcamentos.ts`) e a contagem de roteiros da suíte de 38 para 40 | Motivo: o aviso e a conferência não cabem nos arquivos do plano. Custo: nenhum além do escopo dito | Felipe, por cartão em 29/12/2026 |
| Recebido no Financeiro | A agenda por mensagem não lê o "Recebido" do Financeiro (lançamento com `agendamento_id`). A descrição de `ver_agenda` diz isso ao modelo: sem campos de pagamento, não houve pagamento pelo Mercado Pago, o que foi recebido no local fica em Financeiro, e não se diz que o cliente não pagou | Motivo: R19 (o financeiro é do painel); sem o aviso, o modelo diria ao dono que um cliente que pagou no balcão não pagou. Descartado: "não há pagamento registrado no sistema", que é falso para o "Recebido". Custo: a agenda por mensagem não mostra o pagamento do balcão; o dono confere no Financeiro | Opus revisor e Opus autor, na revisão 1 (29/12/2026) |

**Pendências:**
- O aviso não diz que quem já tem reserva esperando o pagamento continua pagando pelo Mercado Pago (medido na revisão 1, sonda S4); a agenda mostra o certo. Texto possível: "Quem já reservou continua pagando pelo Mercado Pago." A troca é da coordenação.
- O "Desfazer" do painel pode desligar uma cobrança ligada depois da mudança, sem avisar; já era assim antes desta PR (sonda S7). Fora desta PR.
- A suíte real (39 e 40, com o modelo da API) não rodou aqui: a coordenação roda.

## 27. Decisões da fatia 2.1c-2 (entrevista guiada e ligar a secretária, 22/12/2026)

O plano com as 7 recomendações foi aprovado pelo Felipe por cartão em 22/12/2026 ("Aprovar tudo e começar a A já"). Abaixo, o que vale para a PR A (ligar e desligar).

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Quem já usava | Empresa que já tinha nome de atendente nasce ligada; as outras, desligadas | Não calar quem já atendia |
| Mínimo (R20) | Nome da atendente, um serviço ativo, um horário e um profissional ativo que faça um serviço ativo. A definição mora só em `app.minimo_da_secretaria()` | Sem um dos quatro ela não tem o que marcar |
| Ligada e parada | Faltando um item depois de ligada, ela para de responder e o painel diz o que falta. A trava do banco vale só ao ligar; por isso a conferência é feita a cada mensagem | Desativar o único serviço não muda `ligada` |
| Simulador | Continua funcionando com a secretária desligada, com uma faixa de aviso | É ali que o dono testa antes de ligar |
| Mensagem com ela desligada | Não é gravada nem respondida depois. Descartado: guardar e responder ao ligar | O cliente receberia resposta horas depois; o dono vê a conversa no próprio WhatsApp |
| Desligada no meio da resposta | Para na hora: não chama o modelo, não grava, não entrega. Exceção: se naquele turno um horário já foi marcado, remarcado ou cancelado, ou um orçamento foi aceito, a resposta sai | Sem a exceção, o cliente teria um compromisso sem saber |
| Falha ao ler a situação | É erro, não é "desligada": a mensagem segue pendente | Uma queda passageira do banco não pode descartar mensagem (R6) |
| E-mail ao ligar | Um por dono, só na primeira ligação, com os preços daquele instante. Usa a mesma trava das mudanças por mensagem | Sem a trava, um preço confirmado no mesmo segundo ficaria fora dos dois e-mails |

Rulings do diretor na PR A, a informar ao Felipe:

| Decisão | Motivo e custo se eu estiver errado |
| --- | --- |
| O e-mail mostra também o desconto próprio de cada serviço, além do geral | Só o geral (0 %) esconderia um serviço com 20 %. Custo: uma linha mais longa |
| Sem o mínimo, a tela não mostra o botão "Ligar", só o que falta | Botão que sempre dá erro não ajuda. Custo: nenhum conhecido |
| Orçamento aceito no turno entra na exceção da resposta que ainda sai (o plano só citava horário) | É um compromisso de preço, igual ao horário. Custo: uma mensagem depois de desligar |
| Ao ligar, mensagem de cliente que sobrou pendente por erro é dada como tratada, sem resposta; conversa que espera o dono fica como está | A tela promete que o que ficou para trás não é respondido depois. Limite conhecido: secretária parada por falta de um item volta sem passar por "ligar", e uma pendente que sobrou de erro ainda pode ser respondida |
| Mensagem que saiu da fila sem resposta ganha no histórico do modelo um texto neutro logo depois dela | Sem ele, o modelo veria a antiga e a nova como duas perguntas em aberto e responderia as duas. Limites: não foi medido se o modelo real obedece; e o texto não entra se a mensagem nova chegar no meio de um turno que atravessou o desligar e ligar e depois caiu |
| Desligar e ligar enquanto o modelo pensa: a resposta em curso sai, e a mensagem que chegou nesse intervalo é dada como tratada | Mesma regra do que fica para trás. Custo: o cliente precisa escrever de novo |
| A tela e o e-mail dizem que ela responde "assim que o WhatsApp estiver conectado" | Até a 1.4 não há WhatsApp ligado ao sistema. Custo: trocar o texto na 1.4 |

### PR B (banco da entrevista, 23/12/2026)

Rulings do diretor, a informar ao Felipe:

| Decisão | Motivo e custo se eu estiver errado |
| --- | --- |
| O diretor foi o Opus 5.6, não o Fable | Era o modelo da sessão. Programador (Haiku) e revisor (Opus) seguiram a regra |
| O assunto "contato" também fica resolvido quando o dono informa o endereço | O endereço é gravado por outro tipo de mudança (`mudar_atendimento`); como estava no plano, a pergunta se repetiria. Custo: nenhum conhecido |
| Coluna `aviso_na_ligacao`, que não estava no plano | O histórico precisa dizer que o e-mail daquela mudança sai ao ligar. Custo: uma coluna |
| O e-mail da primeira ligação ganhou o valor acima do qual o dono decide e a marca "pago na reserva" | O e-mail da mudança é adiado para ele; sem isso, essas duas nunca chegariam. Custo: uma linha a mais |
| Quem já ligou a secretária uma vez não recebe oferta de ligar na entrevista | Se está desligada, foi escolha do dono. Custo: ele liga no painel ou pedindo |
| `ligar_secretaria` não aceita "pode ligar" como "sim" (**mudou na PR C**) | O mesmo tipo serve para desligar, e "pode ligar" num resumo de desligar seria um "sim" errado. Custo: o dono responde "sim" |
| Por mensagem, ninguém fica sem nenhum serviço | Profissional sem serviço some da agenda sem aviso. Custo: tirar o último serviço só no painel |
| Mudança gravada por versão mais nova aparece como "Mudança de uma versão mais nova do sistema.", sem desfazer | Desfazer sem entender poderia gravar errado. Custo: esperar a atualização |
| Na pergunta 7, a sugestão "Costumam ser: ..." continua como no texto aprovado | Vem depois da pergunta do desconto e pode soar estranha. O Felipe pode corrigir o texto na PR C |

### PR C (conversa, 23/12/2026)

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Quem conduz | O sistema, não o modelo: a próxima pergunta sai do cadastro real. O modelo só interpreta a resposta | Queda, painel aberto ao lado ou outro dono não tiram a conversa do lugar |
| Quando vale | "Conduzindo": entrevista em andamento e sem teto. "Preparação": conduzindo e a secretária nunca foi ligada; só nela existem `preparar_servicos_iniciais` e `preparar_semana` | Com a empresa funcionando, "sábado fecho às 14h" pode ser só este sábado |
| Janela do preço (R18) | Só em `preparar_servicos_iniciais`: mensagens do dono desde a última ação confirmada, no máximo 10 | "Corte 50" e, depois, "40 minutos" é uma resposta só. O resumo mostra o preço e nada grava sem o "sim" |
| Teto | R$ 3,00 por empresa (`SECRETARIA_ENTREVISTA_TETO_CENTAVOS`), fora do teto e do alerta comuns da conversa | A entrevista não pode gastar o teto do uso normal, nem o contrário |

Rulings do diretor, a informar ao Felipe:

| Decisão | Motivo e custo se eu estiver errado |
| --- | --- |
| O diretor foi o Opus 5.6, não o Fable | Era o modelo da sessão. Programador (Haiku) e revisor (Opus) seguiram a regra |
| "pode ligar" vale como "sim" num resumo de ligar, e "pode desligar" num de desligar. "liga" solto não vale | Agora o sistema lê a direção do resumo. "liga" é o próprio pedido: um toque duplo confirmaria sem ler. Custo: o dono responde "sim" |
| "não" ou "pular" até 3 s depois da oferta de ligar não recusa: o resumo sai de novo | Um toque duplo em "pular" encerrava a entrevista com a secretária desligada, sem o dono ver a oferta. Custo: quem recusa muito rápido responde de novo |
| Resolve o assunto **perguntado**, não o próximo da lista; mudança que falha também segue para a próxima pergunta | Assunto que o dono não viu não pode ser pulado |
| Na página, o assunto opcional aparece como "visto", não "pulado" | O banco não separa respondido de pulado |
| "Não" a um ligar pedido pelo dono conta como a primeira oferta | Sem isso a mesma oferta voltava na hora |
| Pedido igual na mesma resposta do modelo é feito uma vez só; pedido da fila que já está gravado gera "O outro pedido já estava como você queria." | O modelo real repete pedidos, e o dono lia que algo tinha ficado sem fazer |
| Tempo separado por espaço ("1h 45") só vale junto com "min" ou "m" depois | "corte 1h 45" pode ser 45 reais. Só afeta a marca "(sugestão)" |
| Os resumos novos têm uma linha por item, terminada em ponto | O histórico e o e-mail juntam as linhas |
| No WhatsApp, a abertura diz "Esta conversa aparece também no celular da empresa." | O plano pedia o aviso, sem o texto |
| A pergunta 7 continua com "Costumam ser: ..." depois do desconto | É o texto aprovado; pode soar estranho. O Felipe pode corrigir |

## 28. Decisões da fatia 2.1c-3, PR A: banco de "responda assim sempre" (23/12/2026)

O Felipe aprovou o plano técnico por cartão em 23/12/2026. Todas as linhas da tabela estão no plano, então a decisão é dele. As escolhas que o diretor fez sem ele estão na lista de Rulings, depois da tabela. A PR A é só banco e regras: nada chega ao cliente nem ao painel nesta etapa.

| Tema | Decisão | Motivo | Alternativa descartada |
| --- | --- | --- | --- |
| Lista de respostas | Tabela própria, `respostas_guardadas`, com pergunta e texto em claro, como `secretaria_config.informacoes_negocio` | O texto vai a todo cliente, como as informações do negócio | `avisos_dono`: dois registros da mesma pendência podem discordar, e o painel conta as perguntas lendo só uma tabela |
| Perguntas do cliente | Tabela própria, `perguntas_ao_dono`, com a pergunta cifrada (`CampoCifrado`, `perguntas_ao_dono.pergunta`) | A pergunta vem do cliente e é dado pessoal | Pergunta em claro, como a resposta |
| Teto de 4.000 letras | Contado no banco (`app.tamanho_das_respostas()`, gatilho `respostas_guardadas_teto`), no formato de `formatarRespostas`, em pontos de código | O banco vale para qualquer gravação, não só para a que passa pelo TypeScript; um teste compara os dois com emoji | Contar só no TypeScript: quem gravasse direto no banco passaria do teto |
| Nada se apaga | Sem `DELETE` para o app. Resposta desligada fica com `ativa = false` e pode ser reativada, se couber no teto | R10 (nada apagado) e desfazer sem perda | Apagar a linha |
| Resumo do histórico | `executarGuardarResposta` escreve um resumo próprio ("Guardei a resposta para ..."), sem a pergunta original do cliente | LGPD: `mudancas_config.resumo` fica em claro e é permanente | Copiar o resumo da conversa, que traz a pergunta original |
| O dono confirma o que leu | `prepararGuardarResposta` monta o texto ao cliente (`textoParaCliente`). A pergunta guardada e o texto têm de estar no resumo sempre; com envio, também o texto ao cliente. Senão, `dado_invalido` | R17: o dono lê o que será enviado e guardado, inclusive sem envio (achado 4 da revisão 1). A pergunta do cliente é dado, nunca instrução | Aceitar o texto que o modelo escreve no resumo; exigir o texto ao cliente só com envio (a pergunta guardada ficava de fora) |
| "Só desta vez" | `alvo_id` da ação é o id da pergunta, e não o da mudança. `opcao_invalida` não consome a ação | Depois de uma queda, a releitura acha a pergunta e diz se a mensagem saiu | `alvo_id` nulo: a releitura não acharia o que foi feito |
| Ordem das travas | 7306, `respostas_guardadas`, `perguntas_ao_dono` (`FOR UPDATE`), 7302 | D14, com as tabelas novas no fim. Com a 7302 antes da pergunta, o teste determinístico `RE-29` dá `40P01` | Ordem livre: duas decisões podem se esperar para sempre |
| Limite de 3 perguntas por telefone | Trava própria, 7307 (`perguntas:<empresa>:<telefone>`), tomada só em `criarPergunta`, depois da trava da vez | A conversa muda a cada 24 horas; contar por conversa deixaria uma pessoa encher a lista do dono | Contar por conversa |
| Frase do "outro pedido" (acerto 5) | O resultado `nada_muda` leva a frase do próprio item (`fraseNadaMuda`); a fila junta uma frase por pedido já feito, sem repetir a mesma | O dono precisa saber qual pedido ficou sem efeito | Só a frase genérica `TEXTO_PEDIDO_JA_FEITO`, que fica de reserva |
| Pergunta 7 (acerto 6) | Texto novo em salão e oficina. `blocoPerguntado` reconhece também o texto antigo | Entrevista parada na pergunta antiga continua sabendo o que foi perguntado | Trocar só o texto: essas entrevistas deixariam de reconhecer a pergunta |

Rulings do diretor, a informar ao Felipe (decisão, motivo e custo se eu estiver errado):

- Ruling: o diretor desta PR rodou em Opus 5.6, não em Fable — era o modelo da sessão, e o plano registra isso — custo se eu estiver errado: a regra da casa (Fable médio) não foi seguida nesta PR; a correção é só de registro, sem efeito no código.
- Ruling: `temContato` recusa 8 ou mais algarismos, e não de 8 a 14 como dizia o plano; data com ano ("24/12/2026") cai nele — uma sequência longa de algarismos é contato, e um teto de 14 deixaria passar um número maior — custo se eu estiver errado: um número com 15 ou mais dígitos é recusado (seguro, mas fora do plano), e uma resposta com data com ano precisa escrever a data de outro jeito.
- Ruling: trocar uma resposta desativada é recusado como `ja_alterado` — trocar sem que ela valha faria o dono achar que ela vale — custo se eu estiver errado: o dono reativa antes de trocar, e a reativação passa pelo teto.
- Ruling: perguntas dispensadas são avisadas por telefone, não por conversa — `novidadesDeRespostas` lê as dispensadas do telefone, de qualquer conversa dele, porque a conversa muda a cada 24 horas — custo se eu estiver errado: o aviso pode chegar numa conversa que não fez a pergunta.
- Ruling: os motivos de preparo reutilizam `alvo_nao_encontrado` e `alvo_ja_decidido`, e não ganham motivos novos — o mapa `RECUSAS` de `src/modo-dono/ferramentas-dono.ts` é exaustivo e não estava na lista de arquivos desta etapa — custo se eu estiver errado: a PR C precisa mexer em `RECUSAS` para dar textos próprios.
- Ruling: emoji conta como uma letra nas respostas (`lerTextoPorLetras` e `conferirResposta`); o resto do sistema continua contando UTF-16 — o banco conta pontos de código, e a secretária não pode aceitar o que o banco recusa — custo se eu estiver errado: `lerTextoObrigatorio` (`src/dominio/agenda.ts`) continua recusando, num campo de 200 letras, a partir de 101 emojis.
- Ruling: a pergunta tem limite de 600 bytes UTF-8 além das 200 letras (conferido em `criarPergunta`) — o banco guarda a pergunta cifrada em até 633 bytes — custo se eu estiver errado: 151 emojis já são recusados, antes de chegar a 200 letras.
- Ruling: `percentual` conta como preço na conferência (`MOTIVOS_DE_PRECO`, em `src/modo-dono/conferir-resposta.ts`) — a frase fala de preço, e um desconto em número é preço escrito de outro jeito — custo se eu estiver errado: uma porcentagem que não seja preço sai com a frase de preço, em vez da de texto recusado.
- Ruling: o INSERT de resposta zera `alterada_por` e `alterada_em` em vez de recusar quando vêm preenchidos (gatilho `respostas_guardadas_valida`) — o briefing diz que ficam nulos na criação — custo se eu estiver errado: trocar por `RAISE` são duas linhas no gatilho.
- Ruling: o texto da R8 em `premissas.md` e a frase do "grátis" ficam para a PR B, quando o comportamento passa a existir — custo se eu estiver errado: nesta PR, `premissas.md` ainda não traz a regra nova.
- Ruling: `laco-dono.ts` ainda não passa "só desta vez" nem trata `opcao_invalida`; isso é da PR C — custo se eu estiver errado: até a PR C, o laço não manda a opção ao executor, e `opcao_invalida` cai no tratamento de "sim" sem o typecheck acusar, porque o laço não tem `switch` exaustivo.
- Ruling: a conferência de preço na resposta — se a pergunta do cliente (sempre) ou a guardada fala de preço, o texto passa pela guarda com "custa " antes de cada número, e "30" como resposta de "Quanto custa o corte infantil?" é `valor`; a pergunta original é obrigatória, porque a mensagem a cita também em "só desta vez". Motivo: a resposta que é só o número ganha o preço da pergunta; a guarda de saída só o barraria depois, na frase montada, quando a conversa já estaria calada para o próximo cliente (achado 2 da revisão 1). Não está no plano: veio da revisão e do briefing da correção, e por isso é decisão do diretor, a informar ao Felipe. Alternativa descartada: conferir só a frase montada (`textoParaCliente`), que passa, porque as aspas e o "?" quebram o contexto de preço. Custo se eu estiver errado: um número que não é preço, numa pergunta de preço, é recusado e o dono escreve de outro jeito. Ficam de fora: por extenso, só "dez" em diante ("cinco" e "um" a "nove" passam); pergunta de preço com número sem unidade e sem ser preço é recusada ("Quanto custa o estacionamento?" com "Das 8 às 18"; "Criança tem valor diferente?" com "De 0 a 12 anos é infantil"; "Qual o valor?" com "Rua das Flores, 200"); "Quanto de óleo vai?" com "4 litros" também. Correção 3 (23/12/2026, achado 2 da revisão 3): número com ponto e duas casas ("30.00", "30.50") vira "30,00" antes da leitura de preço, e "30.00" ou "30.50" como resposta de "Quanto custa o corte?" é `valor`. Não viram preço o horário ("8.30h", "2.30 minutos", "das 8.30", "Abrimos às 8.30") nem a data com dia até 31 e mês de 01 a 12 ("Até 15.12"; "Até 15.12.2026" segue `contato`). Motivo: o ponto deixava "30.00" passar na conferência e na guarda de saída, que também aceita "custa 30.00" sem preço na tabela (`fatos-da-base.md`, 23/12/2026). Custo se eu estiver errado: "30.05" e "30.10" passam como data, como antes desta correção, e são o limite conhecido da regra; "entre 8.30 e 9.45" com "Quanto custa?" é recusado como valor; "Das 30.00" e "Às 30.00 no pix" com "Quanto custa?" passam, porque o artigo de horário vem antes. Recusas medidas em respostas comuns, que o dono vai ver: "Até quando posso pagar?" com "Todo dia 10"; "Qual o vencimento da mensalidade?" com "Dia 10"; "O orçamento vale por quantos dias?" com "De 10 a 15 dias". Passam, por limite aceito: "30/40" e "R30" como resposta de "Quanto custa o corte?".
- Ruling: o "quanto" de tempo não conta como preço, e as palavras de preço ganham "qto", "qnto", "cobrar", "cobranca", "custar", "mensalidade", "anuidade", "tarifa" e "desconto" — `QUANTO_DE_TEMPO` tira de `falaDePreco` "quanto tempo", "quanto dura(m)", "quanto demora(m)" e "de quanto em quanto tempo", e o resto da pergunta continua contando ("Quanto tempo leva e quanto custa?" com "30" é `valor`). Motivo: a regra recusava "De 30 a 40 minutos" para "Quanto tempo leva?" (achados 1 e 2 da revisão 2). Correção seguinte, a pedido da coordenação: "qnt", "pagar", "diaria" (com "diária") e "orcamento" (com "orçamento") entram na lista; "Qnt fica?" com "30", "Tem que pagar pra remarcar?" com "Sim, 20", "Qual a diária?" com "150" e "Faz orçamento?" com "30" passam a ser `valor`. Custo se eu estiver errado: nenhuma lista cobre tudo. Continuam passando "O corte é caro?" com "Não, 30" ("caro" não está na lista) e número por extenso de "um" a "nove" ("cinco" como resposta de "Quanto custa o corte?" passa; "dez" já é barrado). Uma pergunta de preço sem nenhuma palavra da lista não é conferida. Correção 3 (23/12/2026, achado 1 da revisão 3): as abreviações também são tempo ("Qto tempo leva?", "Qnt tempo dura?", "Qnto demora?", "De qto em qto tempo"), e "Quanto  tempo" com dois espaços também; "Qto tempo leva?" com "De 30 a 40 minutos" passa, e "Qto tempo leva e qto custa?" com "30" é `valor`. Motivo: "qto" e "qnto" entraram na lista de preço sem entrar no recorte de tempo, e a pergunta de tempo passou a ser recusada.

## 29. Decisões da fatia 2.1c-3, PR B: a secretária pergunta ao dono e aprende (23/12/2026)

O Felipe aprovou o plano técnico por cartão em 23/12/2026. As linhas da tabela estão no plano (`responda-assim-sempre-plano-tecnico.md`, seções 4.1 a 4.5). As escolhas que o diretor fez sem ele estão na lista de Rulings, depois da tabela. A PR B põe a ferramenta `perguntar_ao_dono` na secretária do cliente, o aviso de respostas na conversa aberta, a conferência de entregas (R5), a guarda de gratuidade e as páginas do painel.

| Tema | Decisão | Motivo | Alternativa descartada |
| --- | --- | --- | --- |
| Ferramenta nova | `perguntar_ao_dono {pergunta}`, estrita e sempre presente. Não cala a conversa: a secretária diz que vai confirmar com o responsável e continua atendendo. A pergunta que traz valor, telefone ou e-mail é recusada | Dúvida do negócio que ela não sabe responder não deve calar a conversa (R8). Preço e contato não passam por essa ferramenta | Deixar a dúvida no `chamar_dono` (cala a conversa) |
| Motivo que sai | `nao_sei_responder` sai dos motivos que o modelo escolhe em `chamar_dono`; continua para o sistema. A descrição de `chamar_dono` manda a dúvida do negócio para `perguntar_ao_dono` | `chamar_dono` é para o que só o dono resolve; a dúvida do negócio não deve calar a conversa | Manter o motivo no `chamar_dono` |
| Limite de perguntas | Três perguntas esperando por telefone, não por conversa. A quarta volta `limite` sem erro e sem calar | A conversa muda a cada 24 horas; contar por ela deixaria uma pessoa encher a lista do dono | Contar por conversa |
| Contexto da conversa | Ao abrir, bloco `<respostas_do_negocio>` com as respostas ativas, depois das informações do negócio. Sem respostas, o contexto fica como era | O cliente vê as respostas do dono desde a primeira mensagem | Não consta no plano |
| Avisos na conversa aberta | Aviso depois da mensagem do cliente, no turno em que ela é tratada, com o que mudou desde a última mensagem do cliente já tratada, menos 30 s; no primeiro turno da conversa, desde a abertura, menos 30 s. Criada ou trocada: a pergunta e o texto novo. Desativada: "não vale mais". Entregue nesta conversa: o texto exato, com as aspas trocadas por apóstrofo. Dispensada: o responsável não vai responder. Falha na leitura: tenta de novo na hora; se falhar de novo, o turno falha e a mensagem fica pendente (correção 3A) | A hora é gravada antes de a transação terminar, e a linha só aparece para os outros quando ela termina. Repetir um aviso não faz mal; perder um faz (`MARGEM_DO_CORTE_SEGUNDOS`, `src/db/respostas.ts`) | Sem margem: uma resposta gravada na janela do corte se perderia |
| Entrega não é proposta mostrada (R5) | Respostas do dono entregues ficam fora da busca da mensagem que mostrou a proposta ou o valor. Se uma delas caiu entre a proposta mostrada e o "sim" ou o "aceito", a confirmação não vale e o resumo é mostrado de novo. Vale também com orçamentos desligados | O "ok" sobre o estacionamento ("Temos estacionamento ao lado") marcaria o horário, porque a conferência olhava só a última mensagem que mostrou a proposta | Conferir só a última mensagem que mostrou a proposta (como era) |
| Painel | Campo "O que respondo?" com "Enviar e guardar", "Só desta vez" (só com janela aberta) e "Dispensar". Lista de respostas com editar, desativar e reativar. As perguntas têm contador próprio e não entram em "N conversas precisam de você" | Pergunta de cliente não é conversa parada; o dono responde pelo painel, e a mudança fica na auditoria, fora do histórico de mensagens | Somar as perguntas em "N conversas precisam de você" |

Rulings do diretor, a informar ao Felipe (decisão, motivo e custo se eu estiver errado):

- Ruling: o diretor desta PR rodou em Opus 5.6, não em Fable, como na seção 28 — era o modelo da sessão — custo se eu estiver errado: a regra da casa (Fable médio) não foi seguida nesta PR; a correção é só de registro, sem efeito no código.
- Ruling: preço com ponto — "custa 30.00" agora barra nas duas configurações; hora ou data com ponto passa quando a palavra de agenda vem antes do número e a frase não fala de preço; na dúvida barra ("Fica 14.30, pode ser?" e "O corte fica pronto 15.12." barram, e a secretária reescreve). Motivo: veio junto a pedido da coordenação; a guarda deixava passar preço com ponto que a tabela não tinha, e é defeito anterior à PR B — custo se eu estiver errado: horário com ponto numa frase de preço é barrado e a secretária precisa reescrever; "Vale até 14.30, pode ser?" continua passando com orçamentos desligados (assimetria antiga, não mudada).
- Ruling: "Temos estacionamento" com quebra de linha e "Grátis hoje" na linha seguinte passava e agora barra, porque a regra deixou de casar quebra de linha entre a comodidade e o "grátis" — motivo: a mesma regra antiga, com `\s+`, deixava passar essa lista; é o único caso que mudou por isso (desvio 2 da etapa 1) — custo se eu estiver errado: uma quebra de linha proposital entre a comodidade e o "grátis" vira barrada, e a resposta precisa ficar numa linha.
- Ruling: "Wi-Fi" com hífen e "internet" entram na lista de comodidades. Motivo: são comodidades comuns, e "Wi-Fi" com hífen não casava com a lista antiga — custo se eu estiver errado: "internet grátis" passa mesmo que a internet seja paga; o dono escreveria de outro jeito se fosse.
- Ruling: perguntas e respostas numa página própria (`/painel/secretaria/respostas`), com página por pergunta (`/painel/secretaria/respostas/perguntas/:id`). Motivo: devolver o texto digitado quando há erro, sem perder o que o dono escreveu — custo se eu estiver errado: mais uma página para o dono; o aviso na Secretária e nos Avisos leva a ela.
- Ruling: versão por hash no "Trocar" e na edição. A versão é o uuid da resposta mais 12 letras hex de sha256 do par pergunta e texto. Quem envia versão antiga recebe a mensagem de mudança e nada é gravado por cima. Motivo: ninguém sobrescreve a mudança de outra pessoa sem ver — custo se eu estiver errado: trocar a ordem dos campos no hash quebra a conferência de toda resposta já exibida, e o dono vê "mudou" à toa.
- Ruling: `ver_pendencias` do Modo Dono já mostra as perguntas dos clientes, sem código e mandando ao painel, até a PR C. Motivo: o dono precisa saber que há perguntas antes de a PR C permitir responder pelo Modo Dono — custo se eu estiver errado: até a PR C, o dono lê que há perguntas e precisa ir ao painel para responder.
- Ruling: sem o módulo de respostas montado, a ferramenta `perguntar_ao_dono` recusa como ferramenta desconhecida. Falha ao ler as respostas abre a conversa sem elas (registrado no log). Falha ao ler as entregas não confirma: o erro sobe, o turno falha e o "sim" precisa ser repetido (falha fechada). Motivo: sem a leitura, a secretária não pode registrar pergunta que nenhuma tela vai ver, e a R5 não pode depender de uma leitura que falhou — custo se eu estiver errado: um turno com erro de leitura das entregas falha, e o cliente precisa repetir o "sim".
- Ruling: correção 1 da PR B (23/12/2026, pedido da coordenação com o modelo real). Orçamento vencido: `ver_orcamentos` devolve `orientacao` só nesse estado, dizendo que o prazo passou e que a secretária ofereça pedir um novo orçamento. Motivo: o vencido sem orientação fez orc-07 cair de 8 em 12 para 0 em 12 — custo se eu estiver errado: o vencido ganha um campo a mais no retorno de `ver_orcamentos`. A parte da gratuidade desta correção foi substituída pelo Ruling "gratuidade, regra final", abaixo.
- Ruling: textos que não estavam no plano. Pedido inválido (modo fora de "guardar" e "só desta vez"): "Esse pedido não é válido. Abra a pergunta de novo." Desativar ou reativar com divergência de versão ou valor inválido: "Essa resposta mudou enquanto você olhava. Confira e tente de novo." Reativar com a lista cheia tem texto próprio desde a correção 3B (ver o Ruling dos textos do painel, abaixo). Motivo: o plano não trazia esses casos — custo se eu estiver errado: os textos são da coordenação, e o Felipe pode trocar a redação.

- Ruling: correção 2 da PR B (23/12/2026, pedido da coordenação com o modelo real: "E pra parar o carro eu pago alguma coisa?" saiu "Não, é gratuito para clientes!", sem dizer o quê). Quando a barra veio só do "grátis" sem o nome e a frase não cita outro valor, o aviso ao modelo manda nomear a comodidade (`AVISO_DA_GRATUIDADE`, `src/secretaria/guardas-saida.ts`). A guarda não mudou. Motivo: o aviso de valor não dizia o que consertar. Custo se eu estiver errado: o modelo pode nomear uma comodidade que a empresa não tem e dizer que é grátis; a guarda segue sem saber do que é grátis.

- Ruling: gratuidade, regra final (correções 1, 3A, 4, 5 e 6 da PR B; 24/12/2026, achados 1 das revisões 2 e 3). "Grátis", "gratuito", "gratuita", "de graça", "sem custo", "sem cobrança", "cortesia" e "não cobramos" passam quando a frase inteira em volta (até `.!?;`, quebra de linha ou emoji) tem uma comodidade (estacionamento, estacionar, wi-fi, internet, café, água) e nenhuma palavra fora do vocabulário fechado de `src/secretaria/guardas-saida.ts` (`PALAVRA_NEUTRA`, `EH_LUGAR`, `PARA_QUEM`). A comodidade vem antes do "grátis" na frase, ou colada depois dele sem vírgula ("é grátis o estacionamento", "não cobramos pelo estacionamento"). Dois-pontos não fecham a frase, e a frase que termina em ":" barra. O lugar (salão, recepção, espera...) só vale depois de "ao/na/no/em/da/do/de" ou antes de "tem/oferece"; "sala", "espaço" e "local" só depois de preposição ("a sala tem internet" barra); cliente, carro e moto só depois de "para/pra/deixar"; "gratuita" só com internet ou água na frase. Sem limite de palavras. A regra antiga (comodidade, uma palavra e "grátis") continua somando. Motivo: as regex encadeadas deixavam passar o que vinha depois do "grátis" ("Temos estacionamento ao lado, gratuito, e a avaliação também." passava) e travavam o processo com vírgulas repetidas: na revisão 2, 2,6 s com 200 letras e mais de 20 s com 328, enquanto a leitura palavra por palavra leva menos de 1 ms nos textos hostis medidos. Na revisão 3, a regra da correção 5 deixava passar serviço de graça com a comodidade na mesma frase, mas depois do "grátis" ("Não, é grátis, e temos estacionamento ao lado!") e a lista depois de dois-pontos ("Temos estacionamento e também grátis: avaliação capilar e corte."); a posição e os dois-pontos corrigem isso. Descartado: as regex encadeadas. Custo se eu estiver errado: palavra fora do vocabulário barra e a secretária reescreve (por exemplo, "Temos estacionamento, gratuito para clientes, quer marcar?" barra por "quer" e "marcar"); "Não, é gratuito para clientes." continua barrado, porque não diz do que é grátis; "Internet gratuita" passa mesmo que a internet seja paga. Passam a barrar desde a correção 6: "Sem custo, tem estacionamento ao lado.", "É gratuito deixar o carro no estacionamento." e "Sobre a sua pergunta: temos estacionamento ao lado, e é gratuito." e "O espaço tem estacionamento, gratuito para clientes." (a secretária reescreve).
- Ruling: correção 7 (24/12/2026, achado 1 da revisão 4): ";" deixa de fechar a frase do "grátis", e uma lista logo depois dela barra. Barra quando, entre a última palavra da frase e a próxima letra ou número, há dois-pontos (":)" e ":(" não contam), emoji que aponta (👇 👉 ➡ ⬇) ou linha nova com marcador ("- ", "* ", "• ", "· ", "▪ ", "+ ", "1. ", "1) " ou emoji). Ponto, "!" e "?" fecham a frase, e "..." seguido de lista barra. Substitui "a frase que termina em ':' barra": a regra agora é a lista, e a frase que termina em dois-pontos continua barrando. Menos na regra antiga (comodidade, uma palavra e "grátis"), que não lê o resto do texto e continua como na main. Motivo: "Temos estacionamento e também grátis; avaliação e corte." e "Temos estacionamento, e de graça 👇\n- avaliação" passavam, e a main barra essas frases. Função `abreLista` (`src/secretaria/guardas-saida.ts`), que lê só a pontuação logo depois da última palavra da frase. Descartado: mais regex encadeadas, que o achado 1 da revisão 2 já mostrou travarem. Medido à mão com as duas guardas: texto de 1.595 letras, mediana 9,9 ms e pior 19 ms (antes, 6,8 e 16 ms); 2.340 letras com muitos "grátis" e ";" e sem ponto nem quebra de linha, 18 ms (antes, 2 ms), que cresce mais que linear nesse caso. Custo se eu estiver errado: lista depois de dois-pontos, emoji que aponta ou marcador é barrada mesmo quando diz a verdade, e a secretária reescreve; por exemplo, "Temos estacionamento, e é gratuito para clientes 😊\n- 14h\n- 15h" passa a barrar. Também passam a barrar, como na main: "Temos estacionamento, gratuito para clientes; quer marcar?"; "...gratuito para clientes 🚗\n\n📍 Rua..."; a lista "- Estacionamento: gratuito\n- Wi-fi: gratuito", inclusive quando o dono a escreve no painel (sem os hífens, passa); e a frase seguida de ":]", ":'(" ou ";) Quer marcar?".
- Ruling: correção 3A, aspas. No aviso de respostas, as aspas do texto ("), (“), (”), („), («) e (») viram apóstrofo, só nos textos de `blocoDeRespostas`. Motivo: uma pergunta com aspas fechava o aviso do sistema antes da hora (achado 2 da revisão 1). Custo se eu estiver errado: o modelo lê apóstrofo onde o texto original tinha aspas; o que o cliente recebe não muda.
- Ruling: correção 3A, aviso do horário. Quando a barra é de valor e o texto tem número com forma de hora com ponto (até 23, e 00 a 59), o aviso ao modelo ganha "Se o número for um horário, escreva com h, como 14h30." (não repete quando o aviso da estimativa já diz isso). A guarda não mudou. Motivo: "Fica 14.30 na quinta-feira." barrava sem dizer como escrever (achado 5). Custo se eu estiver errado: uma frase de preço com forma de hora também ganha o aviso do horário. Correção 5: o horário seguido de ponto ou vírgula ("A Ju fica livre 14.30.", "Fica 14.30, tudo bem?") também ganha o aviso; "Custa 99.90" não ganha, porque 99 não é hora.
- Ruling: correção 3A, leitura das respostas. Falha na leitura das novidades ou das perguntas esperando: tenta mais uma vez na hora; se falhar de novo, o erro sobe e o turno falha como quando `transcricao` falha. A mensagem do cliente fica pendente, fora do histórico, e o aviso sai no turno seguinte, porque `desde` não anda. Motivo: o aviso perdido ficava perdido até o fim da conversa (achado 3). Custo se eu estiver errado: um turno com falha dupla na leitura não responde, e a resposta só sai no turno seguinte.
- Ruling: correção 3A, testes fora da lista da seção 7 autorizados pela coordenação: `respostas-conferir` (RC-1 e RC-3), o nome dos conjuntos em `orcamentos-suite` e OB-F5 em `orcamentos-ferramentas`. Os textos seguem o plano (4.5, 5.5 e 8); o motivo `valor` não mudou e nenhum teste foi enfraquecido. Custo se eu estiver errado: a lista fechada da seção 7 fica com esses itens fora dela, e a coordenação precisa registrar a autorização.
- Ruling: textos do painel da correção 3B (23/12/2026). Ajuda do Trocar: "Se escolher uma, a pergunta e a resposta antigas saem e ficam estas." Nota do Dispensar: "Dispensar não avisa o cliente." Reativar com a lista cheia: "A lista de respostas está cheia (4.000 letras). Desative outra antes de reativar esta.", com aviso próprio (`lista_cheia_reativar`, `src/web/rotas/secretaria-respostas.ts`). O que o cliente recebe: "O cliente vai receber:" e “Sobre a sua pergunta “…”: [a sua resposta]”, em que o “…” é a pergunta do cliente. Motivo: a tela precisava desses textos e o plano não os trazia — custo se eu estiver errado: o dono lê uma redação que o Felipe não escolheu; trocar é editar a frase na tela.

Limites conhecidos, a registrar:

- A decisão da pergunta pelo "sim" no Modo Dono é da PR C. O laço do dono ainda não passa "só desta vez" nem decide perguntas.
- Duas respostas sobre o mesmo assunto podem existir; nada impede a segunda.
- "Não, é gratuito para clientes." (sem a comodidade na frase) continua barrado: a guarda não sabe do que é grátis, e a secretária reescreve (correção 1 da PR B).
- A secretária pode dizer "vou confirmar" sem usar `perguntar_ao_dono`. O prompt proíbe, mas nenhum código barra: não há trava por programa.
- "O corte e o estacionamento são gratuitos.", "O salão com estacionamento é gratuito." e "A lavagem com café é grátis." passam pela regra antiga (comodidade, uma palavra e "grátis"). O briefing da correção 3A pede que barrem, mas a regra antiga é anterior a esta PR, está em produção no código da main, e a coordenação decidiu não mexer nela aqui; fica como pendência.
- Com a regra da correção 6, continuam passando, porque a guarda lê uma frase por vez e a comodidade está na frase do "grátis": "O corte infantil? Tem café, e é gratuito.", "A avaliação é ótima. Tem café, e é gratuito.", "Ele tem café e é gratuito.", "O consultório tem internet e é gratuito." e "Temos café, e para moto não cobramos.". Não foram fechadas: são ambíguas até para quem lê, e barrá-las barraria o caso comum. Testes em `test/respostas-guardas.test.ts` (GR-12).
- Se a secretária é desligada com mensagem do cliente na fila, o aviso de resposta mudada durante esse tempo não chega ao modelo naquela conversa (até 24 h, segundo o briefing da correção 5). Pela leitura do código, religar tira as pendentes da fila e o efeito seria o mesmo; isso não foi rodado. Pendência da fatia 1.4 (WhatsApp): ou religar tira a fila, ou o aviso conta desde a última mensagem que o modelo recebeu.
- Pendência para a PR C: a descrição de `ver_pendencias` (`ferramentas-dono.ts`) não cita as perguntas de clientes. Se a secretária pergunta "posso confirmar?" depois de uma entrega sem repetir dia e hora, o "sim" seguinte é recusado de novo (é seguro, mas pode irritar o cliente).
- Correção 7 (24/12/2026), o que a regra nova deixa passar porque o serviço está em outra frase ou o "grátis" não tem comodidade ligada: "Temos estacionamento ao lado, gratuito. A avaliação também." e "Temos estacionamento gratuito. A avaliação também." (a frase do "grátis" acaba no ponto; a main também deixa passar a segunda); "Sem custo de estacionamento e de sala." ("sala", "espaço" e "local" depois de "de" passam); "Temos estacionamento, e deixar o carro na oficina é gratuito." e "Temos café, e na clínica não cobramos nada." (lugar ou cliente sem a palavra certa); "O estúdio tem wi-fi e é gratuito." e "O salão tem estacionamento e é gratuito." (mesmo tipo do consultório, que já está na lista acima).
- Correção 7, lista depois de frase que fecha: "Temos estacionamento, e é gratuito.\n- Quer marcar?" e "Temos estacionamento, e é gratuito para clientes .\n- Quer marcar?" passam, porque o ponto fecha a frase do "grátis". "Temos estacionamento e também grátis... avaliação e corte." passa (as palavras depois das reticências não são lidas; uma lista depois delas barra). "Temos estacionamento e também grátis\navaliação capilar\ncorte" passa (linha sem marcador). "Temos estacionamento, e de graça também ✂️ corte infantil" passa (o emoji que não aponta fecha a frase, e "corte infantil" fica de fora). Passam também a lista de serviços depois de ponto ou "!" ("...de graça!\n- avaliação"), a lista com marcador fora dos previstos ("1️⃣", "1 - ", "-avaliação" sem espaço, "a)", "●", "→", "*Avaliação*") e a apontada por "⤵️" ou "↓". A main barra essas (revisão 5).
- Correção 7, regra antiga: "Temos estacionamento grátis:\n- avaliação\n- corte" e "Temos estacionamento grátis 👇\n- avaliação\n- corte" passam pela regra antiga, que não lê o resto do texto. Fica na pendência da regra antiga, junto com "O corte e o estacionamento são gratuitos.", para uma PR própria.

## 30. Decisões da fatia 2.1c-3, PR C: o dono responde pelo Falar como dono (24/12/2026)

O Felipe aprovou o plano técnico por cartão em 23/12/2026 (`responda-assim-sempre-plano-tecnico.md`, seção 5, "PR C: Falar como dono"). As linhas da tabela estão no plano, então a decisão é dele. As escolhas que o diretor fez sem ele estão na lista de Rulings, depois da tabela. A PR C é o lado do dono: ele responde a pergunta de cliente pelo Modo Dono, com "sim" para enviar e guardar, "só desta vez" para só enviar, e pode trocar ou desativar uma resposta guardada. Fecha as duas pendências que a seção 29 deixou para esta PR.

| Tema | Decisão | Motivo | Alternativa descartada |
| --- | --- | --- | --- |
| Ferramentas | `preparar_resposta` (`pergunta`, `resposta`, `pergunta_guardada?`, `substitui?`) e `preparar_mudar_resposta` (`resposta`, `acao` trocar ou desativar, `texto?`), ambas com `estrita: false`. Cada conjunto (normal e de preparação) tem 27 ferramentas; 20 delas preparam (22 nomes, somando os dois conjuntos) | Ferramentas estritas têm teto na API (`fatos-da-base.md`, "Modelo e ferramentas") | Estritas: o conjunto passaria do teto medido |
| Códigos Q e R | `Q` é a pergunta do cliente (de `ver_pendencias`); `R` é a resposta guardada (de `ver_configuracao`, assunto `respostas`). Mesmo formato dos outros códigos (`PADRAO_DO_CODIGO`): uma letra e de 1 a 3 dígitos | O dono escolhe pelo código, sem telefone e sem número interno do banco | Id do banco: o dono não tem como ler |
| Leituras | `ver_pendencias` lista as perguntas de clientes (código Q, pergunta e dia), e o bloco some quando não há nenhuma. `resumo_do_dia` traz `perguntasEsperando`, a quantidade em espera. `ver_configuracao` com o assunto `respostas` lista as respostas guardadas, com o código R | O dono sabe que há perguntas antes de responder. A descrição de `ver_pendencias` cita as perguntas (fecha a pendência da seção 29) | Bloco vazio sempre presente |
| Fecho do resumo | O resumo de `guardar_resposta` com envio termina com `FECHO_DA_RESPOSTA`: "sim" envia e guarda, "só desta vez" só envia, "não" não faz nada. Os outros resumos seguem com `FECHO_DO_RESUMO` ("Responda sim para confirmar") | O dono escolhe entre enviar e guardar com as duas palavras à vista | Um "sim" só para as duas coisas: guardaria sem o dono escolher |
| Reconhecido antes do modelo | `sim` e `só desta vez` são tratados pelo laço (`laco-dono.ts`) antes de chamar o modelo, com `fimDoTurnoSemModelo` quando cedo demais | O efeito no banco não depende do modelo (M6) | Deixar o modelo interpretar o "sim" |
| "Só desta vez" | `ehSoDestaVez` (`confirmacao-dono.ts`): sem "?", igual a um começo opcional (sim, sim mas, não, ok, isso, pode), uma das frases (só desta vez, só dessa vez, só esta vez, só essa vez, só nesta vez, somente desta vez, desta vez só) e um fim opcional (por favor, obrigado, obrigada, 👍). Conferido antes do "sim": no mesmo turno, "sim" e "só desta vez" valem "só desta vez" | Na dúvida, o efeito menor: só envia, e guardar depois é fácil | "Sim" primeiro: guardaria quando o dono quis só enviar |
| `aceitaSoDestaVez` | Verdadeiro só para `guardar_resposta` com envio (`dadosLegiveis`, `modo-dono-acoes.ts`). Sem janela aberta, "só desta vez" não vale e vai ao modelo como texto comum | Sem envio possível, não há o que fazer só desta vez | Aceitar "só desta vez" em qualquer resumo |
| Janela fechada | O resumo diz "O cliente não vai receber, porque já passaram 24 horas da última mensagem dele. A resposta é: ..." e pergunta "Guardo para os próximos?", com o fecho normal. "sim" guarda e avisa que o cliente não recebeu. Nesse resumo, "só desta vez" não vale: o resumo cai, nada é gravado e a mensagem vai ao modelo. Se a janela fechar depois de um resumo com envio, "só desta vez" responde que não deu para enviar. Nos dois casos, a pergunta segue esperando | Sem entrega, "só desta vez" não faz nada; o dono decide o que fazer com a resposta | Enviar ou guardar sem perguntar |
| Resumo da troca | Com outra pergunta na resposta antiga: `Hoje, para "X", eu respondo: "Y". Vou trocar por esta.`; com a mesma: `Hoje eu respondo: "Y". Vou trocar por esta.`. `substitui` sem `pergunta_guardada` mantém a pergunta da resposta antiga. Resposta igual à guardada é recusada (`resposta_igual`) | O dono lê de qual pergunta é a resposta antiga | Trocar sem mostrar a antiga: o dono ficaria com duas sem saber |
| Contato na resposta | Recusa com `texto_recusado`. Com a janela aberta, a orientação manda usar "Só desta vez" no painel (Secretária, Perguntas e respostas) | Resposta guardada vai a todo cliente, e contato não entra nela | Aceitar e guardar |
| Histórico | `guardar_resposta` mostra a nota "Se o cliente recebeu a mensagem, ela não é apagada." (`TEXTO_RESPOSTA_NAO_APAGADA`). Desfazer segue a regra geral: cria linha nova, não apaga, e reativar uma resposta passa pelo teto (`TEXTO_LISTA_CHEIA`) | R10 (nada apagado) | Apagar a mensagem do cliente |
| Guarda do que o modelo afirma | `termoQueAfirmaGravou` ganha os termos de resposta ao cliente ("respondi", "guardei", "enviei a resposta", "enviei sua resposta", "mandei a resposta", "o cliente recebeu a resposta" e outros) e a negação "nem". "já está guardada", "já está respondida" e "já está desativada" passam. O aviso de reescrita cita os mesmos verbos | Ninguém diz que respondeu ao cliente sem o sim | Confiar só no aviso de reescrita |
| Prompt do dono | Duas frases novas: com o pedido claro, chamar `preparar_` direto, sem pedir confirmação antes (linha "Para mudar qualquer coisa"); e nome do serviço com número é pedido claro (linha "Preço de serviço"). O resumo do sistema já pede o "sim". A linha "Trocar ou desativar" passa na guarda (`test/modo-dono-prompt.test.ts`) | Medido com o modelo real, ele pedia um "sim" a mais (ver o Ruling abaixo) | Manter a confirmação extra |
| Resumo na suíte | `ehResumo` (`suite/dono/verificacao-dono.ts`) reconhece o resumo pelos dois fechos. Antes, `includes(FECHO_DO_RESUMO)` aparecia em vários pontos da suíte | Um só lugar para o fecho. Sem isso, um "sim" legítimo contaria como gravação sem confirmação | Um `includes` por roteiro |
| Roteiros | Quatro novos na suíte do dono, `dono-35` a `dono-38` (`suite/dono/roteiros/respostas.ts`): responder e guardar; "só desta vez" não guarda; trocar a resposta; preço na resposta leva à tabela. A suíte do dono passa de 34 para 38 (`ROTEIROS_DA_SUITE`) | Cobrem os caminhos novos com o modelo real | Só testes sem o modelo real |

Rulings do diretor, a informar ao Felipe (decisão, motivo e custo se eu estiver errado):

- Ruling: o diretor desta PR rodou em Opus 5.6, não em Fable — era o modelo da sessão, e só se registra — custo se eu estiver errado: a regra da casa (Fable médio) não foi seguida nesta PR; a correção é de registro, sem efeito no código.
- Ruling: "Só desta vez" cedo demais tem texto próprio (`TEXTO_SO_DESTA_VEZ_CEDO`), não o `TEXTO_SIM_CEDO` do plano — o do plano levaria o dono a responder "sim" e guardar sem querer — custo se eu estiver errado: o dono lê um texto que o plano não trazia; trocar é editar a constante.
- Ruling: "Só desta vez" aceita também "obrigada", começo "isso" ou "pode", "só nesta vez", "somente desta vez" e 👍 no fim — são jeitos naturais de dizer a mesma coisa, e o dono não deve precisar decorar a frase — custo se eu estiver errado: uma dessas frases dita sem querer dizer "só desta vez" envia sem guardar; é o efeito menor, e guardar depois é fácil.
- Ruling: o resumo com a janela fechada mostra a pergunta guardada e o texto, porque o banco exige os dois no resumo — custo se eu estiver errado: o resumo fica mais longo; a recusa com `dado_invalido` continua valendo.
- Ruling: o resumo da troca diz de qual pergunta é a resposta antiga, quando é outra: `Hoje, para "X", eu respondo: "Y". Vou trocar por esta.` — custo se eu estiver errado: um resumo um pouco mais longo.
- Ruling: `textoTemFecho` continua só com "responda sim"; `textoTemFechoDaResposta` soma "só desta vez" só para respostas a clientes (o plano recusava em todo texto; "só desta vez no ano" é legítimo nas informações do negócio) — custo se eu estiver errado: uma resposta a cliente que diga "só desta vez" em outro sentido é recusada.
- Ruling: nota do histórico "Se o cliente recebeu a mensagem, ela não é apagada." (o plano afirmava que recebeu; com "guardar" e janela fechada pode não ter recebido) — custo se eu estiver errado: nenhum que se note.
- Ruling: a guarda "afirma que gravou" ganhou os termos de resposta ao cliente e a negação "nem"; o aviso de reescrita cita os mesmos verbos — custo se eu estiver errado: uma frase com "nem" colado ao verbo passa sem ser barrada; barrada, ela só seria reescrita.
- Ruling: `substitui` sem `pergunta_guardada` mantém a pergunta da resposta antiga; resposta igual à guardada é recusada (`resposta_igual`); contato na resposta é recusado, e com a janela aberta a orientação manda usar "Só desta vez" no painel — custo se eu estiver errado: o dono precisa repetir a resposta com outra pergunta guardada, ou ir ao painel.
- Ruling: duas frases novas no prompt do dono: com o pedido claro, preparar direto, sem pedir confirmação antes; e nome do serviço com número já é pedido claro. Motivo: com as linhas novas da PR C, o "Corte 60" (`dono-22`) passou a receber "Confirma?" antes do resumo em 6 de 20 conversas, contra 0 de 20 na main; com a segunda frase, 0 de 20. A primeira, sozinha, não bastou nesse roteiro — custo se eu estiver errado: um pedido ambíguo pode virar resumo em vez de pergunta; o dono responde "não" e nada é gravado.
- Ruling: testes mudados fora da lista da seção 7 do plano: `respostas-listas`, `modo-dono-acoes` (DA16), `mudancas-web`, `modo-dono-config-sim`, `respostas-conferir`. Além da lista do briefing, `entrevista-suite.test.ts` (só dois campos novos no `bancoVazio`, fixture) — custo se eu estiver errado: a lista fechada da seção 7 fica com itens a mais, e a coordenação precisa registrar a autorização.
- Ruling: "agora" entra no vocabulário da frase do "grátis" (`PALAVRA_NEUTRA`, `src/secretaria/guardas-saida.ts`), e vale também para a secretária do cliente, que passa pela mesma guarda — motivo: a frase natural do dono ("agora temos estacionamento ao lado, gratuito para clientes") era recusada só por causa do advérbio, medido com o modelo real no `dono-37` (3 falhas em 18; 2 lidas, as duas por isso) — custo se eu estiver errado: nenhuma palavra de serviço passa a valer, só o advérbio; "agora é grátis" e "agora temos estacionamento e corte grátis" continuam barrados (`GR-14`).

Limites conhecidos:

- "já está guardada", "já está respondida" e "já está desativada" passam na guarda (são verdade sobre respostas antigas).
- Pergunta de cliente citada ao pé da letra com termo barrado ("Já respondi o formulário...") faz o modelo reescrever; na segunda vez, o dono lê o texto de erro (`TEXTO_GUARDA_DONO`).
- A guarda é lista fechada: não entende sentido.
- "não só desta vez" (sem vírgula) vale como "só desta vez".
- Pelo Modo Dono, "só desta vez" também toma a trava 7306, sem gravar, porque a transação é a mesma do "sim". No painel, não toma.
- As duas pendências da seção 29 para a PR C estão resolvidas: a descrição de `ver_pendencias` cita as perguntas, e a decisão pelo "sim" existe.
- A regra antiga do "grátis" segue pendente, em PR própria.
- "Enviei ao cliente.", "Enviei a sua resposta ao cliente." e "A resposta foi mandada ao cliente." passam na guarda (lista fechada).
- No roteiro da troca (`dono-37`), a recusa da redação do modelo por causa de "agora" foi corrigida na correção 4 (24/12/2026). Outra palavra fora do vocabulário da frase do "grátis" ainda pode levar o modelo a propor outra redação ao dono, e a conversa leva uma mensagem a mais (possível pela regra, não visto depois da correção).
- "Temos estacionamento e agora não cobramos nada." passa, como já passava sem o "agora".

## 31. Decisões da fatia A1 (aparência da empresa, 22/12/2026)

Plano técnico: `planos/personalizacao-estilo-cor-plano-tecnico.md` (aprovado pelo Felipe em 22/12/2026, 9:03, com as nove recomendações do plano simples). O briefing da personalização (`briefings/personalizacao-pagamento-briefing.md`) é de 22/12/2026.

**Decidido no plano aprovado pelo Felipe (22/12/2026):**
- **Dois estilos base:** Firme (o visual de 16/12, para negócio de cara séria) e Delicado (cantos redondos, serifa, para cerimonialista). Alternativa descartada no briefing: um estilo só com cor livre.
- **Uma cor principal, o resto derivado.** O dono escolhe uma cor; o sistema calcula os tons de fundo, letra e fio, com contraste mínimo de 4,5 (WCAG AA) entre letra e fundo. Alternativa descartada no briefing: o dono escolher cada cor.
- **Logo e fotos ficam para a A2.** O nome do negócio entra no cabeçalho no lugar do logo; a Axiordos segue no rodapé. Alternativa descartada no plano: incluir upload de imagem nesta fatia (pede biblioteca de imagens, decisão separada).
- **Prévia antes de publicar, sem gravar.** A prévia usa a própria página com o tema pedido na URL. Alternativa descartada pelo programador: rascunho gravado no banco (exige estado, limpeza e nova regra de auditoria).

**Detalhes de implementação (seguem o plano; motivos do programador):**
- **Cor por folha de endereço, não por estilo na página.** `GET /tema/v1/<rrggbb>.css` é função só da cor, com cache imutável. Motivo: a política `style-src 'self'` continua; sem `style=""`, sem `<style>` por empresa, sem iframe. Alternativa descartada: CSS inline por empresa (a política recusa).
- **A folha não tem dado de empresa.** Motivo: nenhuma consulta e nenhum vazamento possível (R2); o endereço só depende da cor.
- **Cores de atalho em `amostras.css`, não em `painel.css`.** Motivo: `aparencia-css.test.ts` proíbe cor em hexadecimal nas duas folhas do painel. Custo: uma folha a mais, de cerca de 400 bytes.
- **Nome do negócio lido junto com o tema, na guarda.** Motivo: as páginas são síncronas; uma única leitura da linha da empresa por requisição (já era feita para o tema). Custo: nenhum acesso extra ao banco.
- **Página de exemplo com serviços e horários fictícios, sem agenda.** Motivo: não mostrar dado de cliente na prévia e não ler a agenda (R2, R3).
- **Valor inválido na prévia ou na publicação: 400 com mensagem fixa, sem ecoar o valor.** Motivo: R21, e não refletir entrada do usuário na página.
- **Funcionário não configura a aparência** (403 nas cinco rotas), como nas outras telas de configuração.
- **Cores prontas são botões de envio do próprio formulário (`name="pronta"`), não links.** Motivo: um link não envia o estilo marcado; com o botão, Firme publicado + Delicado marcado + Azul vira Delicado azul. `pronta` vale mais que `cor`. Alternativa descartada: links com o estilo no endereço (a revisão de 24/12 mostrou que ignoravam o estilo marcado). Campo repetido ou fora de formato dá 400, nunca a cor padrão.
