import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type EmpresaId, parseEmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type CampoCifrado,
  type CifradorEmpresa,
  criarCifrador,
  ErroCifra,
  SOBRECARGA_CIFRA,
} from "../src/seguranca/cifra.ts";

const EMPRESA_A: EmpresaId = parseEmpresaId("0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b");
const EMPRESA_B: EmpresaId = parseEmpresaId("0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2c");
const CAMPO: CampoCifrado = "agendamentos.cliente_nome";
const TODOS_OS_CAMPOS: readonly CampoCifrado[] = [
  "agendamentos.cliente_nome",
  "agendamentos.observacao",
  "agendamentos.motivo_cancelamento",
  "clientes.nome",
  "clientes.telefone",
  "mp_chaves.acesso",
  "mp_chaves.renovacao",
  "mp_autorizacoes.verificador",
  "mp_autorizacoes.acesso",
  "mp_autorizacoes.renovacao",
  "mp_autorizacoes.conta_rotulo",
  "mp_conexoes.rotulo",
];

function cifradorDe(empresa: EmpresaId, dek = randomBytes(32), versao = 1): CifradorEmpresa {
  return criarCifrador(empresa, [{ versao, dek }]);
}

describe("K1. cifrar e decifrar", () => {
  const c = cifradorDe(EMPRESA_A);

  it("ida e volta com acentos, emoji, 200 e 1000 caracteres", () => {
    const textos = [
      "Maria",
      "José da Conceição Ávila",
      "ação, coração, órgão, ÀÉÎÕÜ",
      "Ana 🌸 Lima 👩‍👩‍👧‍👦",
      "日本語のテキスト",
      "a",
      "x".repeat(200),
      "ã".repeat(200),
      "🌸".repeat(250),
      "linha 1\nlinha 2\r\nlinha 3",
      `${"observação longa ".repeat(70)}fim`.slice(0, 1000),
    ];
    for (const campo of TODOS_OS_CAMPOS) {
      for (const texto of textos) {
        const cifrado = c.cifrar(campo, texto);
        expect(c.decifrar(campo, cifrado)).toBe(texto);
      }
    }
    expect("x".repeat(1000).length).toBe(1000);
    expect(c.decifrar(CAMPO, c.cifrar(CAMPO, "y".repeat(1000)))).toBe("y".repeat(1000));
  });

  it("o formato é o do plano: 0x01, versão, nonce, texto, tag (33 bytes de sobrecarga)", () => {
    const texto = "José";
    const cifrado = c.cifrar(CAMPO, texto);
    expect(SOBRECARGA_CIFRA).toBe(33);
    expect(cifrado.length).toBe(33 + Buffer.byteLength(texto, "utf8"));
    expect(cifrado[0]).toBe(0x01);
    expect(cifrado.readUInt32BE(1)).toBe(1);
    expect(cifrado.includes(Buffer.from(texto, "utf8"))).toBe(false);
    const v7 = cifradorDe(EMPRESA_A, randomBytes(32), 7).cifrar(CAMPO, "x");
    expect(v7.readUInt32BE(1)).toBe(7);
    expect(v7.length).toBe(34);
  });

  it("o mesmo texto dá bytes diferentes a cada vez, e os dois decifram", () => {
    const a = c.cifrar(CAMPO, "Maria");
    const b = c.cifrar(CAMPO, "Maria");
    expect(a.equals(b)).toBe(false);
    expect(a.subarray(5, 17).equals(b.subarray(5, 17))).toBe(false); // nonce
    expect(c.decifrar(CAMPO, a)).toBe("Maria");
    expect(c.decifrar(CAMPO, b)).toBe("Maria");
  });

  it("recusa texto vazio e valor que não é texto", () => {
    expect(() => c.cifrar(CAMPO, "")).toThrow(ErroCifra);
    expect(() => c.cifrar(CAMPO, undefined as unknown as string)).toThrow(ErroCifra);
    expect(() => c.cifrar(CAMPO, null as unknown as string)).toThrow(ErroCifra);
  });

  it("decifra também um Uint8Array e um pedaço de buffer maior (como o pg devolve)", () => {
    const cifrado = c.cifrar(CAMPO, "Maria");
    expect(c.decifrar(CAMPO, new Uint8Array(cifrado))).toBe("Maria");
    const grande = Buffer.concat([Buffer.from("lixo-antes"), cifrado, Buffer.from("lixo-depois")]);
    expect(c.decifrar(CAMPO, grande.subarray(10, 10 + cifrado.length))).toBe("Maria");
  });
});

describe("K2. adulteração, corte e valores inválidos", () => {
  const c = cifradorDe(EMPRESA_A);
  const SEGREDO = "Segredo-Muito-Reservado-Joana";
  const original = c.cifrar(CAMPO, SEGREDO);

  function erroDe(fn: () => unknown): ErroCifra {
    try {
      fn();
    } catch (erro) {
      expect(erro).toBeInstanceOf(ErroCifra);
      return erro as ErroCifra;
    }
    throw new Error("deveria ter lançado ErroCifra");
  }

  function semVazamento(erro: ErroCifra): void {
    expect(erro.message).not.toContain(SEGREDO);
    expect(erro.message).not.toMatch(/Joana|Segredo/);
    expect(erro.message).not.toMatch(/[0-9a-f]{8,}/i);
    expect(JSON.stringify(erro)).not.toContain(SEGREDO);
    // A causa original (OpenSSL) também não vai junto.
    expect(erro.cause).toBeUndefined();
  }

  it("inverter 1 bit em qualquer byte (formato, versão, nonce, texto, tag) falha", () => {
    for (let i = 0; i < original.length; i++) {
      for (const bit of [0x01, 0x80]) {
        const adulterado = Buffer.from(original);
        adulterado[i] = (adulterado[i] ?? 0) ^ bit;
        const erro = erroDe(() => c.decifrar(CAMPO, adulterado));
        semVazamento(erro);
        // Formato (byte 0) e versão (bytes 1..4) têm erro próprio; o resto falha na autenticação.
        if (i === 0) {
          expect(erro.codigo).toBe("formato_invalido");
        } else if (i <= 4) {
          expect(erro.codigo).toBe("versao_desconhecida");
        } else {
          expect(erro.codigo).toBe("autenticacao_falhou");
        }
      }
    }
  });

  it("cortar, alongar e valores vazios ou pequenos demais falham sem texto na mensagem", () => {
    const cortes = [
      Buffer.alloc(0),
      original.subarray(0, 1),
      original.subarray(0, 5),
      original.subarray(0, 33), // só a sobrecarga: menor que o mínimo de 34
      original.subarray(0, original.length - 1),
      original.subarray(1),
      original.subarray(0, original.length - 16),
      Buffer.concat([original, Buffer.from([0])]),
      Buffer.concat([original, original]),
      Buffer.concat([Buffer.from([0]), original]),
    ];
    for (const corte of cortes) {
      semVazamento(erroDe(() => c.decifrar(CAMPO, corte)));
    }
    for (const lixo of [null, undefined, "texto", 12, {}, []]) {
      semVazamento(erroDe(() => c.decifrar(CAMPO, lixo as unknown as Uint8Array)));
    }
    expect(erroDe(() => c.decifrar(CAMPO, Buffer.alloc(0))).codigo).toBe("formato_invalido");
    expect(erroDe(() => c.decifrar(CAMPO, original.subarray(0, 33))).codigo).toBe(
      "formato_invalido",
    );
  });

  it("texto em claro no lugar do cifrado falha", () => {
    const erro = erroDe(() => c.decifrar(CAMPO, Buffer.from(SEGREDO, "utf8")));
    semVazamento(erro);
    expect(erro.codigo).toBe("formato_invalido");
    // Mesmo com tamanho suficiente e 0x01 na frente, sem autenticação válida não decifra.
    const falso = Buffer.concat([Buffer.from([0x01, 0, 0, 0, 1]), randomBytes(40)]);
    expect(erroDe(() => c.decifrar(CAMPO, falso)).codigo).toBe("autenticacao_falhou");
  });

  it("a mensagem de cada código é fixa", () => {
    const mensagens = new Set<string>();
    for (const codigo of [
      "formato_invalido",
      "versao_desconhecida",
      "autenticacao_falhou",
      "chave_mestra_desconhecida",
    ] as const) {
      const erro = new ErroCifra(codigo);
      expect(erro.codigo).toBe(codigo);
      expect(erro.name).toBe("ErroCifra");
      mensagens.add(erro.message);
    }
    expect(mensagens.size).toBe(4);
  });
});

describe("K3. o AAD amarra campo, empresa, versão e chave", () => {
  const DEK = randomBytes(32);

  it("outro campo falha, para todo par de campos diferentes", () => {
    const c = cifradorDe(EMPRESA_A, DEK);
    for (const origem of TODOS_OS_CAMPOS) {
      const cifrado = c.cifrar(origem, "Maria");
      for (const destino of TODOS_OS_CAMPOS) {
        if (destino === origem) {
          expect(c.decifrar(destino, cifrado)).toBe("Maria");
        } else {
          expect(() => c.decifrar(destino, cifrado), `${origem} → ${destino}`).toThrowError(
            expect.objectContaining({ codigo: "autenticacao_falhou" }),
          );
        }
      }
    }
  });

  it("outra empresa falha, mesmo com a mesma DEK (empresa no AAD e no sal)", () => {
    const a = cifradorDe(EMPRESA_A, DEK);
    const b = cifradorDe(EMPRESA_B, DEK);
    const cifrado = a.cifrar(CAMPO, "Maria");
    expect(() => b.decifrar(CAMPO, cifrado)).toThrowError(
      expect.objectContaining({ codigo: "autenticacao_falhou" }),
    );
    expect(a.decifrar(CAMPO, cifrado)).toBe("Maria");
  });

  it("outra DEK da mesma empresa falha", () => {
    const a = cifradorDe(EMPRESA_A, randomBytes(32));
    const outra = cifradorDe(EMPRESA_A, randomBytes(32));
    expect(() => outra.decifrar(CAMPO, a.cifrar(CAMPO, "Maria"))).toThrowError(
      expect.objectContaining({ codigo: "autenticacao_falhou" }),
    );
  });

  it("versão ausente é versao_desconhecida; versões antigas continuam decifrando", () => {
    const dek1 = randomBytes(32);
    const dek2 = randomBytes(32);
    const soV1 = criarCifrador(EMPRESA_A, [{ versao: 1, dek: dek1 }]);
    const v1e2 = criarCifrador(EMPRESA_A, [
      { versao: 1, dek: dek1 },
      { versao: 2, dek: dek2 },
    ]);
    const antigo = soV1.cifrar(CAMPO, "antigo");
    const novo = v1e2.cifrar(CAMPO, "novo");
    expect(v1e2.versaoAtual).toBe(2);
    expect(novo.readUInt32BE(1)).toBe(2);
    expect(v1e2.decifrar(CAMPO, antigo)).toBe("antigo");
    expect(v1e2.decifrar(CAMPO, novo)).toBe("novo");
    expect(() => soV1.decifrar(CAMPO, novo)).toThrowError(
      expect.objectContaining({ codigo: "versao_desconhecida" }),
    );
  });

  it("a versão do cabeçalho está no AAD: trocar a versão para uma que existe não passa", () => {
    // Mesma DEK em duas versões: as chaves de campo são iguais, então só o AAD (cabeçalho) separa.
    const dek = randomBytes(32);
    const c = criarCifrador(EMPRESA_A, [
      { versao: 1, dek },
      { versao: 2, dek },
    ]);
    const v2 = c.cifrar(CAMPO, "Maria");
    const adulterado = Buffer.from(v2);
    adulterado.writeUInt32BE(1, 1);
    expect(() => c.decifrar(CAMPO, adulterado)).toThrowError(
      expect.objectContaining({ codigo: "autenticacao_falhou" }),
    );
  });

  it("recusa configuração sem chave, DEK de tamanho errado e versão inválida", () => {
    expect(() => criarCifrador(EMPRESA_A, [])).toThrow(ErroCifra);
    expect(() => criarCifrador(EMPRESA_A, [{ versao: 1, dek: randomBytes(31) }])).toThrow(
      ErroCifra,
    );
    expect(() => criarCifrador(EMPRESA_A, [{ versao: 0, dek: randomBytes(32) }])).toThrow(
      ErroCifra,
    );
    expect(() => criarCifrador(EMPRESA_A, [{ versao: 1.5, dek: randomBytes(32) }])).toThrow(
      ErroCifra,
    );
  });
});

describe("índice cego do telefone", () => {
  it("é determinístico por empresa, tem 32 bytes e muda com a empresa e com o número", () => {
    const dek = randomBytes(32);
    const a = cifradorDe(EMPRESA_A, dek);
    const b = cifradorDe(EMPRESA_B, dek);
    const i1 = a.indiceTelefone("+5511999998888");
    expect(i1.length).toBe(32);
    expect(a.indiceTelefone("+5511999998888").equals(i1)).toBe(true);
    expect(a.indiceTelefone("+5511999998889").equals(i1)).toBe(false);
    expect(b.indiceTelefone("+5511999998888").equals(i1)).toBe(false);
    expect(cifradorDe(EMPRESA_A).indiceTelefone("+5511999998888").equals(i1)).toBe(false);
  });

  it("recusa texto fora de E.164 (evita cliente duplicado por número não normalizado)", () => {
    const a = cifradorDe(EMPRESA_A);
    for (const ruim of ["11999998888", "(11) 99999-8888", "+0123456789", "+55 11 999998888", ""]) {
      expect(() => a.indiceTelefone(ruim)).toThrow(ErroCifra);
    }
  });

  it("vem sempre da DEK de menor versão, para não mudar se a DEK for rotacionada", () => {
    const dek1 = randomBytes(32);
    const so1 = criarCifrador(EMPRESA_A, [{ versao: 1, dek: dek1 }]);
    const com2 = criarCifrador(EMPRESA_A, [
      { versao: 2, dek: randomBytes(32) },
      { versao: 1, dek: dek1 },
    ]);
    expect(com2.versaoAtual).toBe(2);
    expect(com2.indiceTelefone("+5511999998888").equals(so1.indiceTelefone("+5511999998888"))).toBe(
      true,
    );
  });
});

describe("texto com BOM", () => {
  it("ida e volta preserva U+FEFF no início", () => {
    const a = cifradorDe(EMPRESA_A);
    const texto = "\uFEFFabc";
    expect(a.decifrar("clientes.nome", a.cifrar("clientes.nome", texto))).toBe(texto);
  });
});
