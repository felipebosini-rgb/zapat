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
  AtendimentoDoDia,
  BalancoDoMes,
  CategoriaLida,
  ContaAvulsaAberta,
  DadosLancar,
  DadosPagarContaAvulsa,
  DadosPagarContaFixa,
  DadosReceberAtendimento,
  EstadoDoLancamento,
  Financeiro,
  FixaPaga,
  FixaPorPagar,
  LancamentoLido,
  MotivoDesfazer,
  MotivoLancar,
  OpcoesFinanceiro,
  ResultadoDesfazer,
  ResultadoLancar,
  ResumoDoMes,
  TaxaGravada,
} from "./financeiro.ts";
export { criarFinanceiro, ErroFinanceiro } from "./financeiro.ts";
export type {
  CategoriaDoDono,
  ContaAvulsaLida,
  ContaFixaLida,
  DadosContaAvulsa,
  DadosContaFixa,
  DadosTaxas,
  FinanceiroCadastros,
  MotivoCategoria,
  MotivoContaAvulsa,
  MotivoContaFixa,
  OpcoesFinanceiroCadastros,
  ResultadoCategoria,
  ResultadoContaAvulsa,
  ResultadoContaFixa,
  ResultadoSalvarTaxas,
  SituacaoContaAvulsa,
} from "./financeiro-cadastros.ts";
export { criarFinanceiroCadastros } from "./financeiro-cadastros.ts";
export type {
  FinanceiroDia,
  HojeDoFinanceiro,
  OpcoesFinanceiroDia,
} from "./financeiro-dia.ts";
export { criarFinanceiroDia } from "./financeiro-dia.ts";
export type {
  DadosAprovacao,
  DadosRegrasDoServico,
  FiltroOrcamentos,
  FotoDoOrcamento,
  FotoLida,
  OpcoesOrcamentosPainel,
  OrcamentoDaLista,
  OrcamentoDetalhe,
  OrcamentosPainel,
  RegrasDeOrcamento,
  RespostaDoOrcamento,
  ResultadoAprovacao,
  ResultadoDecisao,
  ResultadoRegrasDoServico,
  ResultadoSalvarRegras,
} from "./orcamentos-painel.ts";
export { criarOrcamentosPainel, ErroOrcamentosPainel } from "./orcamentos-painel.ts";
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
export { executorPadrao } from "./pool.ts";
export type {
  AgendamentoDoCliente,
  DadosProposta,
  DestinoProposta,
  HorarioDaSecretaria,
  OpcoesSecretariaAgenda,
  PagamentoDaReserva,
  PropostaAberta,
  ReservaDoCliente,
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
export type {
  DadosPedidoOrcamento,
  FotoRecebida,
  NovidadeDeOrcamento,
  OpcoesSecretariaOrcamentos,
  OrcamentoDoCliente,
  RegraDePreco,
  ResultadoDesconto,
  ResultadoMensagemComFoto,
  ResultadoPedidoOrcamento,
  ResultadoResposta,
  SecretariaOrcamentos,
  SituacaoDaNovidade,
  ValoresLiberados,
} from "./secretaria-orcamentos.ts";
export { criarSecretariaOrcamentos, ErroSecretariaOrcamentos } from "./secretaria-orcamentos.ts";
