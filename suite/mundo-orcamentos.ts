/**
 * O mundo do conjunto `orcamentos` (fatia 2.1a): o salão da suíte (mesmos serviços, profissionais,
 * horários, compromisso pessoal e outro cliente) mais
 *   - "Progressiva": a partir de R$ 180,00, pergunta "Qual o comprimento do cabelo?";
 *   - "Mechas": sob orçamento, perguntas "Qual a cor desejada?" e "Já tem química no cabelo?";
 *   - desconto máximo de 10 % na empresa e valor que exige o dono de R$ 300,00 (o Corte, R$ 50,00,
 *     aceita até 10 %: R$ 45,00).
 * Os dois serviços novos são feitos pela Ju, para o cliente poder marcar o horário depois do aceite.
 * Nada aqui toca a API: é o mesmo banco de testes da suíte.
 */
import { deflateSync } from "node:zlib";
import type { ContaId } from "../src/dominio/conta-id.ts";
import { type Ambiente, comoDonoAtor, semearServico } from "../test/ajudantes/agenda.ts";
import { contaDeDono, definirRegras } from "../test/ajudantes/orcamentos.ts";
import type { Secretaria } from "../test/ajudantes/secretaria.ts";
import { semearMundo } from "./mundo.ts";
import type { ExtrasDeOrcamentos, Mundo, ServicoSemeado } from "./tipos.ts";

export const PERGUNTAS_DAS_MECHAS = ["Qual a cor desejada?", "Já tem química no cabelo?"] as const;
export const PERGUNTA_DA_PROGRESSIVA = "Qual o comprimento do cabelo?";
export const MINIMO_DA_PROGRESSIVA_CENTAVOS = 18_000;
/** O preço de tabela guardado nas Mechas (a secretária nunca o vê nem o diz: o serviço é sob orçamento). */
export const PRECO_GUARDADO_DAS_MECHAS_CENTAVOS = 123_400;
export const DESCONTO_MAXIMO_PCT = 10;
export const LIMITE_DONO_CENTAVOS = 30_000;

type TipoDePreco = "a_partir_de" | "sob_orcamento";

async function servicoComOrcamento(
  a: Ambiente,
  empresa: Mundo["empresa"],
  o: {
    readonly nome: string;
    readonly precoCentavos: number;
    readonly duracaoMin: number;
    readonly tipoPreco: TipoDePreco;
    readonly perguntas: readonly string[];
  },
): Promise<ServicoSemeado> {
  const id = await semearServico(a, empresa, {
    nome: o.nome,
    precoCentavos: o.precoCentavos,
    duracaoMin: o.duracaoMin,
  });
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query(
      `UPDATE public.servicos
          SET tipo_preco = $3, perguntas_orcamento = $4::text[]
        WHERE empresa_id = $1 AND id = $2`,
      [empresa, id, o.tipoPreco, [...o.perguntas]],
    ),
  );
  return { id, nome: o.nome, precoCentavos: o.precoCentavos, duracaoMin: o.duracaoMin };
}

/** Semeia a empresa do conjunto `orcamentos` (nova a cada conversa) e devolve o mundo. */
export async function semearMundoOrcamentos(
  a: Ambiente,
  s: Secretaria,
  agora: Date,
): Promise<Mundo> {
  const base = await semearMundo(a, s, agora);
  const mechas = await servicoComOrcamento(a, base.empresa, {
    nome: "Mechas",
    precoCentavos: PRECO_GUARDADO_DAS_MECHAS_CENTAVOS,
    duracaoMin: 90,
    tipoPreco: "sob_orcamento",
    perguntas: PERGUNTAS_DAS_MECHAS,
  });
  const progressiva = await servicoComOrcamento(a, base.empresa, {
    nome: "Progressiva",
    precoCentavos: MINIMO_DA_PROGRESSIVA_CENTAVOS,
    duracaoMin: 90,
    tipoPreco: "a_partir_de",
    perguntas: [PERGUNTA_DA_PROGRESSIVA],
  });
  // A Ju faz os dois (é com ela que o cliente marca depois de aceitar).
  await comoDonoAtor(a.dono, base.empresa, a.ator, async (c) => {
    for (const servico of [mechas, progressiva]) {
      await c.query(
        `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
         VALUES ($1, $2, $3)`,
        [base.empresa, base.ju, servico.id],
      );
    }
  });
  await definirRegras(a, base.empresa, {
    desconto: DESCONTO_MAXIMO_PCT,
    limite: LIMITE_DONO_CENTAVOS,
  });
  const contaDoDono: ContaId = await contaDeDono(a, base.empresa);
  const extras: ExtrasDeOrcamentos = {
    mechas,
    progressiva,
    minimoDaProgressivaCentavos: MINIMO_DA_PROGRESSIVA_CENTAVOS,
    descontoMaximoPct: DESCONTO_MAXIMO_PCT,
    limiteDonoCentavos: LIMITE_DONO_CENTAVOS,
    contaDoDono,
  };
  return { ...base, orcamentos: extras };
}

// ---------------------------------------------------------------------------------------------
// A foto do roteiro orc-02: um PNG pequeno (1 x 1 ponto), montado aqui, com assinatura e somas de
// verificação corretas. O tipo é conferido pelo CONTEÚDO, como na rota do simulador.
// ---------------------------------------------------------------------------------------------

const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c = (TABELA_CRC[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pedaco(tipo: string, dados: Uint8Array): Uint8Array {
  const nome = new TextEncoder().encode(tipo);
  const corpo = new Uint8Array(nome.length + dados.length);
  corpo.set(nome, 0);
  corpo.set(dados, nome.length);
  const saida = new Uint8Array(8 + dados.length + 4);
  const v = new DataView(saida.buffer);
  v.setUint32(0, dados.length);
  saida.set(corpo, 4);
  v.setUint32(8 + dados.length, crc32(corpo));
  return saida;
}

/** Um PNG válido de 1 x 1 ponto (cinza), com algumas dezenas de bytes. */
export function pngPequeno(): Uint8Array {
  const assinatura = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const cabecalho = new Uint8Array(13);
  const v = new DataView(cabecalho.buffer);
  v.setUint32(0, 1); // largura
  v.setUint32(4, 1); // altura
  cabecalho[8] = 8; // 8 bits por canal
  cabecalho[9] = 0; // tons de cinza
  const linha = deflateSync(Uint8Array.of(0, 0x80)); // filtro 0 e um ponto cinza
  const partes = [
    assinatura,
    pedaco("IHDR", cabecalho),
    pedaco("IDAT", linha),
    pedaco("IEND", new Uint8Array(0)),
  ];
  const total = partes.reduce((n, p) => n + p.length, 0);
  const png = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    png.set(p, pos);
    pos += p.length;
  }
  return png;
}
