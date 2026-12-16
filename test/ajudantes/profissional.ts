import type pg from "pg";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { contaComSenha } from "./acesso.ts";
import {
  type Ambiente,
  inserirAgendamento,
  inserirBloqueio,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./agenda.ts";
import { criarConta } from "./banco.ts";

/** Ferramentas dos testes do módulo de vários funcionários (login do profissional). */

/**
 * Conta de funcionário ligada a um profissional. `senha: null` = convite pendente (sem senha).
 * O vínculo é gravado como dono do banco (a aplicação só liga pelas funções do schema plataforma).
 */
export async function contaDeProfissional(
  dono: pg.Client,
  o: {
    email: string;
    empresaId: EmpresaId;
    profissionalId: string | null;
    nome?: string;
    senha?: string | null;
    /** Hash literal (ex.: HASH_EXEMPLO, o que `abrirSessaoDe` confere). Prevalece sobre `senha`. */
    senhaHash?: string | null;
    ativo?: boolean;
  },
): Promise<string> {
  const base = {
    email: o.email,
    empresaId: o.empresaId,
    papel: "funcionario" as const,
    nome: o.nome ?? "Funcionária",
    ...(o.ativo === undefined ? {} : { ativo: o.ativo }),
  };
  const id =
    o.senhaHash !== undefined || o.senha === null
      ? await criarConta(dono, { ...base, senhaHash: o.senhaHash ?? null })
      : await contaComSenha(dono, { ...base, ...(o.senha ? { senha: o.senha } : {}) });
  if (o.profissionalId !== null) {
    await dono.query("UPDATE plataforma.contas SET profissional_id = $1 WHERE id = $2", [
      o.profissionalId,
      id,
    ]);
  }
  return id;
}

export interface Equipe {
  readonly empresa: EmpresaId;
  readonly servico: string;
  /** Profissional A e o que está marcado para ele. */
  readonly a: string;
  readonly b: string;
  readonly agA: string;
  readonly agB: string;
  readonly blqA: string;
  readonly blqB: string;
}

/** Dia dos dados semeados (terça-feira, dentro do funcionamento). */
export const DIA_EQUIPE = "2027-01-05";
/** "Agora" fixo dos testes de banco (antes do dia da equipe). */
export const AGORA_EQUIPE = sp("2027-01-01", "08:00");

/**
 * Dois profissionais (A e B) na mesma empresa, o mesmo serviço, e para cada um um agendamento
 * (A: 10:00; B: 11:00) e um compromisso pessoal (A: 14:00; B: 15:00) no `dia` (padrão `DIA_EQUIPE`).
 */
export async function semearEquipe(
  ag: Ambiente,
  empresa?: EmpresaId,
  nomes: { a?: string; b?: string } = {},
  dia: string = DIA_EQUIPE,
): Promise<Equipe> {
  const emp = empresa ?? (await semearEmpresa(ag, { nome: "Salão da Ju" }));
  const servico = await semearServico(ag, emp, {
    nome: "Corte",
    duracaoMin: 30,
    precoCentavos: 7777,
  });
  const a = await semearProfissional(ag, emp, { nome: nomes.a ?? "Ana", servicos: [servico] });
  const b = await semearProfissional(ag, emp, { nome: nomes.b ?? "Beto", servicos: [servico] });
  const agA = await inserirAgendamento(ag, {
    empresa: emp,
    profissional: a,
    servico,
    inicio: sp(dia, "10:00"),
    fim: sp(dia, "10:30"),
    cliente: "Cliente da Ana",
    preco: 7777,
  });
  const agB = await inserirAgendamento(ag, {
    empresa: emp,
    profissional: b,
    servico,
    inicio: sp(dia, "11:00"),
    fim: sp(dia, "11:30"),
    cliente: "Cliente do Beto",
    preco: 7777,
  });
  const blqA = await inserirBloqueio(ag, {
    empresa: emp,
    profissional: a,
    inicio: sp(dia, "14:00"),
    fim: sp(dia, "15:00"),
    titulo: "Dentista da Ana",
  });
  const blqB = await inserirBloqueio(ag, {
    empresa: emp,
    profissional: b,
    inicio: sp(dia, "15:00"),
    fim: sp(dia, "16:00"),
    titulo: "Segredo do Beto",
  });
  return { empresa: emp, servico, a, b, agA, agB, blqA, blqB };
}
