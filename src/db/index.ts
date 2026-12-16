export type { Cofre, OpcoesCofre } from "./chaves.ts";
export { criarCofre, ErroCofre, obterCofre } from "./chaves.ts";
export type {
  ClienteAchado,
  ClienteLido,
  Clientes,
  EntradaCliente,
  OpcoesClientes,
} from "./clientes.ts";
export {
  acharOuCriarCliente,
  clientePorTelefone,
  criarClientes,
  ErroCliente,
} from "./clientes.ts";
export type { ComEmpresa, OpcoesComEmpresa, Resultado, Transacao } from "./com-empresa.ts";
export { comEmpresa } from "./com-empresa.ts";
export type {
  AbrirSessaoEntrada,
  Credencial,
  CriarContaEntrada,
  CriarEmpresaEntrada,
  EmpresaDoLink,
  EmpresaListada,
  Executor,
  LinkDaEmpresa,
  MarcacaoDoLink,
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
