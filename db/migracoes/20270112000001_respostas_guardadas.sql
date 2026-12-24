-- migrate:up

-- PR A de "responda assim sempre", etapa 1 (banco): as respostas guardadas pelo dono e as perguntas
-- que a secretaria faz ao dono. So ACRESCENTA: duas tabelas novas, funcoes novas e os CHECKs de tipo
-- (mesmos nomes) para aceitar os 2 tipos novos. Nao exige tabela vazia e nao converte dado.
-- Pecas:
--   1. public.respostas_guardadas: a lista de respostas que a secretaria usa (pergunta e texto em
--      claro, como secretaria_config.informacoes_negocio). Teto de 4.000 letras na soma das ativas,
--      conta no gatilho com app.tamanho_das_respostas(). So pessoa cria e altera;
--   2. public.perguntas_ao_dono: a pergunta do cliente que a secretaria nao sabe responder, esperando
--      o dono. A pergunta vai cifrada (perguntas_ao_dono.pergunta, CampoCifrado);
--   3. acoes_dono_tipo_valido, mudancas_config_tipo_valido e os tres CHECKs de referencias_dono:
--      os tipos guardar_resposta e mudar_resposta, e as letras Q (pergunta) e R (resposta).

-- ---------------------------------------------------------------------------------------------
-- 1. public.respostas_guardadas
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.respostas_guardadas (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  pergunta text NOT NULL,
  texto text NOT NULL,
  ativa boolean NOT NULL DEFAULT true,
  -- Quem criou e quando (a hora sempre vem do relogio do banco, pelo gatilho).
  criada_por uuid NOT NULL,
  criada_em timestamptz NOT NULL DEFAULT now(),
  -- Quem alterou por ultimo e quando (nulos enquanto nunca foi alterada).
  alterada_por uuid,
  alterada_em timestamptz,
  CONSTRAINT respostas_guardadas_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT respostas_guardadas_pergunta_valida CHECK (
    pergunta = btrim(pergunta) AND char_length(pergunta) BETWEEN 1 AND 200
    AND pergunta !~ '[\r\n]'),
  CONSTRAINT respostas_guardadas_texto_valido CHECK (
    texto = btrim(texto) AND char_length(texto) BETWEEN 1 AND 600),
  CONSTRAINT respostas_guardadas_alteracao_coerente CHECK (
    (alterada_por IS NULL) = (alterada_em IS NULL))
);

SELECT app.aplicar_rls_empresa('public.respostas_guardadas');

-- Sem DELETE (nada se apaga). UPDATE so nas colunas que a lista muda; a identidade (id, empresa_id,
-- criada_por, criada_em) fica fora do alcance do app.
GRANT SELECT, INSERT ON public.respostas_guardadas TO zapat_app;
GRANT UPDATE (pergunta, texto, ativa, alterada_por, alterada_em) ON public.respostas_guardadas TO zapat_app;

CREATE TRIGGER respostas_guardadas_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.respostas_guardadas
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
-- Recusa os atores 001 (link), 002 (secretaria) e 004 (pagamento): so pessoa grava (achado 1 da
-- revisao 1). O 003 (avisos) o banco nao conhece (D21), por isso nao entra aqui.
CREATE TRIGGER respostas_guardadas_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.respostas_guardadas
  FOR EACH ROW EXECUTE FUNCTION app.recusa_link_secretaria_pagamento();

-- A funcao do gatilho: quem grava e o ator (criada_por no INSERT, alterada_por no UPDATE), a hora
-- vem do relogio do banco (milissegundos, como a D18) e a identidade nao muda.
CREATE FUNCTION app.respostas_guardadas_valida() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  v_agora timestamptz := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.criada_por IS DISTINCT FROM v_ator THEN
      RAISE EXCEPTION 'resposta_criada_por_outro_ator' USING ERRCODE = '42501';
    END IF;
    NEW.criada_em := v_agora;
    NEW.alterada_por := NULL;
    NEW.alterada_em := NULL;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id
     OR NEW.criada_por IS DISTINCT FROM OLD.criada_por
     OR NEW.criada_em IS DISTINCT FROM OLD.criada_em THEN
    RAISE EXCEPTION 'identidade_da_resposta_imutavel' USING ERRCODE = '23514';
  END IF;
  IF NEW.alterada_por IS DISTINCT FROM v_ator THEN
    RAISE EXCEPTION 'resposta_alterada_por_outro_ator' USING ERRCODE = '42501';
  END IF;
  NEW.alterada_em := v_agora;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.respostas_guardadas_valida() FROM PUBLIC;

CREATE TRIGGER respostas_guardadas_2_valida BEFORE INSERT OR UPDATE ON public.respostas_guardadas
  FOR EACH ROW EXECUTE FUNCTION app.respostas_guardadas_valida();
CREATE TRIGGER respostas_guardadas_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.respostas_guardadas
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- O tamanho que as respostas ativas ocupam no contexto da secretaria: o mesmo formato do TypeScript
-- (formatarRespostas, em src/dominio/respostas.ts), contado em pontos de codigo (char_length). A RLS
-- limita a conta a empresa da sessao. Sem ativas, zero.
CREATE FUNCTION app.tamanho_das_respostas() RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT coalesce(sum(char_length(
           '- Pergunta: ' || r.pergunta || E'\n  Resposta: ' || r.texto || E'\n')), 0)::integer
    FROM public.respostas_guardadas r
   WHERE r.ativa;
$$;
REVOKE ALL ON FUNCTION app.tamanho_das_respostas() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tamanho_das_respostas() TO zapat_app;

-- O teto (4.000 letras). AFTER: a soma ja enxerga a linha nova, entao a conta mora numa funcao so.
-- Gatilho so quando a resposta fica ativa (desativar nunca estoura).
-- Quem grava tem de segurar a trava 7306 (mudancas:<empresa>) antes do INSERT ou do UPDATE. Sem ela,
-- duas transacoes nao se enxergam e as duas passam do teto juntas (sonda S3 da revisao 1: 4.826 letras).
-- Todos os caminhos do app tomam a 7306 (src/db/respostas.ts e modo-dono-acoes.ts).
CREATE FUNCTION app.respostas_guardadas_teto() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.tamanho_das_respostas() > 4000 THEN
    RAISE EXCEPTION 'respostas_lista_cheia' USING ERRCODE = '23514',
      CONSTRAINT = 'respostas_guardadas_teto';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.respostas_guardadas_teto() FROM PUBLIC;

CREATE TRIGGER respostas_guardadas_teto AFTER INSERT OR UPDATE ON public.respostas_guardadas
  FOR EACH ROW WHEN (NEW.ativa) EXECUTE FUNCTION app.respostas_guardadas_teto();

-- ---------------------------------------------------------------------------------------------
-- 2. public.perguntas_ao_dono: o que a secretaria perguntou ao dono (esperando, respondida ou
-- dispensada). Quem cria e a secretaria; quem decide e uma pessoa. A pergunta fica cifrada.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.perguntas_ao_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_id uuid NOT NULL,
  -- O mesmo HMAC de conversas.telefone_indice (o cliente que perguntou).
  telefone_indice bytea NOT NULL,
  -- A pergunta do cliente, cifrada pela aplicacao (CampoCifrado perguntas_ao_dono.pergunta).
  pergunta bytea NOT NULL,
  estado text NOT NULL DEFAULT 'esperando',
  criada_em timestamptz NOT NULL DEFAULT now(),
  -- Decisao (so depois de respondida ou dispensada).
  decidida_por uuid,
  decidida_em timestamptz,
  -- A resposta guardada que saiu da decisao (so se o dono guardou).
  resposta_id uuid,
  -- Se o dono guardou a resposta para as proximas vezes.
  guardou boolean,
  -- A mensagem que levou a resposta ao cliente (nula se nao foi entregue).
  entregue_conversa_id uuid,
  entregue_seq integer,
  CONSTRAINT perguntas_ao_dono_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT perguntas_ao_dono_conversa_fk FOREIGN KEY (empresa_id, conversa_id)
    REFERENCES public.conversas (empresa_id, id),
  CONSTRAINT perguntas_ao_dono_entrega_fk FOREIGN KEY (empresa_id, entregue_conversa_id, entregue_seq)
    REFERENCES public.mensagens (empresa_id, conversa_id, seq),
  CONSTRAINT perguntas_ao_dono_resposta_fk FOREIGN KEY (empresa_id, resposta_id)
    REFERENCES public.respostas_guardadas (empresa_id, id),
  CONSTRAINT perguntas_ao_dono_telefone_indice_32 CHECK (octet_length(telefone_indice) = 32),
  CONSTRAINT perguntas_ao_dono_pergunta_cifrada CHECK (
    octet_length(pergunta) BETWEEN 34 AND 633 AND substring(pergunta FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT perguntas_ao_dono_estado_valido CHECK (
    estado IN ('esperando', 'respondida', 'dispensada')),
  CONSTRAINT perguntas_ao_dono_entrega_completa CHECK (
    (entregue_conversa_id IS NULL) = (entregue_seq IS NULL)),
  -- Cada estado tem a sua forma. Cada ramo testa os campos com IS NULL ou IS NOT NULL (um CHECK
  -- com resultado NULL passa; por isso nenhum ramo depende de comparacao com campo que pode ser nulo).
  CONSTRAINT perguntas_ao_dono_forma_esperando CHECK (
    estado <> 'esperando' OR (
      decidida_por IS NULL AND decidida_em IS NULL AND guardou IS NULL AND resposta_id IS NULL
      AND entregue_conversa_id IS NULL AND entregue_seq IS NULL)),
  CONSTRAINT perguntas_ao_dono_forma_respondida CHECK (
    estado <> 'respondida' OR (
      decidida_por IS NOT NULL AND decidida_em IS NOT NULL AND guardou IS NOT NULL
      AND guardou = (resposta_id IS NOT NULL)
      AND (guardou OR entregue_seq IS NOT NULL))),
  CONSTRAINT perguntas_ao_dono_forma_dispensada CHECK (
    estado <> 'dispensada' OR (
      decidida_por IS NOT NULL AND decidida_em IS NOT NULL AND guardou IS NULL
      AND resposta_id IS NULL AND entregue_conversa_id IS NULL AND entregue_seq IS NULL))
);

CREATE INDEX perguntas_ao_dono_esperando_criada_idx ON public.perguntas_ao_dono (empresa_id, criada_em)
  WHERE estado = 'esperando';
CREATE INDEX perguntas_ao_dono_esperando_telefone_idx ON public.perguntas_ao_dono (empresa_id, telefone_indice)
  WHERE estado = 'esperando';

SELECT app.aplicar_rls_empresa('public.perguntas_ao_dono');

-- Sem DELETE. UPDATE so nas colunas da decisao e da entrega; a identidade e a pergunta nao mudam.
GRANT SELECT, INSERT ON public.perguntas_ao_dono TO zapat_app;
GRANT UPDATE (estado, decidida_por, decidida_em, resposta_id, guardou, entregue_conversa_id, entregue_seq)
  ON public.perguntas_ao_dono TO zapat_app;

CREATE TRIGGER perguntas_ao_dono_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.perguntas_ao_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();

-- Quem cria e a secretaria (ator de sistema '...002'); quem decide e uma pessoa (qualquer ator que
-- nao seja de sistema: 001, 002 e 004 recusados). A identidade nao muda; estado so sai de
-- 'esperando' e nunca volta.
CREATE FUNCTION app.perguntas_ao_dono_valida() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  v_agora timestamptz := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_ator IS DISTINCT FROM '00000000-0000-4000-8000-000000000002'::uuid THEN
      RAISE EXCEPTION 'pergunta_criada_fora_da_secretaria' USING ERRCODE = '42501';
    END IF;
    IF NEW.estado IS DISTINCT FROM 'esperando' THEN
      RAISE EXCEPTION 'pergunta_nasce_esperando' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.conversas c
       WHERE c.empresa_id = NEW.empresa_id AND c.id = NEW.conversa_id
         AND c.telefone_indice = NEW.telefone_indice) THEN
      RAISE EXCEPTION 'pergunta_de_outro_telefone' USING ERRCODE = '23514';
    END IF;
    NEW.criada_em := v_agora;
    RETURN NEW;
  END IF;

  -- 001 (link), 002 (secretaria) e 004 (pagamento) nao decidem; 003 (avisos) o banco nao conhece (D21).
  IF v_ator IN ('00000000-0000-4000-8000-000000000001'::uuid,
                '00000000-0000-4000-8000-000000000002'::uuid,
                '00000000-0000-4000-8000-000000000004'::uuid) THEN
    RAISE EXCEPTION 'pergunta_decidida_por_ator_de_sistema' USING ERRCODE = '42501';
  END IF;
  IF OLD.estado <> 'esperando' OR NEW.estado = 'esperando' THEN
    RAISE EXCEPTION 'pergunta_ja_decidida' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id
     OR NEW.conversa_id IS DISTINCT FROM OLD.conversa_id
     OR NEW.telefone_indice IS DISTINCT FROM OLD.telefone_indice
     OR NEW.pergunta IS DISTINCT FROM OLD.pergunta
     OR NEW.criada_em IS DISTINCT FROM OLD.criada_em THEN
    RAISE EXCEPTION 'identidade_da_pergunta_imutavel' USING ERRCODE = '23514';
  END IF;
  IF NEW.decidida_por IS DISTINCT FROM v_ator THEN
    RAISE EXCEPTION 'pergunta_decidida_por_outro_ator' USING ERRCODE = '42501';
  END IF;
  IF NEW.entregue_conversa_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.conversas c
       WHERE c.empresa_id = NEW.empresa_id AND c.id = NEW.entregue_conversa_id
         AND c.telefone_indice = NEW.telefone_indice) THEN
    RAISE EXCEPTION 'entrega_de_outro_telefone' USING ERRCODE = '23514';
  END IF;
  NEW.decidida_em := v_agora;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.perguntas_ao_dono_valida() FROM PUBLIC;

CREATE TRIGGER perguntas_ao_dono_1_valida BEFORE INSERT OR UPDATE ON public.perguntas_ao_dono
  FOR EACH ROW EXECUTE FUNCTION app.perguntas_ao_dono_valida();
CREATE TRIGGER perguntas_ao_dono_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.perguntas_ao_dono
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- 3. Os tipos novos e as letras novas (mesmos nomes de CHECK, trocados no mesmo ALTER TABLE)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.acoes_dono
  DROP CONSTRAINT acoes_dono_tipo_valido,
  ADD CONSTRAINT acoes_dono_tipo_valido CHECK (tipo IN (
    'bloquear', 'desbloquear', 'marcar', 'remarcar', 'cancelar', 'aprovar_orcamento',
    'recusar_orcamento', 'liberar_conversa',
    'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
    'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
    'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria',
    'guardar_resposta', 'mudar_resposta'));

ALTER TABLE public.mudancas_config
  DROP CONSTRAINT mudancas_config_tipo_valido,
  ADD CONSTRAINT mudancas_config_tipo_valido CHECK (tipo IN (
    'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
    'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
    'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria',
    'guardar_resposta', 'mudar_resposta'));

ALTER TABLE public.referencias_dono
  DROP CONSTRAINT referencias_dono_codigo_valido,
  ADD CONSTRAINT referencias_dono_codigo_valido CHECK (codigo ~ '^[PSABOCQR][1-9][0-9]{0,2}$'),
  DROP CONSTRAINT referencias_dono_tipo_valido,
  ADD CONSTRAINT referencias_dono_tipo_valido CHECK (
    tipo IN ('profissional', 'servico', 'agendamento', 'bloqueio', 'orcamento', 'conversa',
             'pergunta', 'resposta')),
  DROP CONSTRAINT referencias_dono_letra_do_tipo,
  ADD CONSTRAINT referencias_dono_letra_do_tipo CHECK (
    left(codigo, 1) = CASE tipo
      WHEN 'profissional' THEN 'P' WHEN 'servico' THEN 'S' WHEN 'agendamento' THEN 'A'
      WHEN 'bloqueio' THEN 'B' WHEN 'orcamento' THEN 'O' WHEN 'conversa' THEN 'C'
      WHEN 'pergunta' THEN 'Q' WHEN 'resposta' THEN 'R' END);

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Reverter e recriar o banco de
-- desenvolvimento.
