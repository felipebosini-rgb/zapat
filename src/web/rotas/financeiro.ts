import type { FastifyInstance } from "fastify";
import {
  CAMINHO,
  emConstrucao,
  exigirFinanceiro,
  tratadorDeErroDoFinanceiro,
} from "../financeiro-comum.ts";
import { registrarFinanceiroLancar } from "./financeiro-lancar.ts";
import { registrarFinanceiroMes } from "./financeiro-mes.ts";
import { registrarFinanceiroPagar } from "./financeiro-pagar.ts";
import { registrarFinanceiroReceber } from "./financeiro-receber.ts";
import { registrarFinanceiroResultado } from "./financeiro-resultado.ts";

/**
 * Financeiro simples do dono (fatia 2.5b-1): as 15 rotas de `/painel/financeiro*`.
 *
 * Tudo vive num plugin ENCAPSULADO, cujo tratador de erro faz duas coisas: `ErroFinanceiro` com
 * `sem_acesso` (a segunda camada da R15, se um dia alguém esquecer o guarda) vira o MESMO 404 do
 * sistema; qualquer outro erro sobe ao tratador raiz (500 "Algo deu errado", sem o texto do erro).
 *
 * Regras de TODA rota deste plugin (o teste `financeiro-guarda.test.ts` confere as duas primeiras):
 * - `{ preHandler: exigirFinanceiro }` explícito na própria rota (a segunda camada esconderia um
 *   guarda esquecido, por isso a varredura G1 olha o `preHandler` de cada rota);
 * - a empresa vem só de `solicitanteDaRequisicao(req)`, nunca da URL nem do formulário;
 * - nada de banco antes do guarda; depois de gravar, 303 (PRG) com `?ok=<chave fixa>`.
 *
 * Quem implementa cada tela troca o stub do seu arquivo (uma função `registrarFinanceiroX`), sem
 * mexer nos outros nem em `financeiro-comum.ts`:
 *   financeiro.ts            R1 (início)                         [etapa 3a]
 *   financeiro-receber.ts    R6, R7 (Recebido)                   [etapa 3b]
 *   financeiro-lancar.ts     R2 a R5 (Entrou e Saiu)             [etapa 3c]
 *   financeiro-pagar.ts      R8 a R11 (Paguei)                   [etapa 3d]
 *   financeiro-mes.ts        R12 a R14 (lista do mês, desfazer)  [etapa 3e]
 *   financeiro-resultado.ts  R15 (resultado do mês)              [etapa 3e]
 */
export function registrarFinanceiro(app: FastifyInstance): void {
  app.register(async (escopo) => {
    escopo.setErrorHandler(tratadorDeErroDoFinanceiro);
    registrarFinanceiroInicio(escopo);
    registrarFinanceiroReceber(escopo);
    registrarFinanceiroLancar(escopo);
    registrarFinanceiroPagar(escopo);
    registrarFinanceiroMes(escopo);
    registrarFinanceiroResultado(escopo);
  });
}

/**
 * R1: GET /painel/financeiro, o início (etapa 3a). Parâmetros: `dia?` (AAAA-MM-DD, de hoje-7 a
 * hoje; fora disso ou inválido, 303 para /painel/financeiro) e `ok?` (chave de `SUCESSOS`).
 * Frase do mês, botões Entrou e Saiu, atendimentos do dia com "Recebido", "ver outro dia",
 * "para pagar este mês" e os links do mês e do resultado.
 */
export function registrarFinanceiroInicio(app: FastifyInstance): void {
  app.get(CAMINHO.inicio, { preHandler: exigirFinanceiro }, async (req, reply) =>
    emConstrucao(req, reply, "Financeiro"),
  );
}
