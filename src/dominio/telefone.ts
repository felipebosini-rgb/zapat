/**
 * Telefone em E.164 (`+5511999998888`). É a forma única que alimenta o índice cego dos clientes:
 * "(11) 99999-8888", "11999998888" e "+55 11 99999-8888" têm de dar o mesmo cliente.
 *
 * Regras:
 *  1. Só dígitos, espaço, `(`, `)`, `-`, `.` e um `+` no começo.
 *  2. Com `+`: de 8 a 15 dígitos, o primeiro diferente de 0. País 55 segue a regra brasileira;
 *     outro país é aceito como está (só se confere o tamanho).
 *  3. Sem `+`: 10 ou 11 dígitos são nacionais (DDD + número); 12 ou 13 dígitos começando com 55
 *     já trazem o país. Número com `0` na frente (0xx, operadora) e o resto: recusado.
 *  4. Regra brasileira: DDD `[1-9][1-9]`; 9 dígitos começando com 9 = celular; 8 dígitos começando
 *     com 2 a 5 = fixo; 8 dígitos começando com 6 a 9 = celular antigo (insere o 9).
 */

const CARACTERES_PERMITIDOS = /^\+?[\d ().-]+$/;
// Limite folgado para o texto cru (formatação inclusa): evita trabalho com entrada gigante.
const MAX_TEXTO = 40;

/** Regra brasileira sobre DDD + número (sem o 55). Devolve o E.164 ou null. */
function brasileiro(nacional: string): string | null {
  if (!/^[1-9][1-9]\d+$/.test(nacional)) {
    return null;
  }
  const ddd = nacional.slice(0, 2);
  const local = nacional.slice(2);
  if (local.length === 9 && local.startsWith("9")) {
    return `+55${ddd}${local}`;
  }
  if (local.length === 8 && /^[2-5]/.test(local)) {
    return `+55${ddd}${local}`;
  }
  if (local.length === 8 && /^[6-9]/.test(local)) {
    return `+55${ddd}9${local}`;
  }
  return null;
}

/** Normaliza para E.164, ou `null` se o texto não é um telefone aceito. */
export function normalizarTelefone(texto: string): string | null {
  if (typeof texto !== "string") {
    return null;
  }
  const limpo = texto.trim();
  if (limpo === "" || limpo.length > MAX_TEXTO || !CARACTERES_PERMITIDOS.test(limpo)) {
    return null;
  }
  // O `+`, se houver, só pode ser o primeiro caractere (a expressão acima já garante isso).
  const comMais = limpo.startsWith("+");
  const digitos = limpo.replace(/\D/g, "");

  if (comMais) {
    if (digitos.length < 8 || digitos.length > 15 || digitos.startsWith("0")) {
      return null;
    }
    return digitos.startsWith("55") ? brasileiro(digitos.slice(2)) : `+${digitos}`;
  }

  if (digitos.length === 10 || digitos.length === 11) {
    return brasileiro(digitos);
  }
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith("55")) {
    return brasileiro(digitos.slice(2));
  }
  return null;
}
