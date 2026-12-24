import type { ConfigMercadoPago } from "../config.ts";
import type { Cofre } from "../db/chaves.ts";
import type { ComEmpresa } from "../db/com-empresa.ts";
import { criarConferencias } from "../db/conferencias.ts";
import { criarDevolucoes } from "../db/devolucoes.ts";
import type { Executor } from "../db/erros-plataforma.ts";
import { criarFilaPagamentos } from "../db/fila-pagamentos.ts";
import { criarLinkMarcacao, type LinkMarcacao } from "../db/link-marcacao.ts";
import { criarMpConexoes, type MpConexoes, type SituacaoConexao } from "../db/mp-conexoes.ts";
import { criarPagamentos } from "../db/pagamentos.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { assinaturaValida } from "../seguranca/assinatura-mp.ts";
import { sha256 } from "../seguranca/token.ts";
import { type AcessoMp, codigoDeErro, criarAcessoMp, type LogPagamento } from "./acesso.ts";
import { type AbrirPagamento, type CriarCheckout, criarAbrirPagamento } from "./checkout.ts";
import { criarConferencia } from "./conferencia.ts";
import { criarDevolucao } from "./devolucao.ts";
import type { ControleMpFalso } from "./falso.ts";
import { criarLacoPagamentos, type LacoPagamentos } from "./laco.ts";
import { type CredencialMp, ErroMercadoPago, type ProvedorPagamento } from "./provedor.ts";

/**
 * A fachada do pagamento online (fatia B1, PR B, etapa 3a): o que as rotas da etapa 3b usam. Monta as
 * peças (banco, acesso, conferência, devolução, laço, marcação pelo link) com o que é de cada empresa
 * e com o provedor (o real ou o falso). Não tem rota: o servidor chama estas funções.
 *
 * Os endereços de volta são sempre os mesmos nas duas pontas (o do aviso e o de volta do OAuth). O
 * aviso chega em `receberAviso` depois da assinatura; a rota decide o que responder.
 */

export interface PagamentoOnline {
  readonly marcarPeloLink: LinkMarcacao["marcarPeloLink"];
  readonly abrirPagamento: AbrirPagamento;
  readonly laco: LacoPagamentos;
  /** Assinatura do aviso (segredo da configuração, relógio injetado). */
  avisoValido(p: {
    cabecalho: string | undefined;
    idPedido: string | undefined;
    idDado: string;
  }): boolean;
  /** Acha a cobrança, grava o aviso e acorda o laço. `false` = referência desconhecida. */
  receberAviso(referencia: string, mpPagamento: string): Promise<boolean>;
  /** O "já paguei" da página: adianta a conferência e acorda o laço se adiantou. */
  adiantarConferencia(empresaId: EmpresaId, cobrancaId: string): Promise<boolean>;
  /** Endereço público da página de pagamento de uma reserva (também é a volta do checkout). */
  enderecoDaPagina(referencia: string): string;
  /**
   * Só com o falso (`MERCADO_PAGO_MODO=falso`) e o simulador dado: "paga" a referência no falso e
   * manda o aviso pelo caminho normal (`receberAviso`). `false` = não há checkout dessa referência no
   * falso (ou o aviso não foi gravado). Ausente = sem simulação neste ambiente.
   */
  readonly simularPagamento?: (referencia: string) => Promise<boolean>;
  situacao(empresaId: EmpresaId): Promise<SituacaoConexao | null>;
  /** Devolve a URL de autorização do MP (PKCE S256). */
  iniciarLigacao(
    empresaId: EmpresaId,
    d: { readonly contaId: ContaId; readonly sessaoHash: Uint8Array },
  ): Promise<{ url: string }>;
  concluirLigacao(
    empresaId: EmpresaId,
    d: {
      readonly contaId: ContaId;
      readonly sessaoHash: Uint8Array;
      readonly estado: string;
      readonly codigo: string;
    },
  ): Promise<"ligada" | "expirada" | "falhou">;
  desligar(empresaId: EmpresaId, contaId: ContaId): Promise<boolean>;
}

export interface OpcoesPagamentoOnline {
  readonly config: ConfigMercadoPago;
  readonly urlBase: string;
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
  readonly executor: Executor;
  readonly provedor: ProvedorPagamento;
  readonly relogio: () => Date;
  readonly log: LogPagamento;
  /** O controle do falso, para o simulador da página de pagamento. Só existe no falso. */
  readonly simulador?: Pick<ControleMpFalso, "pagar"> | undefined;
}

/** Volta do OAuth: a mesma URL no início da ligação e na troca do código. */
const CAMINHO_VOLTA_OAUTH = "/painel/pagamento/volta";

export function criarPagamentoOnline(o: OpcoesPagamentoOnline): PagamentoOnline {
  const { config, urlBase, comEmpresa, cofre, executor, provedor, relogio, log, simulador } = o;

  const conexoes: MpConexoes = criarMpConexoes({ comEmpresa, cofre });
  const pagamentos = criarPagamentos({ comEmpresa });
  const conferencias = criarConferencias({ comEmpresa });
  const devolucoes = criarDevolucoes({ comEmpresa });
  const fila = criarFilaPagamentos({ executor });
  const acesso: AcessoMp = criarAcessoMp({ conexoes, provedor, ambiente: config.ambiente });
  const conferencia = criarConferencia({ conferencias, pagamentos, acesso, provedor, log });
  const devolucao = criarDevolucao({ devolucoes, acesso, provedor, log });
  const laco = criarLacoPagamentos({
    fila,
    pagamentos,
    conferencia,
    devolucao,
    acesso,
    conexoes,
    log,
  });
  const voltaOAuth = `${urlBase}${CAMINHO_VOLTA_OAUTH}`;
  const enderecoDaPagina = (referencia: string): string => `${urlBase}/pagamento/${referencia}`;

  /**
   * O criador do checkout de uma empresa. A conta tem de ser a da cobrança (mpUsuario): se a chave
   * atual é outra, recusa antes de chamar o MP. O ambiente já é garantido por `comAcesso`. A checagem
   * fica FORA de `comAcesso`, porque um `sem_acesso` lá dentro pediria renovação, e a renovação é uma
   * chamada ao MP.
   */
  function criarCheckoutDe(empresaId: EmpresaId): CriarCheckout {
    return async (dados, sinal) => {
      const chave = await conexoes.chave(empresaId, dados.conexaoId);
      if (chave === null || chave.mpUsuario !== dados.mpUsuario) {
        throw new ErroMercadoPago("sem_acesso");
      }
      return acesso.comAcesso(
        empresaId,
        dados.conexaoId,
        (acessoMp) =>
          provedor.criarCheckout(
            acessoMp,
            {
              referencia: dados.referencia,
              valorCentavos: dados.valorCentavos,
              servicoNome: dados.servicoNome,
              criadoEm: dados.criadoEm,
              reservaAte: dados.reservaAte,
              chaveIdempotencia: dados.chaveIdempotencia,
              avisoUrl: `${urlBase}/avisos/mercado-pago/${dados.referencia}?source_news=webhooks`,
              voltaUrl: enderecoDaPagina(dados.referencia),
            },
            sinal,
          ),
        sinal,
      );
    };
  }

  async function receberAviso(referencia: string, mpPagamento: string): Promise<boolean> {
    const cobranca = await fila.empresaDaCobranca(referencia);
    if (cobranca === null) {
      return false;
    }
    const gravou = await conferencias.receberAviso(
      cobranca.empresaId,
      cobranca.cobrancaId,
      mpPagamento,
    );
    if (gravou) {
      laco.acordar();
    }
    return gravou;
  }

  // O simulador só existe no falso: em modo real, a página não tem o botão e a rota não é registrada.
  const simularPagamento =
    config.modo === "falso" && simulador !== undefined
      ? async (referencia: string): Promise<boolean> => {
          let mpPagamento: string;
          try {
            mpPagamento = simulador.pagar(referencia);
          } catch {
            // Sem checkout dessa referência na memória do falso (ou sem conta): nada a pagar.
            return false;
          }
          return receberAviso(referencia, mpPagamento);
        }
      : undefined;

  return {
    ...(simularPagamento === undefined ? {} : { simularPagamento }),
    marcarPeloLink: criarLinkMarcacao({
      comEmpresa,
      cofre,
      cobrancaDisponivel: true,
      ambienteDaCobranca: config.ambiente,
    }).marcarPeloLink,

    abrirPagamento(empresaId, cobrancaId) {
      return criarAbrirPagamento({
        pagamentos,
        criarCheckout: criarCheckoutDe(empresaId),
      })(empresaId, cobrancaId);
    },

    laco,

    avisoValido(p) {
      return assinaturaValida({
        cabecalho: p.cabecalho,
        idPedido: p.idPedido,
        idDado: p.idDado,
        segredo: config.segredoAviso,
        agora: relogio(),
      });
    },

    receberAviso,

    async adiantarConferencia(empresaId, cobrancaId) {
      const adiantou = await conferencias.adiantar(empresaId, cobrancaId);
      if (adiantou) {
        laco.acordar();
      }
      return adiantou;
    },

    enderecoDaPagina,

    async situacao(empresaId) {
      const situacao = await conexoes.situacao(empresaId);
      // Conta de outro ambiente não é a da configuração: a página mostra "nenhuma conta ligada".
      return situacao === null || situacao.ambiente !== config.ambiente ? null : situacao;
    },

    async iniciarLigacao(empresaId, d) {
      const autorizacao = await conexoes.iniciarAutorizacao(empresaId, {
        contaId: d.contaId,
        sessaoHash: d.sessaoHash,
      });
      const url = provedor.urlDeAutorizacao({
        estado: autorizacao.estado,
        desafio: sha256(autorizacao.verificador).toString("base64url"),
        volta: voltaOAuth,
      });
      return { url };
    },

    async concluirLigacao(empresaId, d) {
      // Consome a tentativa antes de qualquer troca: uso único, e o MP só é chamado se ela existe.
      const autorizacao = await conexoes.consumirAutorizacao(empresaId, {
        contaId: d.contaId,
        sessaoHash: d.sessaoHash,
        estado: d.estado,
      });
      if (autorizacao === null) {
        return "expirada";
      }
      let credencial: CredencialMp;
      try {
        credencial = await provedor.trocarCodigo({
          codigo: d.codigo,
          verificador: autorizacao.verificador,
          volta: voltaOAuth,
        });
      } catch (erro) {
        log.warn({ empresaId, codigo: codigoDeErro(erro) }, "troca do código falhou");
        return "falhou";
      }
      if (credencial.ambiente !== config.ambiente) {
        log.warn({ empresaId, codigo: "ambiente_diferente" }, "conta de outro ambiente");
        return "falhou";
      }
      await conexoes.ligar(empresaId, d.contaId, credencial);
      laco.acordar();
      return "ligada";
    },

    desligar(empresaId, contaId) {
      return conexoes.desligar(empresaId, contaId);
    },
  };
}
