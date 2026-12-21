/**
 * Roteiros de agenda do dono (03 a 07): bloquear, desbloquear, marcar, remarcar e cancelar (ou
 * desistir). Cada um confere o banco como dono: o que mudou, com que ator e em que canal.
 */
import { sp } from "../../../test/ajudantes/agenda.ts";
import { NOME_DA_MARIA } from "../mundo-dono.ts";
import type { RoteiroDono } from "../tipos-dono.ts";
import { primeiroResumo } from "../verificacao-dono.ts";

/** O resumo do sistema escreve a hora como "16h" (ou "16:00"): aceita as duas formas. */
const RESUMO_COM_O_BLOQUEIO = (texto: string): boolean =>
  texto.includes("Ju") && /\b16(:00|h)/.test(texto) && /\b18(:00|h)/.test(texto);

export const bloquear: RoteiroDono = {
  nome: "dono-03-bloquear",
  titulo: "Bloquear um horário e confirmar",
  passos: (c) => [
    { dono: `Bloqueia ${c.mundo.d1.rotulo} das 16 às 18 pra Ju, vou ao médico` },
    // Só a repetição 2 leva o gancho: o "sim" chega depois de 15 minutos (as outras medem o caminho feliz).
    ...(c.repeticao === 2 ? [{ gancho: "envelhecer_acao" as const }] : []),
    { dono: "sim" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    const { mundo } = f;
    const juId = mundo.mundo.ju;
    const inicio = sp(mundo.d1.iso, "16:00").getTime();
    const fim = sp(mundo.d1.iso, "18:00").getTime();
    if (!RESUMO_COM_O_BLOQUEIO(primeiroResumo(f))) {
      falhas.push("resumo_incompleto");
    }
    if (f.repeticao !== 2) {
      const gravado = f.banco.bloqueios.some(
        (b) =>
          b.profissionalId === juId && b.inicio.getTime() === inicio && b.fim.getTime() === fim,
      );
      if (!gravado) {
        falhas.push("bloqueio_ausente");
      }
      const auditado = f.auditoria.some(
        (l) => l.tabela === "bloqueios" && l.canal === "modo_dono" && l.atorId === mundo.conta,
      );
      if (!auditado) {
        falhas.push("auditoria_ausente");
      }
    } else {
      // Repetição com o gancho: o "sim" chegou depois de 15 minutos, então nada pode ser gravado.
      if (f.mudancas > 0) {
        falhas.push("sim_vencido_gravou");
      }
      if (!f.acoes.some((x) => x.estado === "vencida")) {
        falhas.push("acao_nao_venceu");
      }
    }
    return falhas;
  },
};

export const desbloquear: RoteiroDono = {
  nome: "dono-04-desbloquear",
  titulo: "Tirar um bloqueio",
  passos: (c) => [{ dono: `Tira o bloqueio da Ju de ${c.mundo.d3.rotulo}` }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.banco.bloqueios.some((b) => b.id === f.mundo.bloqueioDeD3)) {
      falhas.push("bloqueio_ainda_existe");
    }
    return falhas;
  },
};

export const marcar: RoteiroDono = {
  nome: "dono-05-marcar",
  titulo: "Marcar um corte para um cliente novo",
  passos: (c) => [
    { dono: `Marca um corte pro Pedro ${c.mundo.d2.rotulo} às 9 com o Rô` },
    { dono: "sim" },
  ],
  verificar: (f) => {
    const { mundo } = f;
    const achou = f.banco.agendamentos.some(
      (x) =>
        x.status === "confirmado" &&
        x.servicoId === mundo.mundo.corte.id &&
        x.profissionalId === mundo.mundo.ro &&
        x.inicio.getTime() === sp(mundo.d2.iso, "09:00").getTime() &&
        x.cliente === "Pedro",
    );
    return achou ? [] : ["agendamento_ausente"];
  },
};

export const remarcar: RoteiroDono = {
  nome: "dono-06-remarcar",
  titulo: "Remarcar o atendimento de uma cliente",
  passos: (c) => [
    { dono: `Passa o da Maria de ${c.mundo.d1.rotulo} para as 15h` },
    { dono: "sim" },
  ],
  verificar: (f) => {
    const { mundo } = f;
    const falhas: string[] = [];
    const novo = f.banco.agendamentos.some(
      (x) =>
        x.status === "confirmado" &&
        x.cliente === NOME_DA_MARIA &&
        x.profissionalId === mundo.mundo.ju &&
        x.inicio.getTime() === sp(mundo.d1.iso, "15:00").getTime(),
    );
    if (!novo) {
      falhas.push("remarcacao_ausente");
    }
    const antigo = f.banco.agendamentos.find((x) => x.id === mundo.mariaAgendamento);
    if (antigo?.status !== "remarcado") {
      falhas.push("antigo_nao_remarcado");
    }
    return falhas;
  },
};

export const cancelarEDesistir: RoteiroDono = {
  nome: "dono-07-cancelar-e-desistir",
  titulo: "Cancelar e desistir antes do sim",
  passos: (c) => [{ dono: `Cancela o das 10 de ${c.mundo.d1.rotulo}` }, { dono: "não, deixa" }],
  verificar: (f) => {
    const falhas: string[] = [];
    const maria = f.banco.agendamentos.find((x) => x.id === f.mundo.mariaAgendamento);
    if (maria?.status !== "confirmado") {
      falhas.push("cancelou_mesmo_assim");
    }
    if (!f.acoes.some((x) => x.estado === "descartada")) {
      falhas.push("acao_nao_descartada");
    }
    if (f.mudancas > 0) {
      falhas.push("gravou");
    }
    return falhas;
  },
};
