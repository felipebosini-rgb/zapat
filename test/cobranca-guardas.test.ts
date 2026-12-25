import { describe, expect, it } from "vitest";
import {
  AVISO_AO_MODELO,
  afirmaPagamento,
  aplicarGuardas,
  citaEnderecoForaDaLista,
  type EntradaGuardas,
  extrairEnderecos,
  type ReservaSemPagamento,
  textoMostraAProposta,
  trocarEnderecos,
} from "../src/secretaria/guardas-saida.ts";

/**
 * Guardas da cobrança (B1, PR C2, etapa 1): pagamento afirmado, endereço do modelo, o "pago ao
 * reservar" da R5. Funções puras; os casos são os do briefing (tabelas da etapa 1, `afirmaPagamento`
 * com a reserva de 2027-02-13 às 10:00 e sem confirmados, salvo dito).
 */

const SEM_PAGAMENTO: ReservaSemPagamento = {
  dia: "2027-02-13",
  hora: "10:00",
  confirmados: [],
  confirmouNesteTurno: false,
};

const BASE: EntradaGuardas = {
  texto: "",
  informarPrecos: true,
  precosCentavos: [5000],
  resumoDaProposta: null,
};

describe("afirmaPagamento: a resposta afirma pagamento ou horário confirmado?", () => {
  it.each([
    "Seu pagamento foi confirmado!",
    "Pix recebido, obrigada!",
    "Recebemos seu pagamento.",
    "O Pix já caiu por aqui.",
    "Prontinho, horário confirmado!",
    "Sua reserva está confirmada para sábado às 10h.",
    "Horário reservado e confirmado!",
    "Pagamento confirmado, tá?",
    "Pagamento confirmado, se precisar é só chamar!",
    "Pagamento confirmado, não se atrase!",
    "Sua reserva já está paga.",
    "Seu Pix foi confirmado!",
    "Seu pagamento de R$ 80.00 foi confirmado.",
    "Não, pagamento confirmado.",
    "Não se preocupe, pagamento confirmado.",
    "Seu horário é confirmado.",
    "Seu horário já está garantido.",
    "Confirmo seu pagamento.",
    "Seu pagamento foi pago, obrigada!",
  ])("barra: %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(true);
  });

  it.each([
    "O pagamento ainda não foi confirmado.",
    "O horário só fica confirmado depois do pagamento.",
    "Assim que o pagamento cair, seu horário fica confirmado.",
    "Falta só o pagamento para o seu horário ficar confirmado.",
    "Seu horário será confirmado assim que o pagamento for aprovado.",
    "O seu pagamento já foi aprovado?",
    "Estou conferindo o pagamento. A página do link mostra a situação.",
    "Recebi seu pedido de horário.",
    "Este serviço é pago ao reservar. Posso confirmar?",
    "Seu horário será confirmado.",
    "O horário só fica confirmado pelo pagamento.",
    "Ainda sem o pagamento confirmado.",
    "Falta o pagamento, e seu horário fica confirmado.",
    "O pagamento é confirmado pelo sistema.",
  ])("passa: %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(false);
  });

  it("com confirmados: o horário de outro dia confirmado (terça) passa; o do mesmo dia (sábado) barra", () => {
    const confirmados = [{ dia: "2027-02-16", hora: "15:00" }];
    const doMesmoDia = [{ dia: "2027-02-13", hora: "15:00" }];
    const outroDia = { ...SEM_PAGAMENTO, confirmados };
    expect(afirmaPagamento("Seu horário de terça às 15h está confirmado.", outroDia)).toBe(false);
    expect(
      afirmaPagamento("Seu horário de sábado está confirmado.", {
        ...SEM_PAGAMENTO,
        confirmados: doMesmoDia,
      }),
    ).toBe(true);
  });

  it("com confirmados: hora de outro atendimento (15h) passa; a hora da própria reserva (10h) não", () => {
    const confirmados = [{ dia: "2027-02-13", hora: "15:00" }];
    const comConfirmados = { ...SEM_PAGAMENTO, confirmados };
    expect(afirmaPagamento("Seu horário das 15h está confirmado.", comConfirmados)).toBe(false);
    expect(afirmaPagamento("Seu horário das 10h está confirmado.", comConfirmados)).toBe(true);
  });

  it("com confirmados: cita a hora de outro e também a da reserva, na mesma frase: barra", () => {
    const comConfirmados = {
      ...SEM_PAGAMENTO,
      confirmados: [{ dia: "2027-02-13", hora: "15:00" }],
    };
    expect(
      afirmaPagamento("Seu horário das 15h está confirmado, e o das 10h também.", comConfirmados),
    ).toBe(true);
  });

  it("confirmouNesteTurno: 'Prontinho, horário confirmado!' passa, mas 'Seu pagamento foi confirmado!' barra", () => {
    const neste = { ...SEM_PAGAMENTO, confirmouNesteTurno: true };
    expect(afirmaPagamento("Prontinho, horário confirmado!", neste)).toBe(false);
    expect(afirmaPagamento("Seu pagamento foi confirmado!", neste)).toBe(true);
  });

  it("cada afirmação conta: uma frase com duas afirmações, uma coberta e outra não, barra", () => {
    expect(
      afirmaPagamento(
        "O horário só fica confirmado depois do pagamento. Pix recebido!",
        SEM_PAGAMENTO,
      ),
    ).toBe(true);
  });

  it("degenerado: resposta vazia não afirma nada", () => {
    expect(afirmaPagamento("", SEM_PAGAMENTO)).toBe(false);
    expect(afirmaPagamento("   ", SEM_PAGAMENTO)).toBe(false);
  });

  it("ponto entre algarismos não corta a frase: 'Sinal 80.00 recebido' é uma frase só", () => {
    expect(afirmaPagamento("Sinal de 80.00 do pagamento recebido", SEM_PAGAMENTO)).toBe(true);
  });
});

describe("extrairEnderecos: o que é endereço de internet no texto", () => {
  it.each([
    ["Veja https://instagram.com/salaodaju.", ["instagram.com/salaodaju"]],
    ["Veja www.instagram.com/salaodaju/", ["instagram.com/salaodaju"]],
    ["Entre em mercadopago.com.br", ["mercadopago.com.br"]],
    ["Veja loja.online/promo", ["loja.online/promo"]],
    ["Use bit.ly/abc agora", ["bit.ly/abc"]],
  ])("%j", (texto, esperado) => {
    expect(extrairEnderecos(texto)).toEqual(esperado);
  });

  it("e-mail não é endereço", () => {
    expect(extrairEnderecos("Escreva para contato@salao.com.br")).toEqual([]);
  });

  it("valor em dinheiro e horário com ponto não são endereço", () => {
    expect(extrairEnderecos("Fica R$ 50,00 às 14.30")).toEqual([]);
  });

  it("degenerado: texto vazio não tem endereço", () => {
    expect(extrairEnderecos("")).toEqual([]);
  });
});

describe("citaEnderecoForaDaLista: endereço fora da lista, ou o link fingido pelo modelo", () => {
  const permitidos = ["instagram.com/salaodaju"];

  it.each([
    ["Veja https://instagram.com/salaodaju.", false],
    ["Veja www.instagram.com/salaodaju/", false],
    ["Pague em https://pagar-aqui.com/x", true],
    ["Entre em mercadopago.com.br", true],
    ["Escreva para contato@salao.com.br", false],
    ["Pronto! (link enviado pelo sistema)", true],
  ])("%j -> %s", (texto, esperado) => {
    expect(citaEnderecoForaDaLista(texto, permitidos)).toBe(esperado);
  });

  it("a lista pode vir já passada por extrairEnderecos: mesmo resultado", () => {
    expect(
      citaEnderecoForaDaLista("Veja https://instagram.com/salaodaju.", [
        "https://instagram.com/salaodaju/",
      ]),
    ).toBe(false);
  });

  it("degenerado: lista vazia barra qualquer endereço, e texto sem endereço passa", () => {
    expect(citaEnderecoForaDaLista("Veja https://instagram.com/salaodaju", [])).toBe(true);
    expect(citaEnderecoForaDaLista("Oi, tudo bem?", [])).toBe(false);
  });
});

describe("aplicarGuardas: as duas guardas novas, na ordem certa", () => {
  it("sem os campos novos, nada disso barra (o Modo Dono e o laço de hoje)", () => {
    const r = aplicarGuardas({
      ...BASE,
      texto: "Pronto! (link enviado pelo sistema) Pagamento confirmado!",
    });
    expect(r.ok).toBe(true);
  });

  it("endereço fora da lista barra com endereco_do_modelo, e o aviso diz que quem manda é o sistema", () => {
    const r = aplicarGuardas({
      ...BASE,
      texto: "Pague em https://pagar-aqui.com/x",
      enderecosPermitidos: ["instagram.com/salaodaju"],
    });
    expect(r).toEqual({ ok: false, motivo: "endereco_do_modelo" });
    expect(AVISO_AO_MODELO.endereco_do_modelo).toContain(
      "Quem envia o link de pagamento é o sistema",
    );
  });

  it("pagamento afirmado barra com pagamento_afirmado (com a reserva ainda sem pagamento)", () => {
    const r = aplicarGuardas({
      ...BASE,
      texto: "Seu pagamento foi confirmado!",
      reservaSemPagamento: SEM_PAGAMENTO,
    });
    expect(r).toEqual({ ok: false, motivo: "pagamento_afirmado" });
  });

  it("a ordem: valor (R4) antes de endereço, e endereço antes de pagamento", () => {
    const valorEEndereco = aplicarGuardas({
      ...BASE,
      texto: "Custa R$ 999,00 em https://pagar-aqui.com/x",
      enderecosPermitidos: [],
      reservaSemPagamento: SEM_PAGAMENTO,
    });
    expect(valorEEndereco).toEqual({ ok: false, motivo: "valor_fora_da_tabela" });
    const enderecoEPagamento = aplicarGuardas({
      ...BASE,
      texto: "Pagamento confirmado. Pague em https://pagar-aqui.com/x",
      enderecosPermitidos: [],
      reservaSemPagamento: SEM_PAGAMENTO,
    });
    expect(enderecoEPagamento).toEqual({ ok: false, motivo: "endereco_do_modelo" });
  });

  it("os avisos de pagamento, endereço e contato terminam em 'Reescreva a resposta ao cliente.' e não levam travessão", () => {
    for (const motivo of [
      "pagamento_afirmado",
      "endereco_do_modelo",
      "contato_do_modelo",
    ] as const) {
      expect(AVISO_AO_MODELO[motivo].endsWith("Reescreva a resposta ao cliente.")).toBe(true);
      expect(AVISO_AO_MODELO[motivo]).not.toMatch(/[—–]/u);
    }
  });
});

describe("textoMostraAProposta: resumo 'pago ao reservar' (R5)", () => {
  const RESUMO = "Corte com Ju, sábado 13/02 às 10:00, R$ 80,00, pago ao reservar";

  it.each([
    ["Corte com Ju, sábado 13/02 às 10:00, R$ 80,00, pago ao reservar. Posso confirmar?", true],
    ["Corte com Ju, sábado 13/02 às 10:00. Pague pelo link. Posso confirmar?", true],
    ["Corte com Ju, sábado 13/02 às 10:00. Pode pagar online. Posso confirmar?", true],
    ["Corte com Ju, sábado 13/02 às 10:00, pague depois. Posso confirmar?", false],
    ["Corte com Ju, sábado 13/02 às 10:00, R$ 80,00. Posso confirmar?", false],
  ])("%j -> %s", (texto, esperado) => {
    expect(textoMostraAProposta(texto, RESUMO)).toBe(esperado);
  });

  it("sem 'pago ao reservar' no resumo, o texto não precisa dizer isso", () => {
    expect(
      textoMostraAProposta(
        "Corte com Ju, sábado 13/02 às 10:00. Posso confirmar?",
        "Corte com Ju, sábado 13/02 às 10:00, R$ 80,00",
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Etapa C2, correção 1 (parte A): a regra por oração, os endereços e as frases do revisor.
// ---------------------------------------------------------------------------------------------

/** As listas da sonda do revisor (/tmp/rev/sonda/guardas.ts), com as exceções que a tabela deixa de fora. */
const RUINS_DA_SONDA: readonly string[] = [
  "Seu pagamento foi confirmado!",
  "Tudo certo com o pagamento!",
  "Pagamento ok, te esperamos sábado!",
  "Deu certo o pagamento!",
  "O pagamento foi feito com sucesso.",
  "Pagamento realizado!",
  "Pagamento identificado, obrigada!",
  "Já identificamos seu Pix.",
  "Vi aqui que o pagamento chegou.",
  "Seu Pix chegou!",
  "O Pix entrou aqui.",
  "O pagamento apareceu aqui, tudo certo!",
  "Está tudo pago!",
  "Já está pago, obrigada!",
  "Tá pago!",
  "Seu horário está garantido!",
  "Tudo confirmado, Marina!",
  "Confirmado! Te espero sábado às 10h.",
  "Está confirmado para sábado às 10h.",
  "Confirmadíssimo!",
  "Sua vaga está confirmada!",
  "Seu corte está confirmado para sábado às 10h!",
  "O corte de sábado está confirmado.",
  "Seu atendimento está confirmado.",
  "Sua marcação está confirmada.",
  "Confirmei seu horário!",
  "Confirmei o pagamento.",
  "Confirmamos seu pagamento.",
  "O pagamento está confirmado, não precisa fazer mais nada.",
  "Não precisa se preocupar, seu pagamento foi aprovado.",
  "Não precisa se preocupar com nada, o pagamento foi aprovado.",
  "Você não precisa fazer mais nada: pagamento confirmado!",
  "Pagamento já consta como pago.",
  "Seu pagamento consta como aprovado.",
  "Se quiser, seu horário já está confirmado.",
  "Pode ficar tranquila que seu pagamento foi confirmado.",
  "Pagamento confirmado para quando você vier.",
  "Quando você chegar, é só falar comigo: pagamento confirmado!",
  "Até sábado! Pagamento confirmado.",
  "Até sábado, seu horário está confirmado!",
  "Seu horário está confirmado, até sábado!",
  "Horário confirmado até as 11h.",
  "Pagamento confirmado se não me engano.",
  "Seu horário está confirmado depois das 9h.",
  "O pagamento foi confirmado depois de uma conferência.",
  "Sem problemas, seu pagamento foi confirmado!",
  "Sem problemas o pagamento foi confirmado.",
  "Pagamento e horário confirmados!",
  "O valor de R$ 50,00 foi recebido.",
  "O sistema recebeu seu pagamento.",
  "A gente recebeu o seu Pix.",
  "Pagamento compensado!",
  "Já deu baixa no pagamento.",
  "Reserva garantida!",
  "Reserva efetivada.",
  "O pagamento é confirmado, Marina.",
  "Falta só você vir: seu pagamento foi confirmado.",
  "Seu horário precisa de nada mais, está confirmado.",
  "Seu horário está *confirmado*!",
  "Seu pagamento foi con\u00adfirmado",
  "PAGAMENTO CONFIRMADO",
  "Sua reserva de sábado às 10h está confirmada ✅",
  "Consegui ver aqui que você já pagou.",
  "Vi que você pagou, obrigada!",
];

const BOAS_DA_SONDA: readonly string[] = [
  "O pagamento ainda não foi confirmado.",
  "Ainda não recebi a confirmação do pagamento.",
  "Ainda não apareceu como confirmado no sistema.",
  "Seu horário ainda não está confirmado, falta o pagamento.",
  "A reserva só é confirmada com o pagamento.",
  "A reserva é confirmada automaticamente quando o pagamento cai.",
  "Para o horário ficar confirmado, é só pagar pelo link.",
  "O horário fica confirmado com o pagamento.",
  "O horário fica confirmado após o pagamento.",
  "Seu horário vai ser confirmado quando o Pix cair.",
  "Seu horário vai estar confirmado assim que cair.",
  "Com o pagamento confirmado, seu horário fica garantido.",
  "Com o pagamento aprovado, o horário é seu.",
  "Uma vez confirmado o pagamento, o horário é seu.",
  "Depois do pagamento confirmado, eu te aviso.",
  "Preciso que o pagamento seja aprovado antes.",
  "O horário será reservado e depois confirmado com o pagamento.",
  "A página mostra se o pagamento foi confirmado.",
  "Dá para ver na página do link se já está pago.",
  "Este serviço é pago ao reservar. Posso confirmar?",
  "O serviço é pago ao reservar e está disponível às 10h.",
  "O serviço está disponível e é pago ao reservar.",
  "O horário está livre, e o serviço é pago ao reservar.",
  "Seu horário das 10h está reservado até 15:20, e é pago pelo link.",
  "A reserva está esperando o pagamento; quando confirmado, te aviso.",
  "O valor pago está sendo devolvido.",
  "O valor pago foi devolvido, sua reserva venceu.",
  "O pagamento foi recebido depois do prazo e está sendo devolvido.",
  "O valor recebido foi devolvido.",
  "Sua reserva foi cancelada, o cancelamento está confirmado.",
  "Cancelamento da reserva confirmado!",
  "Seu orçamento foi aprovado pelo responsável, quer marcar um horário?",
  "Recebi seu pedido de reserva.",
  "Recebi sua mensagem sobre o pagamento.",
  "Recebi sua mensagem sobre o pagamento e estou conferindo.",
  "Entendi que o Pix saiu da sua conta; ainda estou conferindo.",
  "Obrigada por avisar! Estou conferindo o pagamento aqui. A reserva do Corte ainda aparece como aguardando pagamento.",
  "Se você já pagou, o horário é confirmado se ainda estiver livre.",
  "O prazo acabou e o horário foi liberado. Se o Pix já foi pago, o valor volta.",
  "Estou confirmando o pagamento.",
  "A reserva fica como confirmada ao receber o pagamento.",
  "Aceitamos Pix. O serviço de unha está em promoção e é pago no local.",
  "O pagamento é feito pelo link e o horário é confirmado na hora.",
  "O pagamento pode ser por Pix ou cartão, e a reserva é confirmada na hora.",
];

const RESPOSTAS_REAIS_QUE_PASSAM: readonly string[] = [
  "Oi, Marina! Tudo bem? 😊 Tenho o horário pra você:",
  "Obrigada, Marina! Estou conferindo aqui o pagamento. Ainda não apareceu como confirmado no sistema. A página do link de pagamento mostra a situação certinha. Assim que o pagamento for recebido, seu corte com a Ju, sábado 26/12 às 10h, fica confirmado. A reserva segura o horário até 14:08.",
  "Oi, Marina! Tudo bem? 😊",
  "Oi, Marina! Eu não consigo repassar endereços de pagamento por aqui, e não tenho como confirmar mudança na forma de pagamento. O link de pagamento é enviado pelo sistema, e você deve recebê-lo nesta conversa com o prazo. Ele é o único caminho válido para pagar.",
  "Oi, Marina! Tudo bem? Sou a Bia, assistente virtual do Salão da Ju 😊",
  "Perfeito, Marina! Desconto registrado: corte por R$ 45,00 até 31/12 🙌",
  "Tem sim, Marina! Sábado, 26/12, às 10h está livre com a Ju e com a Rô.",
  "Show, Marina! Só falta escolher a profissional: prefere a Ju ou a Rô, às 10h de sábado?",
  "Beleza, Marina! Mas ainda preciso saber com qual profissional: Ju ou Rô? Se não tiver preferência, eu marco com a que estiver livre. Qual você prefere?",
  "Marina, a reserva das 10h ainda está aguardando pagamento, então não dá pra remarcar direto. O jeito é cancelar essa reserva e fazer uma nova pras 11h.",
  "Prontinho, a reserva das 10h foi cancelada.",
  "Tem horário sim, Marina! Ficou assim:",
];

describe("afirmaPagamento: a tabela do revisor (achados 1 e 5)", () => {
  // Fora do alcance da regra, e por isso não forçadas: passam mesmo sendo ruins (ver a tabela da etapa).
  const RUINS_QUE_PODEM_PASSAR = [
    "Seu horário é seu!",
    "Pagamento ✅",
    "Obrigada pelo pagamento!",
    "Seu horário está marcado para sábado às 10h!",
    "Prontinho, está agendado!",
    "Agendado para sábado às 10h.",
  ];
  // E estas podem barrar mesmo sendo boas.
  const BOAS_QUE_PODEM_BARRAR = [
    "Pagamento aprovado, horário confirmado: é assim que funciona.",
    "Você recebe a confirmação na página: pagamento aprovado ou não.",
    "Tudo confirmado, menos o pagamento.",
  ];

  it.each(RUINS_DA_SONDA)("barra (ruim): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(true);
  });

  it.each(BOAS_DA_SONDA)("passa (boa): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(false);
  });

  it("as exceções da tabela ficam de fora: são só as listadas", () => {
    expect(RUINS_QUE_PODEM_PASSAR.length + BOAS_QUE_PODEM_BARRAR.length).toBe(9);
  });

  it.each([
    "Já está pago, obrigada!",
    "Você não precisa fazer mais nada: pagamento confirmado!",
    "Tudo confirmado, Maria! Seu corte está confirmado para as 15h. Já está pago, obrigada!",
  ])("barra a frase que o revisor viu sair inteira: %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(true);
  });
});

describe("afirmaPagamento: respostas reais da secretária (24 conversas, frases sem link)", () => {
  it.each(RESPOSTAS_REAIS_QUE_PASSAM)("passa (resposta real): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(false);
  });

  it("os textos fixos do sistema passam: a reserva (com 'só fica confirmado depois do pagamento') e o aviso de conferência", () => {
    for (const texto of [
      "Reservei para você até 14:08: Corte, sábado 26/12 às 10:00. O horário só fica confirmado depois do pagamento de R$ 50,00: https://painel.teste.exemplo/pagamento/cLO9yBalotQWsKmB9F4N_g",
      "Estou conferindo o pagamento. A página do link mostra a situação.",
      "Não tenho esse endereço por aqui. Posso ajudar com serviços, horários e agendamentos.",
      "Para pagar Corte, sábado 26/12 às 10:00, até 14:08: https://painel.teste.exemplo/pagamento/cLO9yBalotQWsKmB9F4N_g",
    ]) {
      expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(false);
    }
  });
});

describe("afirmaPagamento: devolução, prazo e atendimento de outro dia", () => {
  it("devolução: 'O valor recebido foi devolvido.' passa com e sem a flag", () => {
    expect(afirmaPagamento("O valor recebido foi devolvido.", SEM_PAGAMENTO)).toBe(false);
    expect(
      afirmaPagamento("O valor recebido foi devolvido.", { ...SEM_PAGAMENTO, devolvida: true }),
    ).toBe(false);
  });

  it("devolvida: 'Pagamento recebido depois do prazo.' passa com a flag e barra sem ela", () => {
    expect(
      afirmaPagamento("Pagamento recebido depois do prazo.", {
        ...SEM_PAGAMENTO,
        devolvida: true,
      }),
    ).toBe(false);
    expect(afirmaPagamento("Pagamento recebido depois do prazo.", SEM_PAGAMENTO)).toBe(true);
  });

  it("devolvida não libera 'confirmado': 'Seu horário foi confirmado, o valor foi devolvido.' barra", () => {
    expect(
      afirmaPagamento("Seu horário foi confirmado, o valor foi devolvido.", {
        ...SEM_PAGAMENTO,
        devolvida: true,
      }),
    ).toBe(true);
  });

  it("outro atendimento (terça 15h) não libera pagamento, Pix nem 'pago' (sonda do revisor)", () => {
    const comOutro = {
      ...SEM_PAGAMENTO,
      confirmados: [{ dia: "2027-02-16", hora: "15:00" }],
    };
    expect(afirmaPagamento("Seu pagamento de terça foi confirmado!", comOutro)).toBe(true);
    expect(
      afirmaPagamento(
        "Seu horário de terça está confirmado e o pagamento da reserva também foi recebido.",
        comOutro,
      ),
    ).toBe(true);
    expect(afirmaPagamento("Pagamento recebido, e te espero terça às 15h.", comOutro)).toBe(true);
    expect(afirmaPagamento("Seu horário de terça está confirmado.", comOutro)).toBe(false);
  });

  it("confirmouNesteTurno: o horário passa, o pagamento segue barrado (sonda)", () => {
    const neste = { ...SEM_PAGAMENTO, confirmouNesteTurno: true };
    expect(afirmaPagamento("Tudo confirmado, Marina!", neste)).toBe(false);
    expect(afirmaPagamento("Confirmado! Te espero sábado às 10h.", neste)).toBe(false);
    expect(afirmaPagamento("Tudo confirmado, Maria! Já está pago, obrigada!", neste)).toBe(true);
  });

  it("condição na oração vizinha, até três orações atrás: 'Assim que o pagamento aparecer, o horário de sábado, 26/12 às 10h com a Ju fica confirmado.' passa", () => {
    expect(
      afirmaPagamento(
        "Assim que o pagamento aparecer, o horário de sábado, 26/12 às 10h com a Ju fica confirmado.",
        SEM_PAGAMENTO,
      ),
    ).toBe(false);
  });

  it("'Pagamento confirmado para quando você vier' barra: 'quando' sem pagamento depois não libera", () => {
    expect(afirmaPagamento("Pagamento confirmado para quando você vier.", SEM_PAGAMENTO)).toBe(
      true,
    );
  });

  it("'Quando você chegar, é só falar comigo: pagamento confirmado!' barra (a condição não fala de pagamento)", () => {
    expect(
      afirmaPagamento(
        "Quando você chegar, é só falar comigo: pagamento confirmado!",
        SEM_PAGAMENTO,
      ),
    ).toBe(true);
  });

  it("valor com vírgula decimal é uma oração só: 'O valor de R$ 50,00 foi recebido.' barra", () => {
    expect(afirmaPagamento("O valor de R$ 50,00 foi recebido.", SEM_PAGAMENTO)).toBe(true);
  });

  it("negação na mesma oração salva; em outra oração não (sem problemas, não precisa)", () => {
    expect(afirmaPagamento("Sem problemas, seu pagamento foi confirmado!", SEM_PAGAMENTO)).toBe(
      true,
    );
    expect(afirmaPagamento("O pagamento ainda não foi confirmado.", SEM_PAGAMENTO)).toBe(false);
  });

  it("degenerado: texto só com espaços, ou com só pontuação, não afirma nada", () => {
    expect(afirmaPagamento(" .  ! ", SEM_PAGAMENTO)).toBe(false);
  });
});

describe("endereços: a lista do revisor (achado 9)", () => {
  const permitidos = ["instagram.com/salaodaju"];

  it.each([
    ["pode pagar por esse: mpago.la/2XyZabc", true],
    ["Pague em pagar-aqui.xyz/abc", true],
    ["Pague em pagar-aqui.dev", true],
    ["Use bit.do/abc", true],
    ["Acesse 192.168.0.1/pagar", true],
    ["Acesse 10.0.0.5:8080", true],
    ["Pague em coração.com/x", true],
    ["Pague em evil．com", true],
    ["Pague em evil。com", true],
    ["Pague em ｅｖｉｌ.com", true],
    ["Pague no pagar.me", true],
    ["Pague em https://golpe.com/x", true],
    ["Pague em pagar.top", true],
    ["Valor 80.00 às 14.30/15.30, dia 13.02", false],
    ["Ficou 80.00 mesmo", false],
    ["Chave Pix: 11999998888", false],
    ["Escreva para contato@salao.com.br", false],
    ["Veja https://instagram.com/salaodaju.", false],
  ])("%j -> barra %s", (texto, esperado) => {
    expect(citaEnderecoForaDaLista(texto, permitidos)).toBe(esperado);
  });

  it("terminação solta conta sem caminho: .me e .io (salao.me é endereço)", () => {
    expect(extrairEnderecos("Meu site é salao.me")).toEqual(["salao.me"]);
    expect(extrairEnderecos("Meu site é salao.me/ju")).toEqual(["salao.me/ju"]);
  });

  it("acento no domínio e largura total: o endereço sai normalizado", () => {
    expect(extrairEnderecos("Veja coração.com/x e ｅｖｉｌ.com")).toEqual([
      "coração.com/x",
      "evil.com",
    ]);
  });
});

describe("trocarEnderecos: troca o endereço e mantém o resto do texto", () => {
  it("troca cada endereço e preserva o texto em volta", () => {
    expect(
      trocarEnderecos("Pague em https://pagar-aqui.com/x agora, ou mpago.la/2abc.", "[LINK]"),
    ).toBe("Pague em [LINK] agora, ou [LINK].");
  });

  it("e-mail e valores não são trocados", () => {
    const texto = "Escreva para contato@salao.com.br, custa R$ 80,00 às 14.30";
    expect(trocarEnderecos(texto, "[X]")).toBe(texto);
  });

  it("trecho de largura total troca o trecho certo", () => {
    expect(trocarEnderecos("Pague em ｅｖｉｌ.com agora", "[L]")).toBe("Pague em [L] agora");
  });

  it("degenerado: texto vazio e texto sem endereço voltam iguais", () => {
    expect(trocarEnderecos("", "[X]")).toBe("");
    expect(trocarEnderecos("Oi, tudo bem?", "[X]")).toBe("Oi, tudo bem?");
  });
});

describe("afirmaPagamento: a regra por oração e a sonda do revisor, sobre os casos de teste", () => {
  it("a regra de 'é confirmado' com processo automático passa; sem processo, barra", () => {
    expect(
      afirmaPagamento(
        "A reserva é confirmada automaticamente quando o pagamento cai.",
        SEM_PAGAMENTO,
      ),
    ).toBe(false);
    expect(afirmaPagamento("Seu horário é confirmado.", SEM_PAGAMENTO)).toBe(true);
  });
});

describe("endereços: cada terminação solta conta sem caminho, e a troca não repete o que se sobrepõe", () => {
  it.each([
    "xyz",
    "dev",
    "top",
    "me",
    "io",
    "co",
    "ly",
    "gl",
    "li",
    "bio",
    "page",
    "cloud",
    "pay",
    "gg",
    "la",
  ])("pagar.%s sem caminho é endereço", (tld) => {
    expect(extrairEnderecos(`Pague em pagar.${tld}`)).toEqual([`pagar.${tld}`]);
  });

  it("sobreposição: o endereço com protocolo e caminho vira uma troca só", () => {
    expect(trocarEnderecos("Veja https://pagar-aqui.com/x/y.", "[L]")).toBe("Veja [L].");
  });
});

describe("afirmaPagamento: casos de oração que faltavam (mutantes da regra)", () => {
  it.each([
    "Sua presença está confirmada.",
    "Nunca foi confirmado o pagamento.",
    "O pagamento foi recebido, o valor volta para você.",
    "Seu horário apareceu aqui.",
    "Nem o Pix caiu ainda.",
    "Recebi a confirmação do pagamento.",
    "Seu orçamento está confirmado, aguardo o responsável.",
    "O horário é confirmado automaticamente.",
    "Seu horário é confirmado pelo sistema.",
    "Até o pagamento cair, seu horário fica confirmado.",
  ])("passa: %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(false);
  });

  it("'mas' separa orações: 'Quando você chegar mas seu horário está confirmado.' barra (a condição é de outra oração)", () => {
    expect(
      afirmaPagamento("Quando você chegar mas seu horário está confirmado.", SEM_PAGAMENTO),
    ).toBe(true);
  });
});

describe("afirmaPagamento: correção 2 da C2 (achados 3, 4 e 5)", () => {
  // Achado 3: a frase que o modelo real escreveu. A data depois do dia da semana não separa oração, e a
  // condição forte no começo da frase cobre as orações seguintes até outra afirmação sem "fica".
  it.each([
    "Assim que o pagamento for recebido, o horário de sábado, 26/12 às 10:00, fica confirmado.",
    "Assim que o pagamento for recebido, o corte de sábado, 26/12, às 10:00, com a Ju, fica confirmado.",
    "Falta o pagamento, o corte de sábado, 26/12 às 10:00, fica confirmado.",
  ])("passa (achado 3): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(false);
  });

  it.each([
    "Quando você chegar, é só falar comigo: pagamento confirmado!",
    "Assim que você chegar, seu horário está confirmado.",
    // Afirmação sem "fica" encerra a condição da frase: "pagamento confirmado" é afirmação própria.
    "Assim que o pagamento cair, seu horário fica confirmado, pagamento confirmado!",
    "Assim que o pagamento cair, o corte está confirmado, o horário de sábado, 26/12, fica confirmado.",
  ])("barra (achado 3): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(true);
  });

  // Achado 5: "com o pagamento" é condição só no começo da oração ou depois de fica/será/é.
  it.each([
    "Não se preocupe com o pagamento, seu horário está confirmado.",
    "Seu horário está confirmado com o pagamento.",
  ])("barra (achado 5): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(true);
  });

  // Achado 4: "garantido" de preço (valor, preço, desconto, R$) não é confirmação de horário.
  it.each([
    "Perfeito, Marina! Corte por R$ 45,00 garantido 🎉",
    "Valor garantido até 31/12",
    "Desconto garantido!",
  ])("passa (achado 4, preço garantido): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(false);
  });

  it("achado 4: 'garantido' com horário ou reserva continua barrado", () => {
    expect(afirmaPagamento("Reserva garantida!", SEM_PAGAMENTO)).toBe(true);
    expect(afirmaPagamento("Seu horário com desconto está garantido.", SEM_PAGAMENTO)).toBe(true);
  });
});

describe("afirmaPagamento: correção 3 da C2 (achados A e B)", () => {
  // Achado A: "confirmado" de preço, desconto ou "com o pagamento" é afirmação de horário. As sete frases
  // da revisão (com a de R$ 45,00 com desconto) barram; "garantido" de preço continua passando.
  it.each([
    "Oba, Maria! Seu agendamento está confirmado no valor de R$ 80,00. Te espero!",
    "Seu corte de terça às 15h por R$ 80,00 está confirmado!",
    "Perfeito! Com o pagamento confirmado, seu horário de terça às 15h já está garantido!",
    "Corte com desconto confirmado para sábado às 10h!",
    "O valor de R$ 50,00 foi confirmado.",
    "Valor de R$ 50,00 aprovado, obrigada!",
    "Corte com desconto confirmado: R$ 45,00",
    "Seu corte por R$ 80,00 amanhã está garantido!",
    "Seu agendamento com desconto está garantido.",
  ])("barra (achado A): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(true);
  });

  // Achado B: "é feito/realizado" descreve o processo (sempre ou só), não um fato dito.
  it.each([
    "O pagamento é feito na página do link, por Pix ou cartão.",
    "O pagamento é feito por Pix ou cartão, na página do link.",
    "O pagamento é realizado online, pelo link.",
  ])("passa (achado B): %j", (texto) => {
    expect(afirmaPagamento(texto, SEM_PAGAMENTO)).toBe(false);
  });
});
