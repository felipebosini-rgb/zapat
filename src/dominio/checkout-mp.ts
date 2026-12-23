/**
 * Endereço de pagamento que o Mercado Pago devolve. Só entra no banco o que vai para o cliente:
 * uma resposta fora destes hosts (ou com usuário, senha ou porta) vira `resposta_invalida`, para o
 * link nunca levar o cliente a outro site.
 */

const HOSTS_DE_CHECKOUT: ReadonlySet<string> = new Set([
  "www.mercadopago.com.br",
  "mercadopago.com.br",
  "www.mercadopago.com",
  "sandbox.mercadopago.com.br",
]);

const TAMANHO_MAXIMO = 2000;

export function enderecoDeCheckoutValido(url: unknown): url is string {
  if (typeof url !== "string" || url.length > TAMANHO_MAXIMO) {
    return false;
  }
  let analisada: URL;
  try {
    analisada = new URL(url);
  } catch {
    return false;
  }
  return (
    analisada.protocol === "https:" &&
    analisada.username === "" &&
    analisada.password === "" &&
    analisada.port === "" &&
    HOSTS_DE_CHECKOUT.has(analisada.hostname)
  );
}
