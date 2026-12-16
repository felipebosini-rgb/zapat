/** Papéis de uma conta (iguais ao CHECK de plataforma.contas.papel). */
export const PAPEIS = ["admin_axiordos", "dono", "funcionario"] as const;

export type Papel = (typeof PAPEIS)[number];

export function ehPapel(valor: unknown): valor is Papel {
  return typeof valor === "string" && (PAPEIS as readonly string[]).includes(valor);
}

export class PapelInvalidoError extends Error {
  constructor() {
    super("Papel inválido");
    this.name = "PapelInvalidoError";
  }
}

export function parsePapel(valor: unknown): Papel {
  if (!ehPapel(valor)) {
    throw new PapelInvalidoError();
  }
  return valor;
}

/** Só o administrador Axiordos não pertence a uma empresa. */
export function papelTemEmpresa(papel: Papel): boolean {
  return papel !== "admin_axiordos";
}

export const ROTULO_PAPEL: Readonly<Record<Papel, string>> = {
  admin_axiordos: "Administrador Axiordos",
  dono: "Dono do negócio",
  funcionario: "Funcionário",
};
