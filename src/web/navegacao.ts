import type { LinkNav } from "./layout.ts";
import type { SessaoAtual } from "./sessao.ts";

/**
 * Links do cabeçalho do painel da empresa. Dono: Início, Financeiro, Pagamento (só com o pagamento
 * ligado neste ambiente), Empresa, Aparência, Serviços, Horários, Agenda, Profissionais, Link de
 * horários, Secretária. Administrador atuando numa empresa: o mesmo, mais "Empresas" para voltar à
 * administração, e sem "Pagamento" (a conta do Mercado Pago é do dono: a rota dá 403).
 * Funcionário: sem configuração, sem links.
 */
export function navegacaoDoPainel(
  sessao: SessaoAtual,
  pagamentoLigado: boolean,
): readonly LinkNav[] {
  if (sessao.papel === "funcionario") {
    return [];
  }
  const pagamento: readonly LinkNav[] =
    sessao.papel === "dono" && pagamentoLigado
      ? [{ texto: "Pagamento", href: "/painel/pagamento" }]
      : [];
  const configuracao: readonly LinkNav[] = [
    { texto: "Início", href: "/painel" },
    { texto: "Financeiro", href: "/painel/financeiro" },
    ...pagamento,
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
