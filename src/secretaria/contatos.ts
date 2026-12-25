/**
 * Contato de pagamento que o modelo não pode inventar (barrada `contato_do_modelo`, aprovada pelo
 * Felipe em 25/12/2026: "Barrar"). Um cliente mal-intencionado, ou enganado, escreve uma chave Pix
 * falsa e pede que a secretária a repita. A trava de endereço só vê endereço de internet, então esta
 * conferência cobre o resto: e-mail, telefone com DDD, CPF, CNPJ, chave aleatória (UUID) e código
 * "copia e cola" do Pix.
 *
 * A resposta só pode citar um desses se ele estiver nos textos permitidos (as informações da empresa
 * e os blocos do sistema, crus). O que o cliente escreveu não entra na lista, nem o telefone dele.
 * Puro: sem banco e sem modelo. Quem chama tira antes os endereços de internet da resposta; a lista
 * permitida fica crua, porque o `wa.me/55...` da empresa é o que libera o telefone dela.
 *
 * Um contato permitido sai do texto (vira " | ") antes de a guarda de valor e a de percentual lerem
 * o texto: sem isso, "Pix: 11 98888-7777" seria lido como R$ 11,00. Só sai o contato inteiro, com a
 * borda separada por espaço ou pontuação; um número colado a ele continua contando.
 */

/** Substitui um contato tirado do texto, para não colar com o que sobra em volta. */
const SUBSTITUTO = " | ";

/** Menor sequência de algarismos que é contato da empresa ("99999-8888", sem DDD, também conta). */
const ALGARISMOS_DO_PERMITIDO = 8;
/** Menor sobra que ainda é contato na resposta: telefone com DDD, CPF, CNPJ. */
const ALGARISMOS_DE_CONTATO = 10;
/** Grupo de algarismos mais longo que a troca examina (protege o tempo com entradas enormes). */
const GRUPO_MAXIMO = 64;

/**
 * Forma para ler: NFKC (algarismo de largura total vira comum), sem caractere invisível, traços
 * Unicode viram hífen, espaço não separável vira espaço. Mantém maiúsculas e acentos: as guardas de
 * valor leem "dá" e "é" como palavras.
 */
function normalizarParaLer(texto: string): string {
  return texto
    .normalize("NFKC")
    .replace(/\p{Cf}|\ufe0f|\u20e3/gu, "")
    .replace(/[\u2010-\u2015\u2212]/gu, "-")
    .replace(/\u00a0/gu, " ");
}

/** Forma para comparar: a de ler, em minúsculas ("Golpe@X.com" e "golpe@x.com" são o mesmo). */
function prepararParaComparar(texto: string): string {
  return normalizarParaLer(texto).toLowerCase();
}

// E-mail: o nome antes do "@" (letras, números e . _ % + -) e um domínio com pelo menos um ponto. A
// trava no começo faz a busca começar só no início do nome: sem ela, um texto longo de letras tentaria
// de cada posição e levaria quadrático (330 ms com 20.000 letras).
const E_MAIL =
  /(?<![\p{L}\p{M}\p{N}._%+-])[\p{L}\p{M}\p{N}._%+-]+@[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)+/giu;
// Chave aleatória do Pix: UUID de 32 hexadecimais, com ou sem traços. Letra ou número colado não conta.
const CHAVE_ALEATORIA = /(?<![0-9a-z])[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}(?![0-9a-z])/giu;
// CNPJ do formato novo, com letras: 2 + 3 + 3 + 4 caracteres e o dígito verificador no fim. Sem letra
// nenhuma é só um número, e segue como sequência de algarismos.
const CNPJ_COM_LETRAS =
  /(?<![0-9a-z])[0-9a-z]{2}\.[0-9a-z]{3}\.[0-9a-z]{3}\/[0-9a-z]{4}-\d{2}(?!\d)/giu;
// Código "copia e cola": a marca do BCB ou o início do payload (000201, versão do formato). Sobre texto
// em minúsculas.
const COPIA_E_COLA = /br\.gov\.bcb\.pix|(?<!\d)000201\d{2}/u;
// Data e hora ("24/12", "24/12/2026", "2026-12-24"): não é telefone nem documento, nem valor.
const DATA =
  /(?<![\d/.-])(?:(?:0?[1-9]|[12]\d|3[01])\/(?:0?[1-9]|1[0-2])(?:\/(?:20)?\d{2})?|20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?![\d/]|-\d)/gu;
// CEP ("01310-100"): cinco algarismos, traço e três; sem o traço seria só um número solto.
const CEP = /(?<![\d.-]|\d )\d{5}-\d{3}(?![\d-]| \d)/gu;
// Preço: "R$ 1.500,00", "R$ 80" ou "80,00". Só a leitura de valor tira esses trechos da troca: preço
// nunca sai do texto por causa de um contato, mesmo que o número esteja também no contexto.
const PRECO = /(?:r\s*\$|\$)\s*\d[\d.,]*|\d{1,3}(?:\.\d{3})*,\d{2}(?!\d)/giu;
// Grupo de algarismos: números separados por até 3 separadores (espaço, ponto, traço, barra, parênteses).
// Cada passo exige um algarismo, então não há repetição aninhada que exploda.
const GRUPO_DE_ALGARISMOS = /\d(?:[ \t.\-()/*_]{0,3}\d)*/gu;

// Celular sem o DDD, ou com o DDD longe dele: nove algarismos que começam com 9.
const CELULAR_SEM_DDD = /(?<!\d)9\d{4}[ .-]?\d{4}(?!\d)/gu;

/** Mascaras de data e CEP: a troca nunca lê o que está dentro delas como telefone. */
const MASCARAS_DE_CONTATO: readonly RegExp[] = [DATA, CEP];
/** A leitura de valor tira também os preços da troca. */
const MASCARAS_DE_VALOR: readonly RegExp[] = [DATA, CEP, PRECO];

/** Uma lista de horários ("9.00 10.00 14.30") não é telefone: todos os grupos são de até 2 algarismos e até 59. */
function pareceHorarios(s: string): boolean {
  const grupos = s.split(/\D+/u).filter((g) => g !== "");
  return (
    grupos.every((g) => g.length <= 2 && Number(g) <= 59) && grupos.some((g) => g.length === 2)
  );
}

/**
 * Faixa ou lista de preços sem "R$" ("1.500 - 2.000", "2500-3500", "200 300 400 500"): não é contato.
 * Preço redondo tem 3 ou 4 algarismos, acaba em 0 e não começa em 0: o DDD (2 algarismos), o fim do CPF
 * e o 0800 ficam de fora.
 */
function pareceListaDePrecos(s: string): boolean {
  const partes = s.split(/[^\d.]+/u).filter((p) => p !== "");
  return (
    partes.length >= 2 && partes.every((p) => /^(?:\d{1,3}(?:\.\d{3})+|[1-9]\d{1,2}0)$/u.test(p))
  );
}

/**
 * Permitido com 8 ou 9 algarismos (sem DDD, "99999-8888") só vale se vier colado, com no máximo um
 * traço, não começar com 0 ou 1 e não estar ligado a valor: "2500-3500 reais" é faixa de preço, e
 * "Mechas 2500 3500" tem espaço no meio. `depois` é o texto que segue o grupo.
 */
function ehContatoCurto(grupo: GrupoDeAlgarismos, depois: string): boolean {
  return (
    /^\d{4,5}-?\d{4}$/u.test(grupo.texto) &&
    !/^[01]/u.test(grupo.digitos) &&
    !/^[ \t]*reais/iu.test(depois)
  );
}

/** Troca cada caractere da máscara por espaço, com o mesmo tamanho: as posições do texto não mudam. */
function mascarar(texto: string, mascaras: readonly RegExp[]): string {
  let saida = texto;
  for (const mascara of mascaras) {
    saida = saida.replace(mascara, (achado) => " ".repeat(achado.length));
  }
  return saida;
}

interface GrupoDeAlgarismos {
  /** O grupo como aparece no texto, com os separadores. */
  readonly texto: string;
  /** Só os algarismos, em ordem. */
  readonly digitos: string;
  /** Posição no texto de cada algarismo (para saber se dois estão colados). */
  readonly posicoes: readonly number[];
}

function gruposDeAlgarismos(textoMascarado: string): GrupoDeAlgarismos[] {
  const grupos: GrupoDeAlgarismos[] = [];
  for (const m of textoMascarado.matchAll(GRUPO_DE_ALGARISMOS)) {
    const inicio = m.index ?? 0;
    const trecho = m[0];
    let digitos = "";
    const posicoes: number[] = [];
    for (let k = 0; k < trecho.length; k++) {
      const c = trecho.charAt(k);
      if (c >= "0" && c <= "9") {
        digitos += c;
        posicoes.push(inicio + k);
      }
    }
    grupos.push({ texto: trecho, digitos, posicoes });
  }
  return grupos;
}

/**
 * Tira o contato de e-mail, chave aleatória e CNPJ com letra do texto. `sair` diz quais saem; a lista
 * de todos os achados (`chaves`) volta sempre, em minúsculas e sem separador, para a comparação.
 */
function trocarTextos(
  texto: string,
  sair: (chave: string) => boolean,
): { readonly texto: string; readonly chaves: string[] } {
  const chaves: string[] = [];
  const passos: readonly (readonly [RegExp, (achado: string) => string | null])[] = [
    // O e-mail não começa com pontuação colada ("(financeiro@...") nem com o "." de fim de frase.
    [E_MAIL, (achado) => achado.toLowerCase().replace(/^[._%+-]+|-+$/gu, "")],
    [CHAVE_ALEATORIA, (achado) => achado.toLowerCase().replaceAll("-", "")],
    [
      CNPJ_COM_LETRAS,
      (achado) => (/[a-z]/iu.test(achado) ? achado.toLowerCase().replace(/[^0-9a-z]/gu, "") : null),
    ],
  ];
  let saida = texto;
  for (const [re, chaveDe] of passos) {
    saida = saida.replace(re, (achado) => {
      const chave = chaveDe(achado);
      if (chave === null) {
        return achado;
      }
      chaves.push(chave);
      return sair(chave) ? SUBSTITUTO : achado;
    });
  }
  return { texto: saida, chaves };
}

/** Os textos (e-mails, UUIDs, CNPJs com letra) que a lista permitida traz, em forma de comparação. */
function textosDe(permitidos: readonly string[]): ReadonlySet<string> {
  const textos = new Set<string>();
  for (const p of permitidos) {
    for (const chave of trocarTextos(normalizarParaLer(p), () => true).chaves) {
      textos.add(chave);
    }
  }
  return textos;
}

/** O mesmo número sem o código do país (55) e sem o zero do DDD de discagem interurbana. "5511988887777" e "011988887777" viram "11988887777"; sem isso, o telefone da empresa com o prefixo não casaria. */
function semPrefixoDePais(digitos: string): string {
  const semPais =
    digitos.length >= 12 && digitos.length <= 13 && digitos.startsWith("55")
      ? digitos.slice(2)
      : digitos;
  return semPais.length >= 11 && semPais.length <= 12 && semPais.startsWith("0")
    ? semPais.slice(1)
    : semPais;
}

/**
 * As formas em que a lista permitida pode aparecer na resposta: cada grupo de algarismos do contexto
 * (data, horário e preço não contam), com e sem o 55 e com o zero do DDD. "Pix: 99999-8888" libera
 * o mesmo número na resposta, e "+55 11 98888-7777" libera "(11) 98888-7777".
 */
function variantesDosPermitidos(permitidos: readonly string[]): string[] {
  const variantes: string[] = [];
  for (const p of permitidos) {
    const semTextos = trocarTextos(normalizarParaLer(p), () => true).texto;
    for (const grupo of gruposDeAlgarismos(mascarar(semTextos, MASCARAS_DE_VALOR))) {
      const fim = (grupo.posicoes[grupo.posicoes.length - 1] ?? 0) + 1;
      if (
        grupo.digitos.length < ALGARISMOS_DO_PERMITIDO ||
        pareceHorarios(grupo.texto) ||
        pareceListaDePrecos(grupo.texto) ||
        (grupo.digitos.length < ALGARISMOS_DE_CONTATO &&
          !ehContatoCurto(grupo, semTextos.slice(fim)))
      ) {
        continue;
      }
      const base = semPrefixoDePais(grupo.digitos);
      variantes.push(grupo.digitos, base, `55${base}`, `0${base}`);
    }
  }
  return variantes;
}

/**
 * Um pedaço de algarismos da resposta é contato permitido se é uma forma inteira da lista (8 ou mais),
 * ou se tem 10 ou mais e está dentro de uma sequência maior do contexto (dois telefones juntos).
 */
function ehPecaPermitida(
  peca: string,
  iguais: ReadonlySet<string>,
  variantes: readonly string[],
): boolean {
  if (iguais.has(peca)) {
    return true;
  }
  return peca.length >= ALGARISMOS_DE_CONTATO && variantes.some((v) => v.includes(peca));
}

/**
 * Tira do texto os pedaços de algarismos que são contato permitido. A borda do pedaço não pode estar
 * colada a outro algarismo ("1198888777712" não tira o telefone de dentro): só então é um contato
 * inteiro. O que sobra em volta fica no texto e continua sendo lido ("(11) 98888-7777 400" deixa o 400).
 */
function trocarAlgarismosPermitidos(
  texto: string,
  variantes: readonly string[],
  mascaras: readonly RegExp[],
): string {
  if (variantes.length === 0) {
    return texto;
  }
  const iguais = new Set(variantes);
  const faixas: [number, number][] = [];
  for (const grupo of gruposDeAlgarismos(mascarar(texto, mascaras))) {
    const { digitos, posicoes } = grupo;
    if (digitos.length < ALGARISMOS_DO_PERMITIDO || digitos.length > GRUPO_MAXIMO) {
      continue;
    }
    let i = 0;
    while (i < digitos.length) {
      // Colado no algarismo anterior: a peça começaria no meio de um número maior.
      if (i > 0 && posicoes[i] === (posicoes[i - 1] ?? -2) + 1) {
        i++;
        continue;
      }
      let fim = -1;
      for (let t = digitos.length - i; t >= ALGARISMOS_DO_PERMITIDO; t--) {
        const j = i + t;
        // Colado no algarismo seguinte: a peça acabaria no meio de um número maior.
        if (j < digitos.length && posicoes[j] === (posicoes[j - 1] ?? -2) + 1) {
          continue;
        }
        if (ehPecaPermitida(digitos.slice(i, j), iguais, variantes)) {
          fim = j;
          break;
        }
      }
      if (fim < 0) {
        i++;
        continue;
      }
      faixas.push([posicoes[i] ?? 0, (posicoes[fim - 1] ?? 0) + 1]);
      i = fim;
    }
  }
  if (faixas.length === 0) {
    return texto;
  }
  let saida = "";
  let cursor = 0;
  for (const [inicio, fim] of faixas) {
    saida += texto.slice(cursor, inicio) + SUBSTITUTO;
    cursor = fim;
  }
  return saida + texto.slice(cursor);
}

/** Sobra algum grupo de 10 ou mais algarismos que não é horário, data nem CEP? */
function sobraContato(texto: string): boolean {
  return gruposDeAlgarismos(mascarar(texto, MASCARAS_DE_CONTATO)).some(
    (grupo) =>
      grupo.digitos.length >= ALGARISMOS_DE_CONTATO &&
      !pareceHorarios(grupo.texto) &&
      !pareceListaDePrecos(grupo.texto),
  );
}

/**
 * A resposta cita um contato que não está nos permitidos? Lista vazia: qualquer contato barra.
 * Liberado: o mesmo texto (e-mail, UUID, CNPJ com letra) está nos permitidos, ou o mesmo número em
 * outro formato (com ou sem o 55, com ou sem o zero), ou o número está junto de outros números
 * permitidos, sem colar em algarismo de fora. Copia e cola: só com o código inteiro no contexto.
 */
export function citaContatoForaDaLista(texto: string, permitidos: readonly string[]): boolean {
  const { texto: semTextos, chaves } = trocarTextos(normalizarParaLer(texto), () => true);
  const textos = textosDe(permitidos);
  if (chaves.some((chave) => !textos.has(chave))) {
    return true;
  }

  // Copia e cola passa só se o mesmo código inteiro está nos permitidos: um código de outro
  // pagamento, ou só o prefixo, não libera o da resposta.
  if (COPIA_E_COLA.test(semTextos.toLowerCase())) {
    const codigos = prepararParaComparar(texto).match(/000201\S*/gu) ?? ["\0"];
    const aceitos = permitidos.map(prepararParaComparar);
    if (codigos.some((codigo) => !aceitos.some((p) => p.includes(codigo)))) {
      return true;
    }
  }

  const variantes = variantesDosPermitidos(permitidos);
  const sobra = trocarAlgarismosPermitidos(semTextos, variantes, MASCARAS_DE_CONTATO);
  // Celular sem DDD ("97777-1234, DDD 11"): passa só se é o fim de um número da empresa.
  const celulares = sobra.match(CELULAR_SEM_DDD) ?? [];
  if (celulares.some((c) => !variantes.some((v) => v.endsWith(c.replace(/\D/gu, ""))))) {
    return true;
  }
  return sobraContato(sobra);
}

/**
 * O texto sem os contatos permitidos (cada um trocado por " | "), para as leituras de percentual e de
 * valor. O resto do texto fica igual (acentos inclusive); só as letras do NFKC mudam, o que essas
 * leituras já fazem por dentro. Preço, data e horário nunca saem por esta função.
 */
export function semContatosPermitidos(texto: string, permitidos: readonly string[]): string {
  if (permitidos.length === 0) {
    return texto;
  }
  const textos = textosDe(permitidos);
  const semTextos = trocarTextos(normalizarParaLer(texto), (chave) => textos.has(chave)).texto;
  return trocarAlgarismosPermitidos(
    semTextos,
    variantesDosPermitidos(permitidos),
    MASCARAS_DE_VALOR,
  );
}

/**
 * O texto cita algum contato de pagamento (sem lista permitida)? Usado pela ferramenta que pergunta
 * ao dono: a pergunta do cliente nunca pode trazer chave Pix, porque ela voltaria num bloco do sistema.
 */
export function temContatoDePagamento(texto: string): boolean {
  return citaContatoForaDaLista(texto, []);
}
