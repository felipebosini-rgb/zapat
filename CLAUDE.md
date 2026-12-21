# Atendente 2 em 1 · guia para quem edita o código (humano ou IA)

Secretária virtual no WhatsApp da Axiordos. TypeScript (Node), PostgreSQL com row-level security por empresa, em português (nomes, comentários e textos). Aprovação, contrato de tarefa e formato de entrega seguem a FABLE (skill `fable-coding`); os papéis e o que mais vale neste projeto ficam aqui e prevalecem sobre a skill.

## Leitura obrigatória
- [`docs/premissas.md`](docs/premissas.md): escopo, regras invioláveis R1 a R19, roteamento M1 a M12, negativas, segurança. O que não estiver lá é decidido pelo Felipe.
- [`docs/decisoes.md`](docs/decisoes.md): decisões de cada fatia, com motivo. Decisão nova vai para lá (decisão, alternativas descartadas, quem decidiu, data).
- [`docs/fatos-da-base.md`](docs/fatos-da-base.md): armadilhas já medidas. [`docs/banco.md`](docs/banco.md): papéis, RLS, migrações e armadilhas do banco.

## Comandos
Os de verificação estão em `package.json` e `.github/workflows/ci.yml` (`pnpm typecheck`, `pnpm lint`, `pnpm test`); a CI roda os três. O que não está lá (dockerd, `.env`, banco `_teste`) está em `docs/fatos-da-base.md`.

## O que é crítico
- **Dinheiro:** financeiro (R13, R14, R15), orçamentos e preços (R4, R18), cota do plano (R11), teto de custo por conversa (M8).
- **Segurança e LGPD:** isolamento entre empresas (R2), criptografia por campo, login e senha (R9), auditoria.
- **Agenda:** sem sobreposição (R1), dentro das regras (R3), só com confirmação (R5), nada apagado (R10).

## Papéis neste projeto
Definidos pelo Felipe em 21/12/2026; valem para toda thread e toda PR, no lugar da tabela da FABLE.
- **Diretrizes (briefing):** Fable em esforço médio monta as diretrizes com o Felipe.
- **Premissas para programar:** Opus em esforço médio passa as premissas ao programador (contrato de tarefa).
- **Programador:** Haiku em esforço alto.
- **Revisor:** Opus em esforço alto revisa todas as threads e todas as PRs, inclusive as que tocam dinheiro (lista acima).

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
- Três tentativas falhas na mesma correção: parar, dividir a tarefa ou rever o desenho. Não tentar uma quarta vez igual.

## Processo
1. Ideia nova começa por um briefing, aprovado pelo Felipe antes do plano e do código.
2. Uma fatia por sessão, com o "pronto quando" definido antes de programar.
3. Tarefa concluída gera um resumo (`docs/resumos/AAAA-MM-DD-<assunto>.md`, com cópia na pasta do projeto), que abre a thread seguinte; a thread atual é encerrada (é o `/clear` das sessões do app). Escolha feita sem aprovação aparece no resumo como `Ruling: decisão — motivo — custo se eu estiver errado`.
