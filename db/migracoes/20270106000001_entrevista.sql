-- migrate:up

-- Fatia 2.1c-2 PR B, etapa 1: entrevista guiada (banco). So ACRESCENTA: a tabela da entrevista, as
-- colunas de chamadas_dono e de mudancas_config, e troca os dois CHECKs de tipo (mesmos nomes) para
-- aceitar os 4 tipos novos. Nao exige tabela vazia e nao converte dado.
-- Pecas:
--   1. public.entrevista_config: uma linha por empresa (ramo, situacao, blocos resolvidos, ofertas de
--      ligar, teto). Quem grava e o dono (ou o administrador atuando), nunca ator de sistema;
--   2. chamadas_dono.entrevista: a chamada foi feita pela entrevista (custo separado);
--   3. mudancas_config.aviso_na_ligacao: o aviso desta mudanca vai no e-mail da primeira ligacao;
--   4. acoes_dono_tipo_valido e mudancas_config_tipo_valido: 4 tipos novos.

-- ---------------------------------------------------------------------------------------------
-- 1. public.entrevista_config
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.entrevista_config (
  empresa_id uuid PRIMARY KEY REFERENCES public.empresas (id),
  -- O ramo que o dono escolheu (nulo enquanto nao escolheu).
  ramo text,
  situacao text NOT NULL DEFAULT 'em_andamento',
  -- Os opcionais que ja foram resolvidos (cada um uma vez; o app acrescenta por UPDATE).
  resolvidos text[] NOT NULL DEFAULT '{}',
  -- Quantas vezes a secretaria ofereceu ligar (0 a 2).
  ofertas_de_ligar smallint NOT NULL DEFAULT 0,
  -- Hora do primeiro teto de mensagens da entrevista (so a primeira vez).
  teto_em timestamptz,
  -- Conta que iniciou a entrevista (sem FK, como acoes_dono.conta_id).
  iniciada_por uuid NOT NULL,
  iniciada_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entrevista_config_ramo_valido CHECK (
    ramo IS NULL OR ramo IN ('barbearia', 'salao', 'oficina', 'outro')),
  CONSTRAINT entrevista_config_situacao_valida CHECK (
    situacao IN ('em_andamento', 'concluida')),
  -- No PostgreSQL 18, `<@` com NULL na lista da um falso (e CHECK recusa). O array_position,
  -- que acha NULL dentro do array, fica como segunda protecao.
  CONSTRAINT entrevista_config_resolvidos_validos CHECK (
    cardinality(resolvidos) <= 4
    AND resolvidos <@ ARRAY['contato', 'politicas', 'descontos', 'perguntas']::text[]
    AND array_position(resolvidos, NULL) IS NULL),
  CONSTRAINT entrevista_config_ofertas_validas CHECK (ofertas_de_ligar BETWEEN 0 AND 2)
);

SELECT app.aplicar_rls_empresa('public.entrevista_config');

-- Sem DELETE (nada se apaga). UPDATE so nas colunas que a entrevista muda; a identidade
-- (empresa_id, iniciada_por, iniciada_em) fica fora do alcance do app.
GRANT SELECT, INSERT ON public.entrevista_config TO zapat_app;
REVOKE UPDATE ON public.entrevista_config FROM zapat_app;
GRANT UPDATE (ramo, situacao, resolvidos, ofertas_de_ligar, teto_em) ON public.entrevista_config TO zapat_app;

CREATE TRIGGER entrevista_config_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.entrevista_config
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER entrevista_config_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.entrevista_config
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();
CREATE TRIGGER entrevista_config_2_atualizado_em BEFORE UPDATE ON public.entrevista_config
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER entrevista_config_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.entrevista_config
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- 2. chamadas_dono.entrevista (o custo da entrevista soma so estas chamadas)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.chamadas_dono ADD COLUMN entrevista boolean NOT NULL DEFAULT false;
CREATE INDEX chamadas_dono_entrevista_idx ON public.chamadas_dono (empresa_id, conversa_dono_id)
  WHERE entrevista;

-- ---------------------------------------------------------------------------------------------
-- 3. mudancas_config.aviso_na_ligacao (so faz sentido em mudanca de dinheiro do modo_dono)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.mudancas_config
  ADD COLUMN aviso_na_ligacao boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT mudancas_config_aviso_na_ligacao_coerente CHECK (
    NOT aviso_na_ligacao OR (dinheiro AND origem = 'modo_dono'));

-- ---------------------------------------------------------------------------------------------
-- 4. Os tipos novos (mesmos nomes de CHECK, trocados no mesmo ALTER TABLE)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.acoes_dono
  DROP CONSTRAINT acoes_dono_tipo_valido,
  ADD CONSTRAINT acoes_dono_tipo_valido CHECK (tipo IN (
    'bloquear', 'desbloquear', 'marcar', 'remarcar', 'cancelar', 'aprovar_orcamento',
    'recusar_orcamento', 'liberar_conversa',
    'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
    'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
    'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria'));

ALTER TABLE public.mudancas_config
  DROP CONSTRAINT mudancas_config_tipo_valido,
  ADD CONSTRAINT mudancas_config_tipo_valido CHECK (tipo IN (
    'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
    'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
    'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria'));

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Reverter e recriar o banco de desenvolvimento.
