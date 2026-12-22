import type { LinkNav } from "./layout.ts";
import type { SessaoAtual } from "./sessao.ts";

/**
 * Links do cabeçalho do painel da empresa. Dono: Início, Financeiro, Empresa, Aparência, Serviços, Horários, Agenda, Profissionais, Link de horários, Secretária.
 * Administrador atuando numa empresa: o mesmo, mais "Empresas" para voltar à administração.
 * Funcionário: sem configuração, sem links.
 */
export function navegacaoDoPainel(sessao: SessaoAtual): readonly LinkNav[] {
  if (sessao.papel === "funcionario") {
    return [];
  }
  const configuracao: readonly LinkNav[] = [
    { texto: "Início", href: "/painel" },
    { texto: "Financeiro", href: "/painel/financeiro" },
    { texto: "Empresa", href: "/painel/empresa" },
    { texto: "Aparência", href: "/painel/aparencia" },
    { texto: "Serviços", href: "/painel/servicos" },
    { texto: "Horários", href: "/painel/horarios" },
    { texto: "Agenda", href: "/painel/agenda" },
    { texto: "Profissionais", href: "/painel/profissionais" },
    { texto: "Link de horários", href: "/painel/link" },
    { texto: "Secretária", href: "/painel/secretaria" },
  ];
  if (sessao.papel === "admin_axiordos") {
    return [{ texto: "Empresas", href: "/admin" }, ...configuracao];
  }
  return configuracao;
}
