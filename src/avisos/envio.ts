import type { AvisosEmail, Reserva } from "../db/avisos-email.ts";
import { ENVIOS_POR_CHAMADA_MAX, INTERVALO_DO_LACO_MS, PRAZO_ENVIO_MS } from "../dominio/avisos.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { EnviadorEmail, MensagemEmail } from "../email/enviador.ts";
import { modeloMudancaDeDinheiro, modeloSecretariaLigada } from "../email/modelos.ts";

/**
 * O envio dos avisos de e-mail das mudanças de dinheiro (fatia 2.1c-1, PR B). Um aviso de cada vez:
 * reserva (uma transação), envia FORA de transação e registra o resultado. Nunca rejeita: qualquer
 * erro vira log com código. O log só leva ids, códigos e contagens (nunca endereço, nome, assunto,
 * linha da mudança nem mensagem de erro).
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

export interface EnvioDeAvisos {
  enviarDaEmpresa(empresaId: EmpresaId): Promise<ResumoDeEnvio>;
  rodada(): Promise<ResumoDeEnvio>;
  iniciar(): void;
  parar(): Promise<void>;
}

const ZERO: ResumoDeEnvio = { enviados: 0, falhas: 0 };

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

export function criarEnvioDeAvisos(deps: {
  fila: AvisosEmail;
  enviador: EnviadorEmail;
  urlBase: string;
  relogio: () => Date;
  log: LogDeAvisos;
  prazoEnvioMs?: number;
  intervaloMs?: number;
}): EnvioDeAvisos {
  const { fila, enviador, urlBase, relogio, log } = deps;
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

  async function enviarUm(
    empresaId: EmpresaId,
    r: Extract<Reserva, { tipo: "enviar" | "enviar_ligada" }>,
  ): Promise<"enviado" | "falha" | "prazo" | "descartado"> {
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
    const resultado = await enviarComPrazo(mensagem);
    // O log do aviso de ligação não leva id de mudança (ele não tem).
    const rotuloDoAviso = r.tipo === "enviar" ? "aviso de mudança" : "aviso de ligação";
    const campos =
      r.tipo === "enviar"
        ? { empresaId, avisoId: r.avisoId, mudancaId: r.mudancaId, tentativa: r.tentativa }
        : { empresaId, avisoId: r.avisoId, tentativa: r.tentativa };
    if (resultado === "enviado") {
      const gravou = await gravarResultado(campos, () =>
        fila.registrarEnviado(empresaId, r.avisoId, r.tentativa, relogio()),
      );
      if (!gravou) {
        log.warn({ ...campos, codigo: "registro_descartado" }, "registro de envio descartado");
        return "descartado";
      }
      log.info(campos, `${rotuloDoAviso} enviado`);
      return "enviado";
    }
    const codigo = resultado === "prazo" ? "prazo" : "falha_envio";
    const gravou = await gravarResultado(campos, () =>
      fila.registrarFalha(empresaId, r.avisoId, r.tentativa, codigo, relogio()),
    );
    if (!gravou) {
      log.warn({ ...campos, codigo: "registro_descartado" }, "registro de falha descartado");
      return "descartado";
    }
    log.warn({ ...campos, codigo }, `falha ao enviar ${rotuloDoAviso}`);
    return resultado;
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
          } else if (resultado !== "descartado") {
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
