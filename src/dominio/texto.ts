/**
 * Tem caractere de controle (invisível, que não é texto, como NUL)? `permitirQuebra` deixa passar
 * a quebra de linha (campos de várias linhas).
 */
export function temCaractereDeControle(texto: string, permitirQuebra = false): boolean {
  for (const c of texto) {
    const codigo = c.codePointAt(0) ?? 0;
    const controle = codigo < 0x20 || (codigo >= 0x7f && codigo <= 0x9f);
    if (controle && !(permitirQuebra && (codigo === 0x0a || codigo === 0x0d))) {
      return true;
    }
  }
  return false;
}
