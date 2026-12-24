import type { FastifyBaseLogger } from "fastify";
import { criarArmazenamentoDeDisco } from "./armazenamento/fotos.ts";
import {
  lerConfigMercadoPago,
  lerConfigPainel,
  lerConfigSecretaria,
  lerFotosDir,
} from "./config.ts";
import { comEmpresa, executorPadrao, obterCofre, plataforma } from "./db/index.ts";
import { criarEnviador } from "./email/index.ts";
import { criarModoDonoDoAmbiente } from "./modo-dono/ambiente-dono.ts";
import type { LogPagamento } from "./pagamento/acesso.ts";
import { criarMercadoPagoFalso } from "./pagamento/falso.ts";
import { criarMercadoPago } from "./pagamento/mercado-pago.ts";
import { criarPagamentoOnline, type PagamentoOnline } from "./pagamento/online.ts";
import { criarSecretariaDoAmbiente } from "./secretaria/canal.ts";
import { cobrancaDaConversaDe } from "./secretaria/cobranca.ts";
import type { LogSecretaria } from "./secretaria/laco.ts";
import { lerProvedorChaveMestra } from "./seguranca/chave-mestra.ts";
import { criarServidor } from "./web/servidor.ts";

const config = lerConfigPainel();
// O Mercado Pago é tudo ou nada: uma configuração incompleta impede a partida, dizendo o nome que falta.
const configMercadoPago = lerConfigMercadoPago(process.env, config);
// Sem CHAVE_MESTRA válida o processo não sobe (falha fechada, em qualquer ambiente): sem ela não
// há como cifrar nem decifrar os dados dos clientes. A chave nunca entra em `config`.
lerProvedorChaveMestra(process.env);
// O log da secretária usa o logger do servidor (pino, com o REDACT), criado logo depois; o laço só
// registra ids, códigos e números, nunca texto de conversa.
let logDoServidor: FastifyBaseLogger | null = null;
const logSecretaria: LogSecretaria = {
  info: (campos, msg) => logDoServidor?.info(campos, msg),
  warn: (campos, msg) => logDoServidor?.warn(campos, msg),
  error: (campos, msg) => logDoServidor?.error(campos, msg),
};
// O link de "quero configurar" aponta para o painel (a mesma origem pública que os e-mails usam).
const modoDono = criarModoDonoDoAmbiente({
  log: logSecretaria,
  linkDeComecar: `${config.painelUrlBase}/painel/secretaria/comecar`,
});
// As fotos de orçamento: a MESMA pasta que a secretária usa (`criarSecretariaDoAmbiente` lê o mesmo
// `FOTOS_DIR`), para o dono ver no painel a foto que o cliente mandou. Em produção, sem `FOTOS_DIR`,
// não há armazenamento (o Object Storage entra na 1.6): a foto é recusada e o painel responde 404.
const pastaDasFotos = lerFotosDir(process.env);
// O pagamento online (cobrança na reserva). Sem configuração do Mercado Pago, fica desligado neste
// ambiente. Com `MERCADO_PAGO_MODO=falso` (só fora de produção), o falso em memória. O log segue o do
// servidor, como o da secretária: só ids, códigos e números.
const logPagamento: LogPagamento = {
  info: (campos, msg) => logDoServidor?.info(campos, msg),
  warn: (campos, msg) => logDoServidor?.warn(campos, msg),
  error: (campos, msg) => logDoServidor?.error(campos, msg),
};
// O falso só existe com `MERCADO_PAGO_MODO=falso`: no real não há falso nem controle para o simulador
// (`criarPagamentoOnline` só expõe a simulação com `modo === "falso"`, e a página não tem o botão).
const mercadoPagoFalso = configMercadoPago?.modo === "falso" ? criarMercadoPagoFalso() : null;
const mercadoPagoReal =
  configMercadoPago === null || configMercadoPago.modo === "falso"
    ? null
    : criarMercadoPago({
        clientId: configMercadoPago.clientId,
        clientSecret: configMercadoPago.clientSecret,
        ambiente: configMercadoPago.ambiente,
      });
const provedorDoPagamento = mercadoPagoFalso ?? mercadoPagoReal;
const pagamento: PagamentoOnline | null =
  configMercadoPago === null || provedorDoPagamento === null
    ? null
    : criarPagamentoOnline({
        config: configMercadoPago,
        urlBase: config.painelUrlBase,
        comEmpresa,
        cofre: obterCofre(),
        executor: executorPadrao,
        provedor: provedorDoPagamento,
        relogio: () => new Date(),
        log: logPagamento,
        simulador: mercadoPagoFalso?.controle,
      });
// A secretária e o Modo Dono só existem com ANTHROPIC_API_KEY; sem ela o painel sobe normalmente e o
// simulador diz "A secretária está desligada neste ambiente.". No simulador a saída não faz nada (a
// página lê as mensagens gravadas); na 1.4 o WhatsApp liga aqui.
// A secretária é montada depois do pagamento: a conversa precisa da cobrança para reservar serviço pago.
// Sem Mercado Pago configurado, não há `cobranca` e serviço pago segue recusado, como antes. O Modo Dono
// não recebe a cobrança.
const cobrancaDaConversa = cobrancaDaConversaDe(configMercadoPago, pagamento);
const secretaria = criarSecretariaDoAmbiente({
  saida: { entregar: async () => {} },
  log: logSecretaria,
  ...(cobrancaDaConversa === undefined ? {} : { cobranca: cobrancaDaConversa }),
});
const app = await criarServidor({
  config,
  enviador: criarEnviador(config),
  plataforma,
  secretaria,
  modoDono,
  armazenamentoFotos: pastaDasFotos === null ? null : criarArmazenamentoDeDisco(pastaDasFotos),
  configSecretaria: lerConfigSecretaria(process.env),
  pagamento,
});

logDoServidor = app.log;

async function encerrar(): Promise<void> {
  // O laço dos avisos para já (nenhuma reserva nova), o servidor deixa de aceitar pedidos
  // e só então se espera o envio em curso (um envio termina ou expira no prazo de 60 s).
  const parada = app.painel.avisos.parar();
  // O laço do pagamento também para antes de fechar, e a espera vem depois (como os avisos).
  const paradaPagamento = app.painel.pagamento?.laco.parar();
  await app.close();
  await parada;
  await paradaPagamento;
  process.exit(0);
}
process.on("SIGINT", () => void encerrar());
process.on("SIGTERM", () => void encerrar());

await app.listen({ host: config.host, port: config.porta });
// O laço dos avisos de e-mail só sobe aqui: o servidor de teste (criarServidor) não inicia (D28).
app.painel.avisos.iniciar();
// O laço do pagamento só sobe aqui, depois de escutar (o servidor de teste não inicia nenhum laço).
app.painel.pagamento?.laco.iniciar();
