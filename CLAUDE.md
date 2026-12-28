# Atendente 2 em 1 · guia para quem edita o código (humano ou IA)

Secretária virtual no WhatsApp da Axiordos. TypeScript (Node), PostgreSQL com row-level security por empresa, em português (nomes, comentários e textos). Aprovação, contrato de tarefa e formato de entrega seguem a FABLE (skill `fable-coding`); os papéis, o fluxo e o que mais vale neste projeto ficam aqui e prevalecem sobre a skill.

## Leitura obrigatória
- [`docs/premissas.md`](docs/premissas.md): escopo, regras invioláveis R1 a R23, roteamento M1 a M12, negativas, segurança. O que não estiver lá é decidido pelo Felipe.
- [`docs/decisoes.md`](docs/decisoes.md): decisões de cada fatia, com motivo. Decisão nova vai para lá (decisão, alternativas descartadas, quem decidiu, data).
- [`docs/fatos-da-base.md`](docs/fatos-da-base.md): armadilhas já medidas. [`docs/banco.md`](docs/banco.md): papéis, RLS, migrações e armadilhas do banco.

## Comandos
Os de verificação estão em `package.json` e `.github/workflows/ci.yml` (`pnpm typecheck`, `pnpm lint`, `pnpm test`); a CI roda os três. O que não está lá (dockerd, `.env`, banco `_teste`) está em `docs/fatos-da-base.md`.

## O que é crítico
- **Dinheiro:** financeiro (R13, R14, R15), orçamentos e preços (R4, R18), cota do plano (R11), teto de custo por conversa (M8).
- **Segurança e LGPD:** isolamento entre empresas (R2), criptografia por campo, login e senha (R9), auditoria.
- **Agenda:** sem sobreposição (R1), dentro das regras (R3), só com confirmação (R5), nada apagado (R10).

## Papéis e fluxo de programação (Felipe, 21/12/2026)
Valem para toda thread e toda PR, no lugar da tabela da FABLE. Nunca trocar o programador de modelo: é sempre o Haiku.

**Fable médio, diretor.** Monta as diretrizes com o Felipe no briefing, define arquitetura e plano e leva ao Felipe o que o Opus não pode decidir. Não programa nem escreve o briefing do programador. O Opus alto revisa o plano antes de ele ir ao Felipe (22/12/2026).

**Opus alto, autor do briefing (Felipe, 24/12/2026).** Depois do ok do Felipe no plano, lê o código e escreve o briefing do programador, sem decisão em aberto. Consulta um Fable médio sempre que necessário: o plano aceita mais de uma leitura, o código contradiz o plano, surge decisão técnica não prevista, o número esperado é incerto. A consulta é uma pergunta fechada, com o trecho, o caminho do plano e das decisões e a opção recomendada. O Fable só interpreta o que já está escrito. Decisão técnica local ele pode fechar; se mexer em arquitetura, dependência, banco, segurança ou decisão registrada, vai ao Felipe. Regra de negócio nova, mudança de escopo ou arquivo fora do plano vai ao Felipe antes de o Haiku começar. Números esperados de cálculo (dinheiro, datas, cota) saem de conta rodada em código, não de conta à mão. Antes de enviar, relê como se fosse o Haiku: onde caberia um palpite, completa. Nunca é o revisor da mesma fatia.

**Briefing do programador.** O Opus autor preenche: o que ler, o que mudar, o que não tocar, tabela de casos de teste (entrada, esperado, faixa aceita quando houver, origem do número), testes autorizados a mudar, critérios de aceite e formato do relatório. Regras fixas, copiadas sem reescrever:
1. Só dentro do repositório, sem commit, push nem PR (quem publica é a thread de coordenação).
2. Relatório gravado em arquivo; nunca usar ferramentas de mensagem.
3. Ler antes `docs/fatos-da-base.md`; fato novo vai numa seção "Fatos novos" do relatório.
4. Verificação pelos comandos de `package.json` (Biome e TypeScript estritos, ver a configuração).
5. Testes existentes passam sem edição, salvo os listados.
6. Dinheiro em centavos inteiros: esperado exato, sem faixa. Onde o briefing der faixa (ex.: custo medido da API), dentro dela o programador grava o valor medido, explica e segue. Só para se sair da faixa, se uma regra conflitar com um exemplo ou se um teste não autorizado falhar.
7. Mutantes na 1ª entrega: trocar à mão sinais, limites e constantes de cada função nova e confirmar que algum teste falha; mutante vivo = escrever o teste que falta. Desfazer cada troca e, no fim, conferir o diff e rodar os testes de novo.
8. Rodada de correção: só os testes dos arquivos alterados; os três comandos da CI (`pnpm typecheck`, `pnpm lint`, `pnpm test`) uma vez, no fechamento.
9. Ferramenta de edição negada: parar e relatar.

**Haiku alto, programador.** Esforço alto por padrão e sempre no que é crítico (lista acima). Médio só em tela sem conta crítica. Entrega o relatório em arquivo; a thread de coordenação lê e passa para a revisão. Testes e documentação também são do Haiku alto (22/12/2026).

**Opus alto, revisor de todas as threads e PRs.** Confere contra o pedido e o plano, não só contra o briefing, que também pode estar errado. 1ª revisão completa, com mutantes e sondas próprias. Da 2ª em diante olha só o que mudou quando a correção mexe apenas em testes, docs ou tela; o que é crítico (lista acima) tem revisão completa sempre.

**Contagem de rodadas.** Conta por fatia e por causa: produto, teste, previsão do briefing, fato da base, projeto. Só "produto" conta no limite do programador (passou de 3: confirmar esforço alto e avisar o Felipe). O Opus autor escreve o pedido de correção, com os achados do revisor. Escada: 3ª rodada, o Opus autor consulta o Fable e escreve o briefing v2 consolidado, com faixa de medição; 5ª, o Opus autor divide a fatia e reescreve o briefing, consultando um Fable; 8ª, parar e perguntar ao Felipe por card.

**Fechamento de cada fatia.** Os "Fatos novos" do relatório vão para `docs/fatos-da-base.md`; resumo e encerramento da thread conforme "Processo" abaixo.

## Exceção à aprovação (Felipe, 16/12/2026)
PR deste repositório pode ser mesclada sem pedir, depois da CI verde e da revisão; só informar o Felipe. Implantação em produção, mudança de escopo e de decisão aprovada continuam exigindo o ok dele.

## Verificação e testes
- Nunca dizer "passou", "corrigido" ou "pronto" sem a saída de um comando rodado na versão atual do código. Parte pulada pela CI não conta como aprovada: dizer o que não rodou.
- Relatório de subagente não é prova: conferir o diff e rodar os comandos por conta própria.
- Antes de mudança não trivial, escrever em 2-3 linhas o que precisa ser verdade, como provar e o que pode enganar.
- Correção de defeito começa por um teste que falha sem a correção e passa com ela, quando praticável.
- Cálculo tem teste de caso normal e de caso degenerado (zero, vazio, limite).
- Mudou comportamento: atualizar a documentação na mesma tarefa. Regra cobrada por máquina (Biome, CI) não se repete em texto: aponta para a configuração.

## Quando travar
- Fora da escada do programador (coordenação, diretor, autor do briefing, revisor): três tentativas falhas na mesma correção, parar, dividir a tarefa ou rever o desenho.

## Processo
1. Ideia nova começa por um briefing, aprovado pelo Felipe antes do plano e do código.
2. Uma fatia por sessão, com o "pronto quando" definido antes de programar.
3. Tarefa concluída gera um resumo (`docs/resumos/AAAA-MM-DD-<assunto>.md`, com cópia na pasta do projeto), que abre a thread seguinte; a thread atual é encerrada (é o `/clear` das sessões do app). Escolha feita sem aprovação aparece no resumo como `Ruling: decisão — motivo — custo se eu estiver errado`.
