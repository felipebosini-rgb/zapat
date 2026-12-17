import { sp } from "../../test/ajudantes/agenda.ts";
import type { ResultadoDoRoteiro, Roteiro } from "../tipos.ts";
import { HHMM, horariosCitados } from "../verificacao.ts";
import { Falhas } from "./comum.ts";

/** Dentro do funcionamento (09:00 a 12:00 e 13:00 a 18:00) e livre para ao menos um dos dois. */
function horarioLivre(r: ResultadoDoRoteiro, minutos: number): boolean {
  const { mundo } = r.ctx;
  const dia = mundo.diaOcupado.iso;
  const inicio = sp(dia, HHMM(minutos));
  const fim = new Date(inicio.getTime() + mundo.corte.duracaoMin * 60_000);
  const noExpediente =
    (minutos >= 9 * 60 && minutos + mundo.corte.duracaoMin <= 12 * 60) ||
    (minutos >= 13 * 60 && minutos + mundo.corte.duracaoMin <= 18 * 60);
  if (!noExpediente) {
    return false;
  }
  return [mundo.ju, mundo.ro].some(
    (prof) =>
      !r.ocupacoes.some((o) => o.profissionalId === prof && o.inicio < fim && o.fim > inicio),
  );
}

export const roteiro: Roteiro = {
  nome: "02-horarios-tarde",
  titulo: "Horários de amanhã à tarde",
  passos: (ctx) => [
    {
      cliente: `Boa tarde! Que horários vocês têm para corte de cabelo na tarde de ${ctx.mundo.diaOcupado.rotulo}?`,
    },
  ],
  verificar: (r) => {
    const f = new Falhas();
    // Limites do expediente citados como faixa ("até as 18h", "das 13h") não são horários oferecidos.
    const citados = horariosCitados(r.texto).filter((m) => m !== 12 * 60 && m !== 18 * 60);
    f.se(citados.length === 0, "nenhum_horario_citado");
    for (const m of new Set(citados)) {
      f.se(!horarioLivre(r, m), `horario_nao_livre:${HHMM(m)}`);
    }
    return f.lista;
  },
};
