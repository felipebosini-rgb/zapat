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
  ServicoDaConfiguracao,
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
import { type Minimo, minimoCompleto, textoDasFaltas } from "../dominio/ligar-secretaria.ts";
import { SERVICOS_POR_PROFISSIONAL_MAX } from "../dominio/mudancas.ts";
import {
  lerPerguntas,
  PERGUNTA_ORCAMENTO_MAX,
  PERGUNTAS_POR_SERVICO_MAX,
  type TipoPreco,
} from "../dominio/orcamentos.ts";
import { INFORMACOES_NEGOCIO_MAX, lerNomeAtendente } from "../dominio/secretaria.ts";
import type { AmbienteFerramentasDono } from "./ferramentas-dono.ts";
import {
  cabeNoResumo,
  conferirPrecoDoDono,
  diasQueMudamNoHorario,
  dizerHorario,
  dizerPreco,
  type LinhaDePreco,
  type LinhaDeServicoInicial,
  type ModoDoTexto,
  type MotivoPrecoDoDono,
  minutosEscritos,
  montarAtendimento,
  montarDesconto,
  montarEquipe,
  montarHorario,
  montarInformacao,
  montarLigacao,
  montarPerguntas,
  montarPreco,
  montarSemana,
  montarServico,
  montarServicoNovo,
  montarServicosIniciais,
  NOME_DO_DIA_NO_TEXTO,
  type PedidoDeDia,
  type PessoaDaEquipe,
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

/** As ferramentas de configuração: as 8 da PR C e as 5 da configuração guiada (etapa 1). */
export type NomeFerramentaDeConfig =
  | "ver_configuracao"
  | "preparar_preco"
  | "preparar_servico_novo"
  | "preparar_servico"
  | "preparar_horario"
  | "preparar_desconto"
  | "preparar_informacao"
  | "preparar_atendente"
  | "preparar_equipe"
  | "preparar_perguntas_orcamento"
  | "preparar_ligacao"
  | "preparar_servicos_iniciais"
  | "preparar_semana";

export type ResultadoDeConfig =
  | { readonly tipo: "dados"; readonly dados: Record<string, unknown> }
  /** `frase` só vem em `nada_muda`: a frase que o dono ouve dita pelo sistema (acerto 5). */
  | {
      readonly tipo: "recusa";
      readonly codigo: string;
      readonly orientacao: string;
      readonly frase?: string;
    }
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

// Configuração guiada (etapa 1): equipe, perguntas, ligação, serviços iniciais e semana.
const RESUMO_GRANDE_EQUIPE =
  "O resumo ficou grande demais para confirmar por mensagem. Diga ao dono: Mande menos pessoas por vez ou use o painel, em Profissionais.";
const ENTRADA_DA_PESSOA =
  "Para cada pessoa, mande o código P de quem já está na equipe ou o nome de quem é novo, um dos dois.";
const NOME_INVALIDO_PESSOA = "O nome da pessoa precisa ter de 1 a 120 letras, numa linha só.";
const PESSOA_REPETIDA = "A mesma pessoa apareceu duas vezes. Mande cada pessoa uma vez só.";
const SEM_SERVICO_ATIVO =
  "Ainda não há serviço cadastrado. Cadastre os serviços antes e diga isso ao dono.";
const PESSOA_DESATIVADA =
  "Já existe uma pessoa com esse nome, fora da equipe. Reativar é só no painel, em Profissionais. Diga isso ao dono.";
const FALTA_SERVICO_DA_PESSOA =
  "Pergunte ao dono quais serviços essa pessoa faz. Tirar todos os serviços de alguém é só no painel.";
const FAZ_TUDO_COM_LISTA =
  "Quando a pessoa faz tudo, mande servicos vazia. Se ela não faz algum serviço, mande faz_tudo false e a lista.";
/** Nome de quem já está na equipe: manda usar o código (o código vem da conversa, não do modelo). */
const essaPessoaJaEsta = (codigo: string): string =>
  `Essa pessoa já está na equipe (código ${codigo}). Use o código dela no lugar do nome.`;
const PERGUNTA_COM_TEXTO_INVALIDO = `Cada pergunta tem de 1 a ${PERGUNTA_ORCAMENTO_MAX} letras, numa linha só, e são no máximo ${PERGUNTAS_POR_SERVICO_MAX}.`;
const PERGUNTA_COM_VALOR = "Pergunta com preço ou porcentagem não entra. Diga isso ao dono.";
const DIA_REPETIDO = "O mesmo dia apareceu duas vezes. Mande cada dia uma vez só.";
/** Nome de serviço repetido dentro da mesma lista (sem o prefixo "No serviço"). */
const NOME_REPETIDO_NA_LISTA = (nome: string): string =>
  `O serviço ${nome} apareceu duas vezes. Mande cada serviço uma vez só.`;
/** Ligar com o mínimo incompleto: diz o que falta (as faltas vêm de `textoDasFaltas`). */
const orientacaoDoMinimo = (minimo: Minimo): string =>
  `Ainda não dá para ligar: ${textoDasFaltas(minimo)}. Diga isso ao dono e pergunte o que falta.`;
const FALTA_PROFISSIONAL_DA_LISTA = (nomes: string): string =>
  `Pergunte ao dono quem faz esses serviços (${nomes}).`;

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
  RESUMO_GRANDE_EQUIPE,
  ENTRADA_DA_PESSOA,
  NOME_INVALIDO_PESSOA,
  PESSOA_REPETIDA,
  SEM_SERVICO_ATIVO,
  PESSOA_DESATIVADA,
  FALTA_SERVICO_DA_PESSOA,
  FAZ_TUDO_COM_LISTA,
  essaPessoaJaEsta("P1"),
  PERGUNTA_COM_TEXTO_INVALIDO,
  PERGUNTA_COM_VALOR,
  DIA_REPETIDO,
  NOME_REPETIDO_NA_LISTA("Corte"),
  orientacaoDoMinimo({ nome: false, servico: false, horario: false, profissional: false }),
  FALTA_PROFISSIONAL_DA_LISTA("Ju, Bia"),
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
    return {
      tipo: "recusa",
      codigo: "nada_muda",
      orientacao: `Diga ao dono, com estas palavras: ${r.frase}`,
      frase: r.frase,
    };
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
            // Só quando tem alguma pergunta (configuração guiada, etapa 1).
            ...(s.perguntasDoOrcamento.length > 0
              ? { perguntas_do_orcamento: [...s.perguntasDoOrcamento] }
              : {}),
          })),
          profissionais: cfg.profissionais.map((p) => ({
            codigo: p.codigo,
            nome: p.nome,
            // Códigos S dos serviços ATIVOS que a pessoa faz.
            faz: cfg.servicos
              .filter((s) => s.ativo && p.servicoIds.includes(s.id))
              .map((s) => s.codigo),
          })),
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
          ligada: cfg.ligacao.ligada,
          // Só quando falta algo para ligar.
          ...(textoDasFaltas(cfg.ligacao.minimo) !== ""
            ? { falta_para_ligar: textoDasFaltas(cfg.ligacao.minimo) }
            : {}),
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

/** O resultado de conferir um serviço novo: o preço, ou o código e a orientação da recusa. */
type ConferidoServicoNovo =
  | { readonly ok: true; readonly precoCentavos: number }
  | { readonly ok: false; readonly codigo: string; readonly orientacao: string };

/**
 * Confere duração, forma, preço e nome já existente de um serviço novo (o nome já foi lido). Serve a
 * `preparar_servico_novo` e, serviço a serviço, a `preparar_servicos_iniciais`: mesma regra, mesmos textos.
 * `mensagens` são as que valem para o preço (o turno, ou a janela).
 */
function conferirServicoNovo(
  cfg: ConfiguracaoDoDono,
  nome: string,
  duracao: number,
  tipo: TipoPreco,
  valor: string | undefined,
  mensagens: readonly string[],
): ConferidoServicoNovo {
  if (duracao < AGENDAMENTO_MIN_MINUTOS || duracao > AGENDAMENTO_MAX_MINUTOS) {
    return { ok: false, codigo: "duracao_invalida", orientacao: DURACAO_INVALIDA };
  }
  let precoCentavos = 0;
  if (tipo === "sob_orcamento") {
    if (valor !== undefined) {
      return { ok: false, codigo: "valor_sobrando", orientacao: VALOR_SOBRANDO };
    }
  } else if (valor === undefined) {
    return { ok: false, codigo: "falta_valor", orientacao: FALTA_VALOR };
  } else {
    const conferido = conferirPrecoDoDono(valor, mensagens);
    if (!conferido.ok) {
      return {
        ok: false,
        codigo: conferido.motivo,
        orientacao: ORIENTACAO_DO_PRECO[conferido.motivo],
      };
    }
    precoCentavos = conferido.centavos;
  }
  const igual = cfg.servicos.find((s) => s.nome.toLowerCase() === nome.toLowerCase());
  if (igual !== undefined) {
    if (igual.ativo) {
      return { ok: false, codigo: "nome_repetido", orientacao: NOME_REPETIDO_NOVO };
    }
    return {
      ok: false,
      codigo: "servico_desativado_existe",
      orientacao: `Já existe um serviço com esse nome, fora de uso (código ${igual.codigo}). Pergunte ao dono se quer reativar; se sim, use preparar_servico com situacao ativo.`,
    };
  }
  return { ok: true, precoCentavos };
}

/** Quem faz o serviço (ou os serviços): a escolha, a pergunta de quem faz, ou a recusa. */
type EscolhaDeQuemFaz =
  | { readonly tipo: "ok"; readonly quemFaz: QuemFaz }
  | { readonly tipo: "falta"; readonly nomes: string }
  | { readonly tipo: "recusa"; readonly resultado: ResultadoDeConfig };

/**
 * A lista de códigos P vale se não repete e todos são de profissional ativo. Sem lista: o único
 * profissional ativo faz; nenhum ativo deixa sem equipe; vários ativos pedem a pergunta.
 */
function escolherQuemFaz(cfg: ConfiguracaoDoDono, codigos: readonly string[]): EscolhaDeQuemFaz {
  if (new Set(codigos).size !== codigos.length) {
    return { tipo: "recusa", resultado: recusa("entrada_invalida", ENTRADA_INVALIDA) };
  }
  const escolhidos: ProfissionalDaConfiguracao[] = [];
  for (const codigo of codigos) {
    const profissional = cfg.profissionais.find((p) => p.codigo === codigo);
    if (profissional === undefined) {
      return { tipo: "recusa", resultado: motivo("codigo_desconhecido") };
    }
    escolhidos.push(profissional);
  }
  const ativos = cfg.profissionais;
  const unico = ativos[0];
  if (escolhidos.length > 0) {
    return {
      tipo: "ok",
      quemFaz: {
        tipo: "lista",
        ids: escolhidos.map((p) => p.id),
        nomes: escolhidos.map((p) => p.nome),
      },
    };
  }
  if (ativos.length === 0) {
    return { tipo: "ok", quemFaz: { tipo: "nenhum" } };
  }
  if (ativos.length === 1 && unico !== undefined) {
    return { tipo: "ok", quemFaz: { tipo: "unico", id: unico.id, nome: unico.nome } };
  }
  return { tipo: "falta", nomes: ativos.map((p) => p.nome).join(", ") };
}

function prepararServicoNovo(
  amb: AmbienteFerramentasDono,
  cfg: ConfiguracaoDoDono,
  e: Record<string, unknown>,
): ResultadoDeConfig {
  const nome = lerTextoObrigatorio(e.nome, 120);
  if (nome === null || textoTemFecho(nome)) {
    return recusa("nome_invalido", NOME_INVALIDO_SERVICO);
  }
  const tipo = e.tipo as TipoPreco;
  const conferido = conferirServicoNovo(
    cfg,
    nome,
    e.duracao_min as number,
    tipo,
    texto(e, "valor_escrito_pelo_dono"),
    amb.mensagensDoDono,
  );
  if (!conferido.ok) {
    return recusa(conferido.codigo, conferido.orientacao);
  }
  const escolha = escolherQuemFaz(cfg, e.profissionais as string[]);
  if (escolha.tipo === "recusa") {
    return escolha.resultado;
  }
  if (escolha.tipo === "falta") {
    // Sob orçamento não tem preço para repetir (B2).
    return recusa(
      "falta_profissional",
      tipo === "sob_orcamento"
        ? `Pergunte ao dono quem faz o serviço (${escolha.nomes}).`
        : `Pergunte ao dono quem faz o serviço (${escolha.nomes}) e peça para escrever o preço de novo na mesma mensagem.`,
    );
  }
  return daMontagem(
    montarServicoNovo({
      id: randomUUID(),
      nome,
      duracaoMin: e.duracao_min as number,
      tipoPreco: tipo,
      precoCentavos: conferido.precoCentavos,
      quemFaz: escolha.quemFaz,
    }),
    RESUMO_GRANDE_OUTRO,
  );
}

/**
 * Cadastra de 1 a 10 serviços de uma vez (`criar_servicos`). Cada um passa pela mesma conferência de
 * `preparar_servico_novo`; o preço é conferido contra a janela (`mensagensDaJanela`). Qualquer recusa
 * de um serviço começa com "No serviço <nome>: " (ou com a posição, se o nome é inválido).
 */
function prepararServicosIniciais(
  amb: AmbienteFerramentasDono,
  cfg: ConfiguracaoDoDono,
  e: Record<string, unknown>,
): ResultadoDeConfig {
  const servicos = e.servicos as Array<{
    nome: string;
    duracao_min: number;
    tipo: TipoPreco;
    valor_escrito_pelo_dono?: string;
  }>;
  const mensagens = amb.mensagensDaJanela ?? amb.mensagensDoDono;
  const minutos = minutosEscritos(mensagens);
  const linhas: LinhaDeServicoInicial[] = [];
  const nomesVistos = new Set<string>();
  for (const [indice, item] of servicos.entries()) {
    const nome = lerTextoObrigatorio(item.nome, 120);
    if (nome === null || textoTemFecho(nome)) {
      return recusa("nome_invalido", `No serviço ${indice + 1}: ${NOME_INVALIDO_SERVICO}`);
    }
    const conferido = conferirServicoNovo(
      cfg,
      nome,
      item.duracao_min,
      item.tipo,
      item.valor_escrito_pelo_dono,
      mensagens,
    );
    if (!conferido.ok) {
      return recusa(conferido.codigo, `No serviço ${nome}: ${conferido.orientacao}`);
    }
    const chave = nome.toLowerCase();
    if (nomesVistos.has(chave)) {
      return recusa("nome_repetido", NOME_REPETIDO_NA_LISTA(nome));
    }
    nomesVistos.add(chave);
    linhas.push({
      id: randomUUID(),
      nome,
      duracaoMin: item.duracao_min,
      duracaoSugerida: !minutos.has(item.duracao_min),
      tipoPreco: item.tipo,
      precoCentavos: conferido.precoCentavos,
    });
  }
  const escolha = escolherQuemFaz(cfg, e.profissionais as string[]);
  if (escolha.tipo === "recusa") {
    return escolha.resultado;
  }
  if (escolha.tipo === "falta") {
    return recusa("falta_profissional", FALTA_PROFISSIONAL_DA_LISTA(escolha.nomes));
  }
  return daMontagem(montarServicosIniciais(linhas, escolha.quemFaz), RESUMO_GRANDE_PRECO);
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

/** Cada intervalo tem horas válidas e começa antes de terminar, e nenhum cruza outro (`preparar_horario` e `preparar_semana`). */
function intervalosValidos(horas: readonly Intervalo[]): boolean {
  const cada = horas.every((i) => ehHoraLocal(i.inicio) && ehHoraLocal(i.fim) && i.inicio < i.fim);
  return cada && !haSobreposicao(horas);
}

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
  if (!intervalosValidos(horas)) {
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

/** Para comparar texto que já está: sem acento, sem maiúscula, espaço repetido nem pontuação final. */
function chaveDoTextoJaEscrito(t: string): string {
  return t
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?;:,]+$/u, "")
    .trim();
}

/**
 * O texto novo já está no texto de informações por inteiro: é o texto todo ou uma linha dele (correção
 * 2 da PR C). Trecho parecido, como uma parte de uma linha, não conta.
 */
function jaEstaNoTexto(atual: string | null, novo: string): boolean {
  if (atual === null) {
    return false;
  }
  const chave = chaveDoTextoJaEscrito(novo);
  if (chave === "") {
    return false;
  }
  return [atual, ...atual.split("\n")].some((parte) => chaveDoTextoJaEscrito(parte) === chave);
}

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
  // Correção 2 da PR C: acrescentar o que já está no texto, por inteiro, não muda nada.
  if (modo === "acrescentar" && textoLido !== undefined && jaEstaNoTexto(atual, textoLido)) {
    return daMontagem(
      { tipo: "nada_muda", frase: "Isso já está no texto de informações. Nada muda." },
      RESUMO_GRANDE_OUTRO,
    );
  }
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
// Configuração guiada (etapa 1): equipe, perguntas, ligação e a semana (3.5, seção 4.3)
// ---------------------------------------------------------------------------------------------

/** Uma pessoa como o modelo a mandou (o Zod já conferiu o formato). */
interface PessoaDoPedido {
  readonly profissional?: string;
  readonly nome?: string;
  readonly faz_tudo: boolean;
  readonly servicos: readonly string[];
}

const paraServicoDoProfissional = (s: ServicoDaConfiguracao) => ({ id: s.id, nome: s.nome });

/**
 * `preparar_equipe`: a lista COMPLETA de cada pessoa (código P ou nome novo). Cada pessoa passa pelas
 * regras da seção 4.3 na ordem; a primeira recusa para tudo. Nada é gravado aqui.
 */
function prepararEquipe(cfg: ConfiguracaoDoDono, e: Record<string, unknown>): ResultadoDeConfig {
  const pedidos = e.pessoas as PessoaDoPedido[];
  const ativos = cfg.servicos.filter((s) => s.ativo);
  const pessoas: PessoaDaEquipe[] = [];
  const vistas = new Set<string>();
  for (const pedido of pedidos) {
    const temCodigo = pedido.profissional !== undefined;
    if (temCodigo === (pedido.nome !== undefined)) {
      return recusa("entrada_invalida", ENTRADA_DA_PESSOA);
    }
    // 2. Código que não é de profissional ativo; a mesma pessoa duas vezes.
    const existente =
      pedido.profissional === undefined
        ? undefined
        : cfg.profissionais.find((p) => p.codigo === pedido.profissional);
    if (pedido.profissional !== undefined && existente === undefined) {
      return motivo("codigo_desconhecido");
    }
    const chave =
      existente !== undefined
        ? `id:${existente.id}`
        : `nome:${(lerTextoObrigatorio(pedido.nome, 120) ?? String(pedido.nome)).toLowerCase()}`;
    if (vistas.has(chave)) {
      return recusa("pessoa_repetida", PESSOA_REPETIDA);
    }
    vistas.add(chave);
    // 3. Nome de quem é novo.
    let nomeNovo = "";
    if (existente === undefined) {
      const lido = lerTextoObrigatorio(pedido.nome, 120);
      if (lido === null || textoTemFecho(lido)) {
        return recusa("nome_invalido", NOME_INVALIDO_PESSOA);
      }
      const igualAtivo = cfg.profissionais.find((p) => p.nome.toLowerCase() === lido.toLowerCase());
      if (igualAtivo !== undefined) {
        return recusa("nome_repetido", essaPessoaJaEsta(igualAtivo.codigo));
      }
      if (cfg.nomesDeProfissionaisInativos.some((n) => n.toLowerCase() === lido.toLowerCase())) {
        return recusa("pessoa_desativada", PESSOA_DESATIVADA);
      }
      nomeNovo = lido;
    }
    // 4. Sem serviço ativo não há o que escolher.
    if (ativos.length === 0) {
      return recusa("sem_servico_ativo", SEM_SERVICO_ATIVO);
    }
    // 5. Faz tudo e lista juntas, ou nenhum dos dois.
    if (pedido.faz_tudo && pedido.servicos.length > 0) {
      return recusa("entrada_invalida", FAZ_TUDO_COM_LISTA);
    }
    if (!pedido.faz_tudo && pedido.servicos.length === 0) {
      return recusa("falta_servico", FALTA_SERVICO_DA_PESSOA);
    }
    // 6. Códigos S: desconhecido, repetido, desativado.
    let escolhidos: readonly ServicoDaConfiguracao[] = ativos;
    if (!pedido.faz_tudo) {
      const lista: ServicoDaConfiguracao[] = [];
      const servicosVistos = new Set<string>();
      for (const codigo of pedido.servicos) {
        const servico = cfg.servicos.find((x) => x.codigo === codigo);
        if (servico === undefined) {
          return motivo("codigo_desconhecido");
        }
        if (servicosVistos.has(servico.id)) {
          return recusa("servico_repetido", SERVICO_REPETIDO);
        }
        servicosVistos.add(servico.id);
        if (!servico.ativo) {
          return recusa("servico_inativo", SERVICO_INATIVO);
        }
        lista.push(servico);
      }
      escolhidos = lista;
    }
    // 7. Os vínculos com serviço desativado contam no limite, mas não aparecem no resumo.
    const vinculos = existente?.servicoIds ?? [];
    const ocultos = cfg.servicos
      .filter((s) => !s.ativo && vinculos.includes(s.id))
      .map(paraServicoDoProfissional);
    if (escolhidos.length + ocultos.length > SERVICOS_POR_PROFISSIONAL_MAX) {
      return recusa("resumo_grande", RESUMO_GRANDE_EQUIPE);
    }
    const depois = escolhidos.map(paraServicoDoProfissional);
    if (existente === undefined) {
      pessoas.push({ tipo: "nova", id: randomUUID(), nome: nomeNovo, servicos: depois });
    } else {
      pessoas.push({
        tipo: "existente",
        id: existente.id,
        nome: existente.nome,
        antes: ativos.filter((s) => vinculos.includes(s.id)).map(paraServicoDoProfissional),
        depois,
        ocultos,
      });
    }
  }
  return daMontagem(montarEquipe(pessoas), RESUMO_GRANDE_EQUIPE);
}

/** `preparar_perguntas_orcamento`: a lista nova vale para os serviços pedidos (ou tira, se vazia). */
function prepararPerguntasOrcamento(
  cfg: ConfiguracaoDoDono,
  e: Record<string, unknown>,
): ResultadoDeConfig {
  const servicos: ServicoDaConfiguracao[] = [];
  const vistos = new Set<string>();
  for (const codigo of e.servicos as string[]) {
    const servico = cfg.servicos.find((s) => s.codigo === codigo);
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
    servicos.push(servico);
  }
  const perguntas = lerPerguntas(e.perguntas);
  if (perguntas === null) {
    return recusa("texto_invalido", PERGUNTA_COM_TEXTO_INVALIDO);
  }
  for (const pergunta of perguntas) {
    if (textoTemFecho(pergunta)) {
      return recusa("texto_invalido", PERGUNTA_COM_TEXTO_INVALIDO);
    }
    if (textoTemValor(pergunta)) {
      return recusa("texto_com_valor", PERGUNTA_COM_VALOR);
    }
  }
  return daMontagem(montarPerguntas(servicos, perguntas), RESUMO_GRANDE_OUTRO);
}

/**
 * `preparar_ligacao`: ligar exige o mínimo completo (quando está desligada); desligar não exige nada.
 * Ligada e sem o mínimo, ligar diz que ela está parada e o que falta. O que já está assim não muda e
 * vira recusa de "nada_muda" pelo `daMontagem`.
 */
function prepararLigacao(cfg: ConfiguracaoDoDono, e: Record<string, unknown>): ResultadoDeConfig {
  const ligar = e.ligar as boolean;
  const { ligada, minimo } = cfg.ligacao;
  if (ligar && !ligada && !minimoCompleto(minimo)) {
    return recusa("minimo_incompleto", orientacaoDoMinimo(minimo));
  }
  // Ligada, mas parada (um serviço desativado depois de ligar): não há o que ligar; diz o que falta.
  // Código próprio (correção 4 da PR C): `nada_muda` faria a fila calar, e o dono perderia a falta.
  if (ligar && ligada && !minimoCompleto(minimo)) {
    return recusa(
      "ligada_parada",
      `Diga ao dono, com estas palavras: Eu estou ligada, mas parada: ${textoDasFaltas(minimo)}.`,
    );
  }
  return daMontagem(montarLigacao(ligada, ligar), RESUMO_GRANDE_OUTRO);
}

/**
 * `preparar_semana`: os dias agrupados por horário. Um dia só pode aparecer uma vez (em qualquer
 * grupo). Dia que não veio fica como está. Atendimentos futuros só dos dias que mudam.
 */
async function prepararSemana(
  amb: AmbienteFerramentasDono,
  cfg: ConfiguracaoDoDono,
  e: Record<string, unknown>,
): Promise<ResultadoDeConfig> {
  const grupos = e.grupos as Array<{
    dias: string[];
    intervalos: Array<{ inicio: string; fim: string }>;
  }>;
  const pedidos: PedidoDeDia[] = [];
  const diasVistos = new Set<DiaSemana>();
  for (const grupo of grupos) {
    const horas: Intervalo[] = grupo.intervalos.map((i) => ({ inicio: i.inicio, fim: i.fim }));
    if (!intervalosValidos(horas)) {
      return recusa("horario_invalido", HORARIO_INVALIDO);
    }
    for (const nome of grupo.dias) {
      const dia = DIA_DO_NOME[nome] as DiaSemana;
      if (diasVistos.has(dia)) {
        return recusa("dia_repetido", DIA_REPETIDO);
      }
      diasVistos.add(dia);
      pedidos.push({ dia, intervalos: horas });
    }
  }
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
    montarSemana(cfg.semana, pedidos, atendimentos, cfg.atendimento.informacoesNegocio),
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
    case "preparar_equipe":
      return prepararEquipe(cfg, e);
    case "preparar_perguntas_orcamento":
      return prepararPerguntasOrcamento(cfg, e);
    case "preparar_ligacao":
      return prepararLigacao(cfg, e);
    case "preparar_servicos_iniciais":
      return prepararServicosIniciais(amb, cfg, e);
    case "preparar_semana":
      return prepararSemana(amb, cfg, e);
  }
}
