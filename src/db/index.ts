export type { ComEmpresa, OpcoesComEmpresa, Resultado, Transacao } from "./com-empresa.ts";
export { comEmpresa } from "./com-empresa.ts";
export type {
  AbrirSessaoEntrada,
  Credencial,
  CriarContaEntrada,
  CriarEmpresaEntrada,
  EmpresaListada,
  Executor,
  PapelConta,
  PapelCriavel,
  PedirRedefinicaoEntrada,
  Plataforma,
  RedefinicaoPedida,
  SessaoAberta,
  SessaoAtiva,
} from "./plataforma.ts";
export {
  criarPlataforma,
  ErroDadosInvalidos,
  ErroEmailJaCadastrado,
  ErroEmpresaInexistente,
  ErroPlataforma,
  ErroSemPermissao,
  plataforma,
} from "./plataforma.ts";
