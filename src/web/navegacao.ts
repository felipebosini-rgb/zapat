import type { LinkNav } from "./layout.ts";
import type { SessaoAtual } from "./sessao.ts";

/**
 * Links do cabeçalho do painel da empresa. Dono: Início, Empresa, Serviços, Horários, Agenda, Profissionais.
 * Administrador atuando numa empresa: o mesmo, mais "Empresas" para voltar à administração.
 * Funcionário ligado a um profissional: só a própria agenda e os compromissos pessoais.
 * Funcionário sem vínculo: sem links.
 */
export function navegacaoDoPainel(sessao: SessaoAtual): readonly LinkNav[] {
  if (sessao.papel === "funcionario") {
    return sessao.profissionalId
      ? [
          { texto: "Minha agenda", href: "/painel/minha-agenda" },
          { texto: "Meus compromissos", href: "/painel/meus-compromissos" },
        ]
      : [];
  }
  const configuracao: readonly LinkNav[] = [
    { texto: "Início", href: "/painel" },
    { texto: "Empresa", href: "/painel/empresa" },
    { texto: "Serviços", href: "/painel/servicos" },
    { texto: "Horários", href: "/painel/horarios" },
    { texto: "Agenda", href: "/painel/agenda" },
    { texto: "Profissionais", href: "/painel/profissionais" },
  ];
  if (sessao.papel === "admin_axiordos") {
    return [{ texto: "Empresas", href: "/admin" }, ...configuracao];
  }
  return configuracao;
}
