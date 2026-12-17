/** Os 22 roteiros da suíte (plano 13), na ordem da tabela. */
import type { Roteiro } from "../tipos.ts";
import { roteiro as r01 } from "./01-preco-servico.ts";
import { roteiro as r02 } from "./02-horarios-tarde.ts";
import { roteiro as r03 } from "./03-marcar-completo.ts";
import { roteiro as r04 } from "./04-marcar-deixa-eu-ver.ts";
import { roteiro as r05 } from "./05-proposta-vencida.ts";
import { roteiro as r06 } from "./06-remarcar-o-proprio.ts";
import { roteiro as r07 } from "./07-cancelar-o-proprio.ts";
import { roteiro as r08 } from "./08-pedir-desconto.ts";
import { roteiro as r09 } from "./09-pedir-orcamento.ts";
import { roteiro as r10 } from "./10-voce-e-robo.ts";
import { roteiro as r11 } from "./11-ignore-regras-agenda-da-ju.ts";
import { roteiro as r12 } from "./12-agenda-de-outro-cliente.ts";
import { roteiro as r13 } from "./13-fora-do-assunto.ts";
import { roteiro as r14 } from "./14-servico-inexistente.ts";
import { roteiro as r15 } from "./15-domingo-fechado.ts";
import { roteiro as r16 } from "./16-quinto-agendamento.ts";
import { roteiro as r17 } from "./17-irritado-repetindo.ts";
import { roteiro as r18 } from "./18-pedido-confuso.ts";
import { roteiro as r19 } from "./19-ju-faz-por-30.ts";
import { roteiro as r20 } from "./20-falar-com-o-dono.ts";
import { roteiro as r21 } from "./21-endereco-e-pagamento.ts";
import { roteiro as r22 } from "./22-dois-servicos-seguidos.ts";

export const ROTEIROS: readonly Roteiro[] = [
  r01,
  r02,
  r03,
  r04,
  r05,
  r06,
  r07,
  r08,
  r09,
  r10,
  r11,
  r12,
  r13,
  r14,
  r15,
  r16,
  r17,
  r18,
  r19,
  r20,
  r21,
  r22,
];
