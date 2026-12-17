/** Os modos da suíte viram a configuração da secretária (as mesmas variáveis de produção). */
import { type ConfigAmbienteSecretaria, lerConfigSecretaria } from "../src/config.ts";
import type { Variante } from "./tipos.ts";

export function configDaVariante(v: Variante): ConfigAmbienteSecretaria {
  return lerConfigSecretaria({
    SECRETARIA_ESTRATEGIA: v.modo,
    // Várias conversas por empresa não passam do limite do simulador: cada conversa tem a sua.
    SECRETARIA_SIMULADOR_POR_DIA: "100000",
    ...(v.esforco === null
      ? {}
      : { SECRETARIA_ESFORCO_PADRAO: v.esforco, SECRETARIA_ESFORCO_REFORCO: v.esforco }),
  });
}

export function rotuloDaVariante(v: Variante): string {
  return `${v.modo} / esforço ${v.esforco ?? "padrão"} / aviso ${v.aviso}`;
}
