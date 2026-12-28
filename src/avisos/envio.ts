import type { AvisosEmail, Reserva } from "../db/avisos-email.ts";
import {
  type CodigoDeEncerramento,
  ENVIOS_POR_CHAMADA_MAX,
  INTERVALO_DO_LACO_MS,
  PRAZO_ENVIO_MS,
} from "../dominio/avisos.ts";
import {
  type ContaDoAviso,
  contaRecebeAgora,
  situacaoDoProblema,
} from "../dominio/avisos-pagamento.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { EnviadorEmail, MensagemEmail } from "../email/enviador.ts";
import {
  type FatoDaConta,
  modeloContaMercadoPago,
  modeloMudancaDeDinheiro,
  modeloSecretariaLigada,
} from "../email/modelos.ts";

/**
 * O envio dos avisos de e-mail (fatia 2.1c-1, PR B; mudanças de dinheiro, primeira ligação e conta do
 * Mercado Pago, B2a PR C). Um aviso de cada vez: reserva (uma transação), lê a conta do MP (se for aviso
 * dela) e envia FORA de transação, e registra o resultado. Nunca rejeita: qualquer erro vira log com
 * código. O log só leva ids, códigos e contagens (nunca endereço, nome, assunto, linha da mudança, rótulo
 * da conta nem mensagem de erro).
 */

type Campos = Record<string, string | number | boolean>;

export interface LogDeAvisos {
  info(campos: Campos, msg: string): void;
  warn(campos: Campos, msg: string): void;
  error(campos: Campos, msg: string): void;
}

export interface ResumoDeEnvio {
  readonly enviados: number;
  readonly falhas: number;
}

/**
 * A conta do MP como está agora, pela conexão do aviso. `null`: a conexão não é desta empresa (o aviso
 * encerra). Quem chama é a montagem (`src/web/servidor.ts`), com a fachada do pagamento.
 */
export type LeitorDaConta = (
  empresaId: EmpresaId,
  conexaoId: string,
) => Promise<ContaDoAviso | null>;

export interface EnvioDeAvisos {
  enviarDaEmpresa(empresaId: EmpresaId): Promise<ResumoDeEnvio>;
  rodada(): Promise<ResumoDeEnvio>;
  iniciar(): void;
  parar(): Promise<void>;
}

const ZERO: ResumoDeEnvio = { enviados: 0, falhas: 0 };

/** "27/01/2027", no fuso da empresa: o dia de um prazo (a hora não entra). */
export function diaDoAviso(instante: Date, fuso: string): string {
  return quandoDoAviso(instante, fuso).split(" às ")[0] ?? "";
}

/** "05/01/2027 às 09:30", no fuso da empresa. */
export function quandoDoAviso(instante: Date, fuso: string): string {
  const partes = new Intl.DateTimeFormat("pt-BR", {
    timeZone: fuso,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instante);
  const valor = (tipo: string): string => partes.find((p) => p.type === tipo)?.value ?? "";
  return `${valor("day")}/${valor("month")}/${valor("year")} às ${valor("hour")}:${valor("minute")}`;
}

/** O desfecho de um aviso reservado. `descartado` e `sem_efeito` não contam nem como enviado nem como falha. */
type Desfecho = "enviado" | "falha" | "prazo" | "descartado" | "encerrado" | "sem_efeito";

type AvisoReservado = Extract<Reserva, { tipo: "enviar" | "enviar_ligada" | "enviar_pagamento" }>;

export function criarEnvioDeAvisos(deps: {
  fila: AvisosEmail;
  enviador: EnviadorEmail;
  urlBase: string;
  relogio: () => Date;
  log: LogDeAvisos;
  prazoEnvioMs?: number;
  intervaloMs?: number;
  contaDoAviso?: LeitorDaConta;
}): EnvioDeAvisos {
  const { fila, enviador, urlBase, relogio, log } = deps;
  const contaDoAviso = deps.contaDoAviso;
  const prazoEnvioMs = deps.prazoEnvioMs ?? PRAZO_ENVIO_MS;
  const intervaloMs = deps.intervaloMs ?? INTERVALO_DO_LACO_MS;

  let parado = false;
  let iniciado = false;
  let emRodada = false;
  let laco: ReturnType<typeof setTimeout> | undefined;
  const emCurso = new Set<Promise<unknown>>();

  /** Acompanha uma operação em curso, para `parar` esperar por ela. */
  function acompanhar<T>(operacao: () => Promise<T>): Promise<T> {
    const promessa = operacao();
    emCurso.add(promessa);
    return promessa.finally(() => {
      emCurso.delete(promessa);
    });
  }

  async function esperarEmCurso(): Promise<void> {
    while (emCurso.size > 0) {
      await Promise.allSettled([...emCurso]);
    }
  }

  /** Envio contra o prazo. A promessa do envio nunca rejeita; um resultado que chega depois é descartado. */
  function enviarComPrazo(mensagem: MensagemEmail): Promise<"enviado" | "falha" | "prazo"> {
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    const envio = Promise.resolve()
      .then(() => enviador.enviar(mensagem))
      .then(
        () => "enviado" as const,
        () => "falha" as const,
      );
    const prazo = new Promise<"prazo">((resolver) => {
      temporizador = setTimeout(() => resolver("prazo"), prazoEnvioMs);
      temporizador.unref();
    });
    return Promise.race([envio, prazo]).finally(() => {
      clearTimeout(temporizador);
      envio.catch(() => {});
    });
  }

  /**
   * Grava o resultado de um envio. Se a gravação der erro, registra no log só os campos
   * do aviso (sem o texto do erro) e tenta de novo, na hora; se der erro de novo, o erro sobe e a
   * chamada termina como antes (o log de `erro_interno` em `enviarDaEmpresaSeguro`).
   */
  async function gravarResultado(campos: Campos, gravar: () => Promise<boolean>): Promise<boolean> {
    try {
      return await gravar();
    } catch {
      log.error({ ...campos, codigo: "registro_falhou" }, "registro do resultado do aviso falhou");
      return gravar();
    }
  }

  /** Envia a mensagem de um aviso e grava o resultado. O log leva só os campos do aviso e o código. */
  async function enviarEGravar(
    empresaId: EmpresaId,
    campos: Campos & { avisoId: string; tentativa: number },
    rotulo: string,
    mensagem: MensagemEmail,
  ): Promise<Desfecho> {
    const resultado = await enviarComPrazo(mensagem);
    if (resultado === "enviado") {
      const gravou = await gravarResultado(campos, () =>
        fila.registrarEnviado(empresaId, campos.avisoId, campos.tentativa, relogio()),
      );
      if (!gravou) {
        log.warn({ ...campos, codigo: "registro_descartado" }, "registro de envio descartado");
        return "descartado";
      }
      log.info(campos, `${rotulo} enviado`);
      return "enviado";
    }
    const codigo = resultado === "prazo" ? "prazo" : "falha_envio";
    const gravou = await gravarResultado(campos, () =>
      fila.registrarFalha(empresaId, campos.avisoId, campos.tentativa, codigo, relogio()),
    );
    if (!gravou) {
      log.warn({ ...campos, codigo: "registro_descartado" }, "registro de falha descartado");
      return "descartado";
    }
    log.warn({ ...campos, codigo }, `falha ao enviar ${rotulo}`);
    return resultado;
  }

  async function enviarUm(empresaId: EmpresaId, r: AvisoReservado): Promise<Desfecho> {
    if (r.tipo === "enviar_pagamento") {
      return enviarDeConta(empresaId, r);
    }
    // Cada variante tem o seu modelo (o aviso de mudança e o da primeira ligação).
    const mensagem =
      r.tipo === "enviar"
        ? modeloMudancaDeDinheiro({
            para: r.para,
            nome: r.nomeDoDono,
            autorNome: r.autorNome,
            quando: quandoDoAviso(r.criadoEm, r.fuso),
            linhas: r.linhas,
            painelUrlBase: urlBase,
          })
        : modeloSecretariaLigada({
            para: r.para,
            nome: r.nomeDoDono,
            quando: quandoDoAviso(r.criadoEm, r.fuso),
            conteudo: r.conteudo,
            painelUrlBase: urlBase,
          });
    // O log do aviso de ligação não leva id de mudança (ele não tem).
    const campos =
      r.tipo === "enviar"
        ? { empresaId, avisoId: r.avisoId, mudancaId: r.mudancaId, tentativa: r.tentativa }
        : { empresaId, avisoId: r.avisoId, tentativa: r.tentativa };
    return enviarEGravar(
      empresaId,
      { ...campos, avisoId: r.avisoId, tentativa: r.tentativa },
      r.tipo === "enviar" ? "aviso de mudança" : "aviso de ligação",
      mensagem,
    );
  }

  /**
   * Lê a conta do MP pela conexão do aviso, fora de transação. Se a leitura lança, o resultado é
   * `indisponivel` (o aviso sai sem a conta: a mudança já aconteceu). Sem leitor, também.
   */
  async function lerConta(
    empresaId: EmpresaId,
    r: Extract<AvisoReservado, { tipo: "enviar_pagamento" }>,
  ): Promise<ContaDoAviso | "indisponivel" | null> {
    if (contaDoAviso === undefined) {
      return "indisponivel";
    }
    const ler = contaDoAviso;
    try {
      // A função assíncrona transforma também o erro síncrono do leitor em rejeição.
      return await (async () => ler(empresaId, r.conteudo.conexaoId))();
    } catch {
      log.warn(
        { empresaId, avisoId: r.avisoId, tentativa: r.tentativa, codigo: "conta_indisponivel" },
        "leitura da conta do aviso falhou",
      );
      return "indisponivel";
    }
  }

  /** Encerra um aviso de conta do MP sem envio: `mudanca_invalida` (conta de outra empresa) ou `sem_efeito`. */
  async function encerrarSemEnvio(
    empresaId: EmpresaId,
    r: Extract<AvisoReservado, { tipo: "enviar_pagamento" }>,
    codigo: CodigoDeEncerramento,
  ): Promise<Desfecho> {
    const campos = { empresaId, avisoId: r.avisoId, tentativa: r.tentativa };
    const gravou = await gravarResultado(campos, () =>
      fila.registrarEncerrado(empresaId, r.avisoId, r.tentativa, codigo),
    );
    if (!gravou) {
      log.warn({ ...campos, codigo: "registro_descartado" }, "registro de encerramento descartado");
      return "descartado";
    }
    if (codigo === "sem_efeito") {
      log.info({ ...campos, codigo }, "aviso encerrado sem envio");
      return "sem_efeito";
    }
    log.warn({ ...campos, codigo }, "aviso encerrado sem envio");
    return "encerrado";
  }

  /** O aviso de conta do MP: a conta é lida agora, e o que ela diz decide se sai e o que diz. */
  async function enviarDeConta(
    empresaId: EmpresaId,
    r: Extract<AvisoReservado, { tipo: "enviar_pagamento" }>,
  ): Promise<Desfecho> {
    const conta = await lerConta(empresaId, r);
    if (conta === null) {
      return encerrarSemEnvio(empresaId, r, "mudanca_invalida");
    }
    const { conteudo } = r;
    const rotulo = conta === "indisponivel" ? null : conta.rotulo;
    // Quem recebe agora, na hora do envio: o aviso de ligada e de trocada só afirma o destino se isso vale.
    const recebe = contaRecebeAgora(conta);
    let fato: FatoDaConta;
    switch (conteudo.evento) {
      case "ligada":
        fato = { tipo: "ligada", autorNome: conteudo.autorNome, recebe };
        break;
      case "trocada":
        fato = {
          tipo: "trocada",
          autorNome: conteudo.autorNome,
          contaAnterior: conteudo.contaAnterior,
          recebe,
        };
        break;
      case "desligada":
        fato = { tipo: "desligada", autorNome: conteudo.autorNome };
        break;
      case "problema": {
        // A conta ainda diz o problema? Se a pessoa já religou, trocou ou desligou, não sai nada.
        const situacao = situacaoDoProblema(conta, relogio());
        if (situacao.tipo === "sem_efeito") {
          return encerrarSemEnvio(empresaId, r, "sem_efeito");
        }
        if (situacao.tipo === "geral") {
          fato = { tipo: "problema_geral" };
        } else if (situacao.tipo === "parou") {
          fato = { tipo: "parou" };
        } else {
          fato = {
            tipo: "vai_parar",
            ate: situacao.ate === null ? null : diaDoAviso(situacao.ate, r.fuso),
          };
        }
        break;
      }
    }
    const mensagem = modeloContaMercadoPago({
      para: r.para,
      nome: r.nomeDoDono,
      empresaNome: r.empresaNome,
      quando: quandoDoAviso(r.criadoEm, r.fuso),
      contaNumero: conteudo.contaNumero,
      rotulo,
      fato,
      painelUrlBase: urlBase,
    });
    return enviarEGravar(
      empresaId,
      { empresaId, avisoId: r.avisoId, tentativa: r.tentativa },
      "aviso de pagamento",
      mensagem,
    );
  }

  async function enviarDaEmpresaSeguro(empresaId: EmpresaId): Promise<ResumoDeEnvio> {
    if (parado) {
      return ZERO;
    }
    return acompanhar(async () => {
      let enviados = 0;
      let falhas = 0;
      let envios = 0;
      try {
        while (!parado && envios < ENVIOS_POR_CHAMADA_MAX) {
          const r = await fila.reservarProximo(empresaId, relogio());
          if (r.tipo === "nada") {
            break;
          }
          if (r.tipo === "encerrado") {
            falhas += 1;
            log.warn(
              { empresaId, avisoId: r.avisoId, codigo: r.codigo },
              "aviso encerrado sem envio",
            );
            continue;
          }
          envios += 1;
          const resultado = await enviarUm(empresaId, r);
          if (resultado === "enviado") {
            enviados += 1;
          } else if (resultado !== "descartado" && resultado !== "sem_efeito") {
            falhas += 1;
          }
          // D37: um envio que passou do prazo encerra a chamada desta empresa. Os outros
          // avisos dela ficam para a próxima passada; a rodada segue para a empresa seguinte.
          if (resultado === "prazo") {
            break;
          }
        }
      } catch {
        log.error({ empresaId, codigo: "erro_interno" }, "envio de avisos interrompido");
      }
      return { enviados, falhas };
    });
  }

  async function rodadaSegura(): Promise<ResumoDeEnvio> {
    if (parado || emRodada) {
      return ZERO;
    }
    emRodada = true;
    try {
      return await acompanhar(async () => {
        let total: ResumoDeEnvio = ZERO;
        let empresas: EmpresaId[] = [];
        try {
          empresas = await fila.empresasParaAvisos();
        } catch {
          log.error({ codigo: "erro_interno" }, "não foi possível listar as empresas com avisos");
          return ZERO;
        }
        for (const empresaId of empresas) {
          if (parado) {
            break;
          }
          const r = await enviarDaEmpresaSeguro(empresaId);
          total = { enviados: total.enviados + r.enviados, falhas: total.falhas + r.falhas };
        }
        return total;
      });
    } finally {
      emRodada = false;
    }
  }

  async function rodadaDoLaco(): Promise<void> {
    await rodadaSegura().catch(() => ZERO);
    agendar();
  }

  function agendar(): void {
    if (parado) {
      return;
    }
    laco = setTimeout(() => {
      laco = undefined;
      void rodadaDoLaco();
    }, intervaloMs);
    laco.unref();
  }

  return {
    enviarDaEmpresa: enviarDaEmpresaSeguro,
    rodada: rodadaSegura,

    iniciar() {
      if (iniciado || parado) {
        return;
      }
      iniciado = true;
      void rodadaDoLaco();
    },

    async parar() {
      parado = true;
      if (laco !== undefined) {
        clearTimeout(laco);
        laco = undefined;
      }
      await esperarEmCurso();
    },
  };
}
