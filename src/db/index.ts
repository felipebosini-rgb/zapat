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
export type {
  AgendamentoDoCliente,
  DadosProposta,
  DestinoProposta,
  HorarioDaSecretaria,
  OpcoesSecretariaAgenda,
  PropostaAberta,
  ResultadoConfirmacao,
  ResultadoProposta,
  ResultadoPropostaAlteracao,
  SecretariaAgenda,
  ServicoDaSecretaria,
} from "./secretaria-agenda.ts";
export { criarSecretariaAgenda, ErroSecretariaAgenda } from "./secretaria-agenda.ts";
export type {
  ConfigSecretaria,
  DadosConfigSecretaria,
  OpcoesSecretariaConfig,
  ResultadoSalvarConfig,
  SecretariaConfig,
} from "./secretaria-config.ts";
export {
  CONFIG_SECRETARIA_PADRAO,
  criarSecretariaConfig,
  ErroSecretariaConfig,
} from "./secretaria-config.ts";
export type {
  AjusteContadores,
  BlocoHistorico,
  Conversa,
  ConversaDeTeste,
  CustoDaConversa,
  EntradaConversa,
  MensagemDaConversa,
  MensagemPendente,
  OpcoesSecretariaConversas,
  ResultadoAbertura,
  ResultadoChamarDono,
  ResultadoMensagem,
  SecretariaConversas,
  TotaisDeCusto,
  UsoDoMes,
  Vez,
} from "./secretaria-conversas.ts";
export { contextoDe, criarSecretariaConversas, ErroSecretaria } from "./secretaria-conversas.ts";
