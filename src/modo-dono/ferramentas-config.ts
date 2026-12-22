/**
 * As 8 ferramentas de configuração do Modo Dono (fatia 2.1c-1, PR C): o que cada uma faz, sem
 * definição nem Zod (essas ficam em `ferramentas-dono.ts`, que despacha para cá). Nenhuma grava:
 * `preparar_*` só monta a ação (`prepararMudanca`) e devolve o resumo; quem muda a configuração é o
 * "sim" do dono (R17). Os textos de recusa e de orientação estão aqui letra por letra (briefing prC,
 * seção 3.6); mudar um deles é mudar o teste.
 */
import { randomUUID } from "node:crypto";
import type {
  AtendimentoNaSemana,
  ConfiguracaoDoDono,
  EntradaMudanca,
  MotivoRecusaDono,
  ProfissionalDaConfiguracao,
} from "../db/modo-dono-acoes.ts";
import {
  AGENDAMENTO_MAX_MINUTOS,
  AGENDAMENTO_MIN_MINUTOS,
  ehHoraLocal,
  lerTextoObrigatorio,
  lerTextoOpcional,
} from "../dominio/agenda.ts";
import { formatarReais } from "../dominio/dinheiro.ts";
import {
  DIAS_NA_TELA,
  type DiaSemana,
  haSobreposicao,
  type Intervalo,
} from "../dominio/horarios.ts";
import type { TipoPreco } from "../dominio/orcamentos.ts";
import { INFORMACOES_NEGOCIO_MAX, lerNomeAtendente } from "../dominio/secretaria.ts";
import type { AmbienteFerramentasDono } from "./ferramentas-dono.ts";
import {
  cabeNoResumo,
  conferirPrecoDoDono,
  diasQueMudamNoHorario,
  dizerHorario,
  dizerPreco,
  type LinhaDePreco,
  type ModoDoTexto,
  type MotivoPrecoDoDono,
  montarAtendimento,
  montarDesconto,
  montarHorario,
  montarInformacao,
  montarPreco,
  montarServico,
  montarServicoNovo,
  NOME_DO_DIA_NO_TEXTO,
  perguntaDeDiaAmbiguo,
  type QuemFaz,
  type ResultadoMontagem,
  soPorcentagemQueEAumento,
  soValorQueEAumento,
  temMarcaDeRepeticao,
  textoGanhaValor,
  textoResultante,
  textoTemFecho,
  textoTemValor,
} from "./mudancas-conversa.ts";
import { conferirPorcentagemDoDono } from "./porcentagem-do-dono.ts";
import { conferirValorDoDono } from "./valor-do-dono.ts";

/** As 8 ferramentas de configuração (os nomes novos da PR C). */
export type NomeFerramentaDeConfig =
  | "ver_configuracao"
  | "preparar_preco"
  | "preparar_servico_novo"
  | "preparar_servico"
  | "preparar_horario"
  | "preparar_desconto"
  | "preparar_informacao"
  | "preparar_atendente";

export type ResultadoDeConfig =
  | { readonly tipo: "dados"; readonly dados: Record<string, unknown> }
  | { readonly tipo: "recusa"; readonly codigo: string; readonly orientacao: string }
  | { readonly tipo: "motivo"; readonly motivo: MotivoRecusaDono }
  | { readonly tipo: "preparar"; readonly entrada: EntradaMudanca };

// ---------------------------------------------------------------------------------------------
// Textos (3.6), letra por letra
// ---------------------------------------------------------------------------------------------

const ORIENTACAO_DO_PRECO: Readonly<Record<MotivoPrecoDoDono, string>> = {
  valor_nao_escrito:
    "O dono não escreveu esse preço nesta mensagem. Peça o preço final em números, com o nome do serviço junto. Diga: Escreva, por exemplo: corte 55",
  valor_ilegivel: "Não entendi o preço. Peça ao dono para escrever assim: corte 55 ou corte 55,50.",
  preco_zero: "Preço zero só no painel. Diga isso ao dono.",
  valor_alto: "O valor passa de R$ 1.000.000,00. Peça ao dono para conferir.",
  numero_nao_e_preco:
    "Esse número, no texto do dono, é quantidade, duração, horário, dia, aumento ou desconto, não o preço final. Não calcule. Peça o preço final em números. Diga: Escreva, por exemplo: corte para 55",
};

const ORIENTACAO_DO_LIMITE: Readonly<Record<string, string>> = {
  valor_nao_escrito:
    "O dono não escreveu esse valor nesta mensagem. Peça para escrever o valor em números.",
  valor_ilegivel: "Não entendi o valor. Peça ao dono para escrever assim: 300 ou 300,00.",
  valor_alto: "O valor passa de R$ 1.000.000,00. Peça ao dono para conferir.",
};

/** Aumento ou redução no limite ou na porcentagem do desconto (D68): o número não é o valor final. */
const AUMENTO_OU_REDUCAO =
  "No texto do dono esse número é aumento ou redução, não o valor final. Não calcule. Pergunte ao dono o valor final. Diga: Escreva, por exemplo: desconto máximo para 15% ou acima de 300 eu decido";

const ORIENTACAO_DA_PORCENTAGEM: Readonly<Record<string, string>> = {
  porcentagem_nao_escrita:
    "O dono não escreveu essa porcentagem nesta mensagem. Peça para escrever, por exemplo: desconto máximo 15%.",
  porcentagem_ilegivel: "Não entendi a porcentagem. Peça ao dono para escrever assim: 15%.",
  porcentagem_alta: "O desconto máximo vai de 0 a 100%.",
};

const SERVICO_INATIVO =
  "Esse serviço não está ativo. Para mexer nele, reative antes com preparar_servico (situacao ativo).";
const RESUMO_GRANDE_PRECO =
  "O resumo ficou grande demais para confirmar por mensagem. Diga ao dono: Mande menos serviços por vez.";
const RESUMO_GRANDE_OUTRO =
  "O resumo ficou grande demais para confirmar por mensagem. Diga ao dono para mandar um trecho menor ou mudar no painel.";
const FALTA_VALOR =
  "Falta o preço. Peça ao dono o preço final em números. Diga: Escreva, por exemplo: corte 55";
const FALTA_CAMPO = "Falta dizer o que muda. Confira os campos da ferramenta.";
const ENTRADA_INVALIDA = "Confira os campos da ferramenta e tente de novo.";
const NOME_INVALIDO_SERVICO = "O nome do serviço precisa ter de 1 a 120 letras, numa linha só.";
const NOME_INVALIDO_ATENDENTE =
  "O nome da atendente tem até 40 letras: só letras, espaço, apóstrofo e hífen.";
const ENDERECO_INVALIDO = "O endereço tem de 1 a 300 letras, numa linha só.";
const TEXTO_INVALIDO =
  "O texto de informações vai até 4.000 letras, sem caractere de controle. Peça um texto menor ao dono.";
const TEXTO_COM_VALOR =
  "Texto com preço ou porcentagem não entra por aqui: esse texto se ajusta no painel. O preço de tabela se muda com preparar_preco. Diga isso ao dono.";
const TRECHO_NAO_ENCONTRADO =
  "Esse trecho não está no texto de informações, letra por letra. Veja o texto com ver_configuracao (assunto textos) e copie o trecho exato.";
const TRECHO_REPETIDO =
  "Esse trecho aparece mais de uma vez no texto. Copie um trecho maior, que apareça uma vez só.";
const SERVICO_REPETIDO = "O mesmo serviço apareceu duas vezes. Mande cada serviço uma vez só.";
const HORARIO_INVALIDO =
  "Cada intervalo começa antes de terminar e não cruza outro. Confira as horas com o dono.";
const SO_UM_DIA =
  "O horário de funcionamento vale para toda semana. Para fechar só um dia, use preparar_bloqueio (um profissional por vez). Abrir um dia fora do horário não dá por aqui: diga isso ao dono.";
const DURACAO_INVALIDA = "A duração vai de 5 a 720 minutos. Confira com o dono.";
const NOME_REPETIDO_NOVO =
  "Já existe um serviço com esse nome. Diga ao dono: Esse serviço já está cadastrado.";
const NOME_REPETIDO_OUTRO = "Já existe outro serviço com esse nome. Peça outro nome ao dono.";
const LIMITE_ZERO = "Zero não vale. Para tirar esse valor, use sem_limite.";
const FALTA_FORMA =
  "Esse serviço é sob orçamento. Pergunte ao dono se o preço passa a ser fixo ou a partir de, e peça a forma e o preço na mesma mensagem. Diga: Escreva, por exemplo: fixo 400 ou a partir de 400";
/** Sob orçamento sem preço de tabela valendo: o preço guardado não volta sozinho (A1, D63). */
const FALTA_VALOR_SEM_TABELA =
  "Falta o preço: serviço sob orçamento não tem preço de tabela valendo. Peça ao dono a forma e o preço na mesma mensagem. Diga: Escreva, por exemplo: fixo 400 ou a partir de 400";
const VALOR_SOBRANDO =
  "Sob orçamento não tem preço de tabela. Confirme com o dono se é sob orçamento (sem valor) ou preço fixo.";

/**
 * Todos os textos fixos que a configuração devolve ao modelo (orientações e recusas). A varredura
 * da guarda de "afirma que gravou" (rodada 2, 4.5) percorre esta lista: cada texto tem de passar.
 */
export const TEXTOS_FIXOS_DE_CONFIG: readonly string[] = [
  ...Object.values(ORIENTACAO_DO_PRECO),
  ...Object.values(ORIENTACAO_DO_LIMITE),
  ...Object.values(ORIENTACAO_DA_PORCENTAGEM),
  SERVICO_INATIVO,
  RESUMO_GRANDE_PRECO,
  RESUMO_GRANDE_OUTRO,
  FALTA_VALOR,
  FALTA_VALOR_SEM_TABELA,
  FALTA_FORMA,
  FALTA_CAMPO,
  ENTRADA_INVALIDA,
  NOME_INVALIDO_SERVICO,
  NOME_INVALIDO_ATENDENTE,
  ENDERECO_INVALIDO,
  TEXTO_INVALIDO,
  TEXTO_COM_VALOR,
  AUMENTO_OU_REDUCAO,
  TRECHO_NAO_ENCONTRADO,
  TRECHO_REPETIDO,
  SERVICO_REPETIDO,
  HORARIO_INVALIDO,
  SO_UM_DIA,
  DURACAO_INVALIDA,
  NOME_REPETIDO_NOVO,
  NOME_REPETIDO_OUTRO,
  LIMITE_ZERO,
  VALOR_SOBRANDO,
];

// ---------------------------------------------------------------------------------------------
// Ajudantes
// ---------------------------------------------------------------------------------------------

const recusa = (codigo: string, orientacao: string): ResultadoDeConfig => ({
  tipo: "recusa",
  codigo,
  orientacao,
});

const motivo = (m: MotivoRecusaDono): ResultadoDeConfig => ({ tipo: "motivo", motivo: m });

/** A montagem vira o resultado da ferramenta: nada muda vira recusa; grande demais vira recusa; senão prepara. */
function daMontagem(r: ResultadoMontagem, orientacaoSeGrande: string): ResultadoDeConfig {
  if (r.tipo === "nada_muda") {
    return recusa("nada_muda", `Diga ao dono, com estas palavras: ${r.frase}`);
  }
  if (!cabeNoResumo(r.entrada.resumo)) {
    return recusa("resumo_grande", orientacaoSeGrande);
  }
  return { tipo: "preparar", entrada: r.entrada };
}

const DIA_DO_NOME: Readonly<Record<string, DiaSemana>> = {
  domingo: 0,
  segunda: 1,
  terca: 2,
  quarta: 3,
  quinta: 4,
  sexta: 5,
  sabado: 6,
};

/** Campo texto do `Record` de entrada (o Zod já conferiu o tipo). */
const texto = (e: Record<string, unknown>, campo: string): string | undefined =>
  typeof e[campo] === "string" ? (e[campo] as string) : undefined;

/** Quantas vezes `trecho` aparece em `atual`, sem sobreposição. */
function ocorrencias(atual: string, trecho: string): number {
  return atual.split(trecho).length - 1;
}

// ---------------------------------------------------------------------------------------------
// ver_configuracao (só leitura)
// ---------------------------------------------------------------------------------------------

function verConfiguracao(cfg: ConfiguracaoDoDono, assunto: string): ResultadoDeConfig {
  switch (assunto) {
    case "servicos":
      return {
        tipo: "dados",
        dados: {
          servicos: cfg.servicos.map((s) => ({
            codigo: s.codigo,
            nome: s.nome,
            duracao_min: s.duracaoMin,
            preco: dizerPreco(s.tipoPreco, s.precoCentavos),
            forma: s.tipoPreco,
            situacao: s.ativo ? "ativo" : "desativado",
          })),
          profissionais: cfg.profissionais.map((p) => ({ codigo: p.codigo, nome: p.nome })),
        },
      };
    case "horarios":
      return {
        tipo: "dados",
        dados: {
          horarios: DIAS_NA_TELA.map((dia) => ({
            dia: NOME_DO_DIA_NO_TEXTO[dia],
            funciona: dizerHorario(cfg.semana[dia]),
          })),
        },
      };
    case "descontos":
      return {
        tipo: "dados",
        dados: {
          maximo_geral: `${cfg.regras.descontoMaximoPct} %`,
          dono_decide_acima_de:
            cfg.regras.limiteDonoCentavos === null
              ? "sem limite"
              : formatarReais(cfg.regras.limiteDonoCentavos),
          por_servico: cfg.servicos
            .filter((s) => s.ativo)
            .map((s) => ({
              codigo: s.codigo,
              nome: s.nome,
              maximo: s.descontoMaximoPct === null ? "o da empresa" : `${s.descontoMaximoPct} %`,
            })),
        },
      };
    case "textos":
      return { tipo: "dados", dados: { informacoes: cfg.atendimento.informacoesNegocio } };
    default:
      return {
        tipo: "dados",
        dados: {
          nome: cfg.atendimento.nomeAtendente,
          tom: cfg.atendimento.tom,
          endereco: cfg.endereco,
          diz_quanto_custa: cfg.atendimento.informarPrecos,
        },
      };
  }
}

// ---------------------------------------------------------------------------------------------
// preparar_preco (3.5)
// ---------------------------------------------------------------------------------------------

interface ItemDePreco {
  readonly servico: string;
  readonly valor_escrito_pelo_dono?: string;
  readonly tipo: "manter" | "fixo" | "a_partir_de" | "sob_orcamento";
}

function prepararPreco(
  amb: AmbienteFerramentasDono,
  cfg: ConfiguracaoDoDono,
  itens: readonly ItemDePreco[],
): ResultadoDeConfig {
  const linhas: LinhaDePreco[] = [];
  const vistos = new Set<string>();
  for (const item of itens) {
    const servico = cfg.servicos.find((s) => s.codigo === item.servico);
    if (servico === undefined) {
      return motivo("codigo_desconhecido");
    }
    if (vistos.has(servico.id)) {
      return recusa("servico_repetido", SERVICO_REPETIDO);
    }
    vistos.add(servico.id);
    if (!servico.ativo) {
      return recusa("servico_inativo", SERVICO_INATIVO);
    }
    const forma: TipoPreco = item.tipo === "manter" ? servico.tipoPreco : item.tipo;
    const valor = item.valor_escrito_pelo_dono;
    if (forma === "sob_orcamento") {
      if (valor !== undefined) {
        return item.tipo === "manter"
          ? recusa("falta_forma", FALTA_FORMA)
          : recusa("valor_sobrando", VALOR_SOBRANDO);
      }
      linhas.push({ servico, precoCentavos: servico.precoCentavos, tipoPreco: forma });
      continue;
    }
    if (valor !== undefined) {
      const conferido = conferirPrecoDoDono(valor, amb.mensagensDoDono);
      if (!conferido.ok) {
        return recusa(conferido.motivo, ORIENTACAO_DO_PRECO[conferido.motivo]);
      }
      linhas.push({ servico, precoCentavos: conferido.centavos, tipoPreco: forma });
      continue;
    }
    // Sem valor: o preço fica o atual. "manter" sem valor, um preço em zero, ou um serviço que hoje
    // é sob orçamento (com preço guardado, que não volta: A1) pede o valor.
    if (
      item.tipo === "manter" ||
      servico.precoCentavos === 0 ||
      servico.tipoPreco === "sob_orcamento"
    ) {
      return recusa(
        "falta_valor",
        servico.tipoPreco === "sob_orcamento" ? FALTA_VALOR_SEM_TABELA : FALTA_VALOR,
      );
    }
    linhas.push({ servico, precoCentavos: servico.precoCentavos, tipoPreco: forma });
  }
  return daMontagem(montarPreco(linhas, cfg.atendimento.informacoesNegocio), RESUMO_GRANDE_PRECO);
}

// ---------------------------------------------------------------------------------------------
// preparar_servico_novo (3.5)
// ---------------------------------------------------------------------------------------------

function prepararServicoNovo(
  amb: AmbienteFerramentasDono,
  cfg: ConfiguracaoDoDono,
  e: Record<string, unknown>,
): ResultadoDeConfig {
  const nome = lerTextoObrigatorio(e.nome, 120);
  if (nome === null || textoTemFecho(nome)) {
    return recusa("nome_invalido", NOME_INVALIDO_SERVICO);
  }
  const duracao = e.duracao_min as number;
  if (duracao < AGENDAMENTO_MIN_MINUTOS || duracao > AGENDAMENTO_MAX_MINUTOS) {
    return recusa("duracao_invalida", DURACAO_INVALIDA);
  }
  const tipo = e.tipo as TipoPreco;
  const valor = texto(e, "valor_escrito_pelo_dono");
  let precoCentavos = 0;
  if (tipo === "sob_orcamento") {
    if (valor !== undefined) {
      return recusa("valor_sobrando", VALOR_SOBRANDO);
    }
  } else if (valor === undefined) {
    return recusa("falta_valor", FALTA_VALOR);
  } else {
    const conferido = conferirPrecoDoDono(valor, amb.mensagensDoDono);
    if (!conferido.ok) {
      return recusa(conferido.motivo, ORIENTACAO_DO_PRECO[conferido.motivo]);
    }
    precoCentavos = conferido.centavos;
  }
  const igual = cfg.servicos.find((s) => s.nome.toLowerCase() === nome.toLowerCase());
  if (igual !== undefined) {
    if (igual.ativo) {
      return recusa("nome_repetido", NOME_REPETIDO_NOVO);
    }
    return recusa(
      "servico_desativado_existe",
      `Já existe um serviço com esse nome, fora de uso (código ${igual.codigo}). Pergunte ao dono se quer reativar; se sim, use preparar_servico com situacao ativo.`,
    );
  }
  const codigos = e.profissionais as string[];
  if (new Set(codigos).size !== codigos.length) {
    return recusa("entrada_invalida", ENTRADA_INVALIDA);
  }
  const escolhidos: ProfissionalDaConfiguracao[] = [];
  for (const codigo of codigos) {
    const profissional = cfg.profissionais.find((p) => p.codigo === codigo);
    if (profissional === undefined) {
      return motivo("codigo_desconhecido");
    }
    escolhidos.push(profissional);
  }
  const ativos = cfg.profissionais;
  let quemFaz: QuemFaz;
  const unico = ativos[0];
  if (escolhidos.length > 0) {
    quemFaz = {
      tipo: "lista",
      ids: escolhidos.map((p) => p.id),
      nomes: escolhidos.map((p) => p.nome),
    };
  } else if (ativos.length === 0) {
    quemFaz = { tipo: "nenhum" };
  } else if (ativos.length === 1 && unico !== undefined) {
    quemFaz = { tipo: "unico", id: unico.id, nome: unico.nome };
  } else {
    const nomes = ativos.map((p) => p.nome).join(", ");
    // Sob orçamento não tem preço para repetir (B2).
    return recusa(
      "falta_profissional",
      tipo === "sob_orcamento"
        ? `Pergunte ao dono quem faz o serviço (${nomes}).`
        : `Pergunte ao dono quem faz o serviço (${nomes}) e peça para escrever o preço de novo na mesma mensagem.`,
    );
  }
  return daMontagem(
    montarServicoNovo({
      id: randomUUID(),
      nome,
      duracaoMin: duracao,
      tipoPreco: tipo,
      precoCentavos,
      quemFaz,
    }),
    RESUMO_GRANDE_OUTRO,
  );
}

// ---------------------------------------------------------------------------------------------
// preparar_servico (3.5)
// ---------------------------------------------------------------------------------------------

function prepararServico(cfg: ConfiguracaoDoDono, e: Record<string, unknown>): ResultadoDeConfig {
  const servico = cfg.servicos.find((s) => s.codigo === e.servico);
  if (servico === undefined) {
    return motivo("codigo_desconhecido");
  }
  const novoNome = texto(e, "novo_nome");
  const duracao = typeof e.duracao_min === "number" ? e.duracao_min : undefined;
  const situacao = texto(e, "situacao");
  if (novoNome === undefined && duracao === undefined && situacao === undefined) {
    return recusa("falta_campo", FALTA_CAMPO);
  }
  let nomeFinal: string | undefined;
  if (novoNome !== undefined) {
    const lido = lerTextoObrigatorio(novoNome, 120);
    if (lido === null || textoTemFecho(lido)) {
      return recusa("nome_invalido", NOME_INVALIDO_SERVICO);
    }
    if (lido !== servico.nome) {
      if (
        cfg.servicos.some(
          (outro) => outro.id !== servico.id && outro.nome.toLowerCase() === lido.toLowerCase(),
        )
      ) {
        return recusa("nome_repetido", NOME_REPETIDO_OUTRO);
      }
      nomeFinal = lido;
    }
  }
  if (
    duracao !== undefined &&
    (duracao < AGENDAMENTO_MIN_MINUTOS || duracao > AGENDAMENTO_MAX_MINUTOS)
  ) {
    return recusa("duracao_invalida", DURACAO_INVALIDA);
  }
  const duracaoFinal =
    duracao !== undefined && duracao !== servico.duracaoMin ? duracao : undefined;
  const ativoPedido = situacao === undefined ? undefined : situacao === "ativo";
  const ativoFinal =
    ativoPedido !== undefined && ativoPedido !== servico.ativo ? ativoPedido : undefined;
  return daMontagem(
    montarServico(servico, {
      ...(nomeFinal !== undefined ? { nome: nomeFinal } : {}),
      ...(duracaoFinal !== undefined ? { duracaoMin: duracaoFinal } : {}),
      ...(ativoFinal !== undefined ? { ativo: ativoFinal } : {}),
    }),
    RESUMO_GRANDE_OUTRO,
  );
}

// ---------------------------------------------------------------------------------------------
// preparar_horario (3.5)
// ---------------------------------------------------------------------------------------------

async function prepararHorario(
  amb: AmbienteFerramentasDono,
  cfg: ConfiguracaoDoDono,
  e: Record<string, unknown>,
): Promise<ResultadoDeConfig> {
  const nomes = e.dias as string[];
  const intervalos = e.intervalos as Array<{ inicio: string; fim: string }>;
  const dias = nomes.map((n) => DIA_DO_NOME[n] as DiaSemana);
  if (new Set(dias).size !== dias.length) {
    return recusa("entrada_invalida", ENTRADA_INVALIDA);
  }
  const horas: Intervalo[] = intervalos.map((i) => ({ inicio: i.inicio, fim: i.fim }));
  for (const i of horas) {
    if (!ehHoraLocal(i.inicio) || !ehHoraLocal(i.fim) || i.inicio >= i.fim) {
      return recusa("horario_invalido", HORARIO_INVALIDO);
    }
  }
  if (haSobreposicao(horas)) {
    return recusa("horario_invalido", HORARIO_INVALIDO);
  }
  if (e.toda_semana !== true) {
    return recusa("so_um_dia", SO_UM_DIA);
  }
  if (!temMarcaDeRepeticao(amb.mensagensDoDono)) {
    return recusa(
      "dia_ambiguo",
      `O dono não disse se vale sempre. Pergunte, com estas palavras: ${perguntaDeDiaAmbiguo(dias)} Se for para fechar só nesse dia, use preparar_bloqueio (um profissional por vez). Abrir só nesse dia não dá por aqui: diga isso ao dono.`,
    );
  }
  const pedidos = dias.map((dia) => ({ dia, intervalos: horas }));
  const mudam = diasQueMudamNoHorario(cfg.semana, pedidos);
  let atendimentos: readonly AtendimentoNaSemana[] = [];
  if (mudam.length > 0) {
    const lidos = await amb.acoes.atendimentosFuturosNosDias(amb.ctx, mudam);
    if (!lidos.ok) {
      return motivo(lidos.motivo);
    }
    atendimentos = lidos.atendimentos;
  }
  return daMontagem(
    montarHorario(cfg.semana, pedidos, atendimentos, cfg.atendimento.informacoesNegocio),
    RESUMO_GRANDE_OUTRO,
  );
}

// ---------------------------------------------------------------------------------------------
// preparar_desconto (3.5)
// ---------------------------------------------------------------------------------------------

function prepararDesconto(
  amb: AmbienteFerramentasDono,
  cfg: ConfiguracaoDoDono,
  e: Record<string, unknown>,
): ResultadoDeConfig {
  const pct = texto(e, "porcentagem_escrita_pelo_dono");
  const limite = texto(e, "limite_escrito_pelo_dono");
  const semLimite = e.sem_limite === true;
  const cod = texto(e, "servico");
  if (e.alvo === "geral") {
    if (cod !== undefined) {
      return recusa("entrada_invalida", ENTRADA_INVALIDA);
    }
    if (pct === undefined && limite === undefined && !semLimite) {
      return recusa("falta_campo", FALTA_CAMPO);
    }
    if (limite !== undefined && semLimite) {
      return recusa("entrada_invalida", ENTRADA_INVALIDA);
    }
    let pctNova: number | undefined;
    if (pct !== undefined) {
      const conferida = conferirPorcentagemDoDono(pct, amb.mensagensDoDono);
      if (!conferida.ok) {
        return recusa(
          conferida.motivo,
          ORIENTACAO_DA_PORCENTAGEM[conferida.motivo] ?? ENTRADA_INVALIDA,
        );
      }
      if (soPorcentagemQueEAumento(conferida.percentual, amb.mensagensDoDono)) {
        return recusa("aumento_ou_reducao", AUMENTO_OU_REDUCAO);
      }
      pctNova = conferida.percentual;
    }
    let limiteNovo: number | null | undefined;
    if (limite !== undefined) {
      const conferido = conferirValorDoDono(limite, amb.mensagensDoDono);
      if (!conferido.ok) {
        if (conferido.motivo === "valor_zero") {
          return recusa("limite_zero", LIMITE_ZERO);
        }
        return recusa(conferido.motivo, ORIENTACAO_DO_LIMITE[conferido.motivo] ?? ENTRADA_INVALIDA);
      }
      if (soValorQueEAumento(conferido.centavos, amb.mensagensDoDono)) {
        return recusa("aumento_ou_reducao", AUMENTO_OU_REDUCAO);
      }
      limiteNovo = conferido.centavos;
    } else if (semLimite) {
      limiteNovo = null;
    }
    return daMontagem(
      montarDesconto({
        tipo: "geral",
        regras: cfg.regras,
        ...(pctNova !== undefined ? { pctNova } : {}),
        ...(limiteNovo !== undefined ? { limiteNovo } : {}),
      }),
      RESUMO_GRANDE_OUTRO,
    );
  }
  // alvo "servico"
  if (cod === undefined || pct === undefined) {
    return recusa("falta_campo", FALTA_CAMPO);
  }
  if (limite !== undefined || semLimite) {
    return recusa("entrada_invalida", ENTRADA_INVALIDA);
  }
  const servico = cfg.servicos.find((s) => s.codigo === cod);
  if (servico === undefined) {
    return motivo("codigo_desconhecido");
  }
  if (!servico.ativo) {
    return recusa("servico_inativo", SERVICO_INATIVO);
  }
  const conferida = conferirPorcentagemDoDono(pct, amb.mensagensDoDono);
  if (!conferida.ok) {
    return recusa(
      conferida.motivo,
      ORIENTACAO_DA_PORCENTAGEM[conferida.motivo] ?? ENTRADA_INVALIDA,
    );
  }
  if (soPorcentagemQueEAumento(conferida.percentual, amb.mensagensDoDono)) {
    return recusa("aumento_ou_reducao", AUMENTO_OU_REDUCAO);
  }
  return daMontagem(
    montarDesconto({ tipo: "servico", servico, pctNova: conferida.percentual }),
    RESUMO_GRANDE_OUTRO,
  );
}

// ---------------------------------------------------------------------------------------------
// preparar_informacao (3.5)
// ---------------------------------------------------------------------------------------------

function prepararInformacao(
  cfg: ConfiguracaoDoDono,
  e: Record<string, unknown>,
): ResultadoDeConfig {
  const modo = e.modo as ModoDoTexto;
  const trecho = texto(e, "trecho_atual");
  const novo = texto(e, "texto_novo");
  const faltaCampo =
    modo === "acrescentar"
      ? novo === undefined || trecho !== undefined
      : modo === "trocar"
        ? novo === undefined || trecho === undefined
        : trecho === undefined || novo !== undefined;
  if (faltaCampo) {
    return recusa("falta_campo", FALTA_CAMPO);
  }
  let textoLido: string | undefined;
  if (novo !== undefined) {
    const lido = lerTextoObrigatorio(novo, INFORMACOES_NEGOCIO_MAX, true);
    if (lido === null || textoTemFecho(novo)) {
      return recusa("texto_invalido", TEXTO_INVALIDO);
    }
    if (textoTemValor(lido)) {
      return recusa("texto_com_valor", TEXTO_COM_VALOR);
    }
    textoLido = lido;
  }
  const atual = cfg.atendimento.informacoesNegocio;
  if (trecho !== undefined) {
    const n = trecho.trim() === "" || atual === null ? 0 : ocorrencias(atual, trecho);
    if (n === 0) {
      return recusa("trecho_nao_encontrado", TRECHO_NAO_ENCONTRADO);
    }
    if (n > 1) {
      return recusa("trecho_repetido", TRECHO_REPETIDO);
    }
  }
  const resultado = textoResultante(atual, modo, trecho, textoLido);
  // D69: o texto como fica depois da troca não pode ganhar valor que o atual não tinha.
  if (textoGanhaValor(atual, resultado)) {
    return recusa("texto_com_valor", TEXTO_COM_VALOR);
  }
  const conferido =
    resultado === null ? null : lerTextoOpcional(resultado, INFORMACOES_NEGOCIO_MAX, true);
  if (conferido === undefined || conferido !== resultado) {
    return recusa("texto_invalido", TEXTO_INVALIDO);
  }
  return daMontagem(
    montarInformacao(atual, resultado, modo, trecho, textoLido),
    RESUMO_GRANDE_OUTRO,
  );
}

// ---------------------------------------------------------------------------------------------
// preparar_atendente (3.5)
// ---------------------------------------------------------------------------------------------

function prepararAtendente(cfg: ConfiguracaoDoDono, e: Record<string, unknown>): ResultadoDeConfig {
  const nome = texto(e, "nome");
  const tom = texto(e, "tom");
  const endereco = texto(e, "endereco");
  const dizer = typeof e.dizer_quanto_custa === "boolean" ? e.dizer_quanto_custa : undefined;
  if (nome === undefined && tom === undefined && endereco === undefined && dizer === undefined) {
    return recusa("falta_campo", FALTA_CAMPO);
  }
  let nomeLido: string | undefined;
  if (nome !== undefined) {
    const lido = lerNomeAtendente(nome);
    if (lido === null || textoTemFecho(lido)) {
      return recusa("nome_invalido", NOME_INVALIDO_ATENDENTE);
    }
    nomeLido = lido;
  }
  let enderecoLido: string | undefined;
  if (endereco !== undefined) {
    const lido = lerTextoObrigatorio(endereco, 300);
    if (lido === null || textoTemFecho(lido)) {
      return recusa("endereco_invalido", ENDERECO_INVALIDO);
    }
    enderecoLido = lido;
  }
  return daMontagem(
    montarAtendimento(
      {
        nomeAtendente: cfg.atendimento.nomeAtendente,
        tom: cfg.atendimento.tom,
        informarPrecos: cfg.atendimento.informarPrecos,
        endereco: cfg.endereco,
      },
      {
        ...(nomeLido !== undefined ? { nome: nomeLido } : {}),
        ...(tom !== undefined ? { tom: tom as ConfiguracaoDoDono["atendimento"]["tom"] } : {}),
        ...(enderecoLido !== undefined ? { endereco: enderecoLido } : {}),
        ...(dizer !== undefined ? { dizerQuantoCusta: dizer } : {}),
      },
    ),
    RESUMO_GRANDE_OUTRO,
  );
}

// ---------------------------------------------------------------------------------------------
// Entrada única
// ---------------------------------------------------------------------------------------------

/**
 * Executa uma das 8 ferramentas de configuração. Todas começam por `lerConfiguracao` (regra 1); os
 * códigos S e P são procurados nessa leitura (regra 2); cada ferramenta confere na ordem escrita em
 * 3.5 e a primeira que falha devolve a recusa, sem preparar nada.
 */
export async function executarFerramentaDeConfig(
  amb: AmbienteFerramentasDono,
  nome: NomeFerramentaDeConfig,
  e: Record<string, unknown>,
): Promise<ResultadoDeConfig> {
  const lida = await amb.acoes.lerConfiguracao(amb.ctx);
  if (!lida.ok) {
    return motivo(lida.motivo);
  }
  const cfg = lida.configuracao;
  switch (nome) {
    case "ver_configuracao":
      return verConfiguracao(cfg, String(e.assunto));
    case "preparar_preco":
      return prepararPreco(amb, cfg, e.itens as ItemDePreco[]);
    case "preparar_servico_novo":
      return prepararServicoNovo(amb, cfg, e);
    case "preparar_servico":
      return prepararServico(cfg, e);
    case "preparar_horario":
      return prepararHorario(amb, cfg, e);
    case "preparar_desconto":
      return prepararDesconto(amb, cfg, e);
    case "preparar_informacao":
      return prepararInformacao(cfg, e);
    case "preparar_atendente":
      return prepararAtendente(cfg, e);
  }
}
