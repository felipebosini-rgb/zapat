/**
 * Avisos de e-mail das mudanças de dinheiro (fatia 2.1c-1, PR B): constantes, regra de espera e o
 * texto da situação. Puro: não importa nada fora de `./`.
 */

/** Tentativas de envio por aviso (a 7ª reservada e sem resultado termina `falhou`, D23). */
export const TENTATIVAS_MAX = 7;
/** Minutos de espera depois da falha 1, 2, … 6 (a 7ª falha termina o aviso). */
export const ESPERAS_MIN = [5, 15, 60, 180, 360, 720] as const;
/** Minutos que a reserva segura o aviso enquanto o envio não termina (D24/D25). */
export const RESERVA_MIN = 10;
/** Prazo de um envio: passou disso, conta como `prazo` e o resultado que chegar depois é descartado. */
export const PRAZO_ENVIO_MS = 60_000;
/** Intervalo do laço que procura avisos vencidos (`iniciar`). */
export const INTERVALO_DO_LACO_MS = 5 * 60_000;
/** Envios por chamada de `enviarDaEmpresa` (D25): o resto fica para a próxima chamada. */
export const ENVIOS_POR_CHAMADA_MAX = 50;

export type CodigoDeFalhaDeEnvio = "falha_envio" | "prazo";
export type CodigoDeEncerramento =
  "empresa_inativa" | "sem_resposta" | "destinatario_inativo" | "mudanca_invalida" | "sem_efeito";

/** Minutos até a próxima tentativa depois da falha da tentativa `n` (1 a 6); `null` de 7 em diante (termina). */
export function esperaDepoisDaFalha(tentativa: number): number | null {
  if (!Number.isInteger(tentativa) || tentativa < 1 || tentativa > ESPERAS_MIN.length) {
    return null;
  }
  return ESPERAS_MIN[tentativa - 1] ?? null;
}

export type EstadoDoAviso = "pendente" | "enviado" | "falhou";

/**
 * Texto da situação do e-mail de uma mudança (D31 e D36: só contagem, sem nome nem endereço); `null`
 * sem aviso. Precedência: falhou, depois pendente, depois enviado.
 */
export function textoDoEmail(estados: readonly EstadoDoAviso[]): string | null {
  const n = estados.length;
  if (n === 0) {
    return null;
  }
  const donos = (k: number): string => `${k} de ${n} ${n === 1 ? "dono" : "donos"}`;
  const falhas = estados.filter((e) => e === "falhou").length;
  if (falhas > 0) {
    return `Não conseguimos confirmar o envio do e-mail de aviso para ${donos(falhas)}.`;
  }
  const pendentes = estados.filter((e) => e === "pendente").length;
  if (pendentes > 0) {
    return `E-mail de aviso ainda não enviado para ${donos(pendentes)}. O sistema continua tentando.`;
  }
  return "E-mail de aviso enviado.";
}
