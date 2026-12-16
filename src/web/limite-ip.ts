import { isIP } from "node:net";
import { normalizarIp } from "../seguranca/ip.ts";

/**
 * Limite de requisições por IP do link público de horários (D4: 60 a cada 5 minutos).
 *
 * Janela fixa, em memória, por processo: com mais de uma réplica o limite passa para o proxy. O IPv6
 * conta por /64 (uma casa inteira tem 2^64 endereços; sem isso, quem tem um prefixo troca de
 * endereço a cada pedido). IPv4 mapeado em IPv6 (`::ffff:1.2.3.4`) conta como o IPv4. O mapa guarda
 * no máximo `maxChaves` IPs: ao encher, descarta as janelas vencidas e, se ainda assim estiver
 * cheio, a janela mais antiga (quem tem 10 mil endereços diferentes já escapa de qualquer limite
 * por IP; o que importa é a memória não crescer sem fim). O relógio é injetável para os testes.
 */

export const LIMITE_PEDIDOS = 60;
export const JANELA_MS = 5 * 60 * 1000;
export const MAX_CHAVES = 10_000;

/** Chave de contagem do IP: IPv4 como está, IPv6 pelos primeiros 64 bits. IP inválido: chave única. */
export function chaveDoIp(ip: unknown): string {
  const v = normalizarIp(ip);
  if (v === null) {
    return "sem-ip";
  }
  const mapeado = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(v);
  if (mapeado?.[1] !== undefined && isIP(mapeado[1]) === 4) {
    return mapeado[1];
  }
  if (isIP(v) === 4) {
    return v;
  }
  return `${primeiros64Bits(v)}::/64`;
}

/** Os 4 primeiros grupos de 16 bits de um IPv6 válido, em hexadecimal minúsculo sem zeros à esquerda. */
function primeiros64Bits(v: string): string {
  let texto = v.toLowerCase();
  // Forma com IPv4 no fim (ex.: 64:ff9b::1.2.3.4): converte os 32 bits finais em dois grupos.
  const pontos = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(texto);
  if (pontos) {
    const [, a, b, c, d] = pontos.map(Number) as [number, number, number, number, number];
    const alto = ((a << 8) | b).toString(16);
    const baixo = ((c << 8) | d).toString(16);
    texto = `${texto.slice(0, pontos.index)}${alto}:${baixo}`;
  }
  const [cabeca = "", cauda] = texto.split("::");
  const antes = cabeca === "" ? [] : cabeca.split(":");
  const depois = cauda === undefined || cauda === "" ? [] : cauda.split(":");
  const faltam = cauda === undefined ? 0 : Math.max(0, 8 - antes.length - depois.length);
  const grupos = [...antes, ...Array<string>(faltam).fill("0"), ...depois];
  return grupos
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":");
}

export interface Decisao {
  readonly permitido: boolean;
  /** Segundos até a janela acabar (para `Retry-After`); só faz sentido quando recusado. */
  readonly esperarSegundos: number;
}

export interface LimiteIp {
  /**
   * Conta um pedido deste IP e diz se passa. Chame ANTES de procurar o código no banco. `extra`
   * (opcional) separa a conta dentro do mesmo IP: o limite de marcações usa o código do link, para
   * contar por IP e por empresa. Sem `extra`, a chave é só a do IP.
   */
  consumir(ip: unknown, extra?: string): Decisao;
  /** Quantos IPs estão sendo contados agora (para teste). */
  tamanho(): number;
}

export interface OpcoesLimiteIp {
  readonly maximo?: number;
  readonly janelaMs?: number;
  readonly maxChaves?: number;
  /** Relógio em milissegundos. Padrão: `Date.now`. */
  readonly agora?: () => number;
}

export function criarLimiteIp(op: OpcoesLimiteIp = {}): LimiteIp {
  const maximo = op.maximo ?? LIMITE_PEDIDOS;
  const janelaMs = op.janelaMs ?? JANELA_MS;
  const maxChaves = op.maxChaves ?? MAX_CHAVES;
  const agora = op.agora ?? Date.now;
  /** chave -> início da janela e pedidos nela. A ordem de inserção é a ordem de início das janelas. */
  const janelas = new Map<string, { inicio: number; pedidos: number }>();

  function abrirEspaco(t: number): void {
    for (const [chave, j] of janelas) {
      if (t - j.inicio >= janelaMs) {
        janelas.delete(chave);
      }
    }
    while (janelas.size >= maxChaves) {
      const maisAntiga = janelas.keys().next();
      if (maisAntiga.done) {
        return;
      }
      janelas.delete(maisAntiga.value);
    }
  }

  return {
    consumir(ip, extra) {
      const t = agora();
      const chave = extra === undefined ? chaveDoIp(ip) : `${chaveDoIp(ip)}|${extra}`;
      let j = janelas.get(chave);
      if (j !== undefined && t - j.inicio >= janelaMs) {
        janelas.delete(chave);
        j = undefined;
      }
      if (j === undefined) {
        if (janelas.size >= maxChaves) {
          abrirEspaco(t);
        }
        j = { inicio: t, pedidos: 0 };
        janelas.set(chave, j);
      }
      j.pedidos += 1;
      if (j.pedidos <= maximo) {
        return { permitido: true, esperarSegundos: 0 };
      }
      return {
        permitido: false,
        esperarSegundos: Math.max(1, Math.ceil((j.inicio + janelaMs - t) / 1000)),
      };
    },
    tamanho: () => janelas.size,
  };
}
