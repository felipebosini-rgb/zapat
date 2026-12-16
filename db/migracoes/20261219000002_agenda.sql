-- migrate:up

-- Fatia 1.3a: agenda (profissionais, servicos que cada um faz, agendamentos e compromissos pessoais).
-- Regras no banco: R1 (sem sobreposicao), R3 (dentro do funcionamento e fora de compromisso
-- pessoal), R10 (nada se apaga; so cancelar ou remarcar). Antecedencia, passado, horizonte e
-- "o profissional faz o servico" dependem da hora de agora e ficam no backend (src/db/agenda.ts).
-- Toda conversao entre hora local e instante e feita aqui, com AT TIME ZONE e empresas.fuso_horario.

-- ---------------------------------------------------------------------------------------------
-- Profissionais (nunca apagados: desativados)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.profissionais (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  nome text NOT NULL,
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profissionais_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT profissionais_nome_valido CHECK (nome = btrim(nome) AND nome <> '' AND length(nome) <= 120)
);
CREATE UNIQUE INDEX profissionais_empresa_nome_idx ON public.profissionais (empresa_id, lower(nome));

SELECT app.aplicar_rls_empresa('public.profissionais');
-- O UPDATE so alcanca o que o codigo muda (nome e ativo): empresa_id e criado_em nunca mudam.
GRANT SELECT, INSERT ON public.profissionais TO zapat_app;
REVOKE UPDATE ON public.profissionais FROM zapat_app;
GRANT UPDATE (nome, ativo) ON public.profissionais TO zapat_app;

CREATE TRIGGER profissionais_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.profissionais
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER profissionais_2_atualizado_em BEFORE UPDATE ON public.profissionais
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER profissionais_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.profissionais
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- Quem faz o que
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.profissionais_servicos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  profissional_id uuid NOT NULL,
  servico_id uuid NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profissionais_servicos_unico UNIQUE (empresa_id, profissional_id, servico_id),
  CONSTRAINT profissionais_servicos_profissional_fk FOREIGN KEY (empresa_id, profissional_id)
    REFERENCES public.profissionais (empresa_id, id),
  CONSTRAINT profissionais_servicos_servico_fk FOREIGN KEY (empresa_id, servico_id)
    REFERENCES public.servicos (empresa_id, id)
);
CREATE INDEX profissionais_servicos_servico_idx ON public.profissionais_servicos (empresa_id, servico_id);

SELECT app.aplicar_rls_empresa('public.profissionais_servicos');
-- Sem UPDATE: a lista de um profissional e substituida por DELETE + INSERT.
GRANT SELECT, INSERT, DELETE ON public.profissionais_servicos TO zapat_app;

CREATE TRIGGER profissionais_servicos_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.profissionais_servicos
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER profissionais_servicos_auditoria
  AFTER INSERT OR UPDATE OR DELETE ON public.profissionais_servicos
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- Agendamentos
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.agendamentos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  profissional_id uuid NOT NULL,
  servico_id uuid NOT NULL,
  -- [inicio, fim): minuto inteiro, finito, de 5 minutos a 12 horas.
  periodo tstzrange NOT NULL,
  -- 'proposto' fica reservado para a fatia 1.5 (R5); por isso so aparece na restricao de exclusao.
  status text NOT NULL DEFAULT 'confirmado',
  cliente_nome text NOT NULL,
  observacao text,
  -- Dinheiro em centavos inteiros (R13): copia do preco do servico no momento de marcar.
  preco_centavos integer NOT NULL,
  origem text NOT NULL DEFAULT 'painel',
  -- Remarcar encerra a linha antiga (status 'remarcado') e cria esta, ligada a ela.
  remarcado_de_id uuid,
  encerrado_em timestamptz,
  motivo_cancelamento text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agendamentos_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT agendamentos_remarcado_de_key UNIQUE (empresa_id, remarcado_de_id),
  CONSTRAINT agendamentos_profissional_fk FOREIGN KEY (empresa_id, profissional_id)
    REFERENCES public.profissionais (empresa_id, id),
  CONSTRAINT agendamentos_servico_fk FOREIGN KEY (empresa_id, servico_id)
    REFERENCES public.servicos (empresa_id, id),
  CONSTRAINT agendamentos_remarcado_de_fk FOREIGN KEY (empresa_id, remarcado_de_id)
    REFERENCES public.agendamentos (empresa_id, id),
  CONSTRAINT agendamentos_remarcado_de_outro CHECK (remarcado_de_id IS NULL OR remarcado_de_id <> id),
  CONSTRAINT agendamentos_periodo_valido CHECK (
    NOT isempty(periodo) AND NOT lower_inf(periodo) AND NOT upper_inf(periodo)
    AND lower_inc(periodo) AND NOT upper_inc(periodo)
    AND extract(epoch FROM lower(periodo)) % 60 = 0
    AND extract(epoch FROM upper(periodo)) % 60 = 0
    AND upper(periodo) - lower(periodo) BETWEEN interval '5 minutes' AND interval '12 hours'),
  CONSTRAINT agendamentos_status_valido CHECK (status IN ('confirmado', 'cancelado', 'remarcado')),
  CONSTRAINT agendamentos_encerrado_coerente CHECK (
    (status IN ('cancelado', 'remarcado')) = (encerrado_em IS NOT NULL)),
  CONSTRAINT agendamentos_motivo_so_cancelado CHECK (
    motivo_cancelamento IS NULL OR (status = 'cancelado'
      AND motivo_cancelamento = btrim(motivo_cancelamento) AND motivo_cancelamento <> ''
      AND length(motivo_cancelamento) <= 500)),
  CONSTRAINT agendamentos_cliente_valido CHECK (
    cliente_nome = btrim(cliente_nome) AND cliente_nome <> '' AND length(cliente_nome) <= 200),
  CONSTRAINT agendamentos_observacao_valida CHECK (
    observacao IS NULL OR (observacao = btrim(observacao) AND observacao <> ''
      AND length(observacao) <= 1000)),
  CONSTRAINT agendamentos_preco_valido CHECK (preco_centavos BETWEEN 0 AND 100000000),
  CONSTRAINT agendamentos_origem_valida CHECK (origem = 'painel'),
  -- R1: dois agendamentos ativos do mesmo profissional nunca se sobrepoem. A empresa entra na
  -- chave porque restricoes de exclusao ignoram a RLS (docs/banco.md). Encostar (fim = inicio) pode.
  CONSTRAINT agendamentos_sem_sobreposicao EXCLUDE USING gist (
    empresa_id WITH =, profissional_id WITH =, periodo WITH &&
  ) WHERE (status IN ('proposto', 'confirmado'))
);
CREATE INDEX agendamentos_dia_idx ON public.agendamentos (empresa_id, profissional_id, (lower(periodo)));
CREATE INDEX agendamentos_servico_idx ON public.agendamentos (empresa_id, servico_id);

SELECT app.aplicar_rls_empresa('public.agendamentos');
-- Sem DELETE (R10) e o UPDATE so alcanca status e motivo (o resto nunca muda).
GRANT SELECT, INSERT ON public.agendamentos TO zapat_app;
GRANT UPDATE (status, motivo_cancelamento) ON public.agendamentos TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- Compromissos pessoais (bloqueios): o titulo e a descricao sao privados (R12)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.bloqueios (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  profissional_id uuid NOT NULL,
  -- [inicio, fim): minuto inteiro, finito, de 5 minutos a 62 dias.
  periodo tstzrange NOT NULL,
  titulo text NOT NULL,
  descricao text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bloqueios_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT bloqueios_profissional_fk FOREIGN KEY (empresa_id, profissional_id)
    REFERENCES public.profissionais (empresa_id, id),
  CONSTRAINT bloqueios_periodo_valido CHECK (
    NOT isempty(periodo) AND NOT lower_inf(periodo) AND NOT upper_inf(periodo)
    AND lower_inc(periodo) AND NOT upper_inc(periodo)
    AND extract(epoch FROM lower(periodo)) % 60 = 0
    AND extract(epoch FROM upper(periodo)) % 60 = 0
    AND upper(periodo) - lower(periodo) BETWEEN interval '5 minutes' AND interval '62 days'),
  CONSTRAINT bloqueios_titulo_valido CHECK (
    titulo = btrim(titulo) AND titulo <> '' AND length(titulo) <= 120),
  CONSTRAINT bloqueios_descricao_valida CHECK (
    descricao IS NULL OR (descricao = btrim(descricao) AND descricao <> '' AND length(descricao) <= 1000))
);
CREATE INDEX bloqueios_periodo_idx ON public.bloqueios
  USING gist (empresa_id, profissional_id, periodo);

SELECT app.aplicar_rls_empresa('public.bloqueios');
-- Sem UPDATE: remove e cria de novo (cada passo fica na auditoria).
GRANT SELECT, INSERT, DELETE ON public.bloqueios TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- Funcoes de leitura (SECURITY INVOKER: valem a RLS e os privilegios de quem chama)
-- ---------------------------------------------------------------------------------------------

-- Intervalos de funcionamento do dia local p_dia, ja convertidos em instantes no fuso da empresa.
-- Em hora que nao existe ou que se repete (horario de verao) vale o AT TIME ZONE do PostgreSQL
-- (fixado em test/agenda-regras.test.ts).
CREATE FUNCTION app.janelas_funcionamento(p_dia date) RETURNS TABLE (abre timestamptz, fecha timestamptz)
  LANGUAGE sql STABLE SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
    SELECT (p_dia + h.inicio) AT TIME ZONE e.fuso_horario,
           (p_dia + h.fim) AT TIME ZONE e.fuso_horario
      FROM public.empresas e
      JOIN public.horarios_funcionamento h ON h.empresa_id = e.id
     WHERE e.id = (SELECT app.empresa_atual())
       AND h.dia_semana = extract(dow FROM p_dia)
     ORDER BY h.inicio
  $$;

-- Ocupacao do profissional dentro da janela: SO faixas de tempo (agendamentos ativos e
-- compromissos pessoais), sem titulo, descricao, cliente, motivo nem id. E a fronteira da R12:
-- o link publico so pode enxergar a agenda por aqui e por horarios_livres.
CREATE FUNCTION app.ocupacao(p_profissional uuid, p_janela tstzrange, p_ignorar uuid DEFAULT NULL)
  RETURNS TABLE (periodo tstzrange)
  LANGUAGE sql STABLE SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
    SELECT o.periodo FROM (
      SELECT a.periodo
        FROM public.agendamentos a
       WHERE a.empresa_id = (SELECT app.empresa_atual())
         AND a.profissional_id = p_profissional
         AND a.status IN ('proposto', 'confirmado')
         AND a.id IS DISTINCT FROM p_ignorar
         AND a.periodo && p_janela
      UNION ALL
      SELECT b.periodo
        FROM public.bloqueios b
       WHERE b.empresa_id = (SELECT app.empresa_atual())
         AND b.profissional_id = p_profissional
         AND b.periodo && p_janela
    ) o
    ORDER BY pg_catalog.lower(o.periodo), pg_catalog.upper(o.periodo)
  $$;

-- Horarios livres do dia local p_dia para uma duracao. Um instante t e livre quando:
--   1. o profissional esta ativo;
--   2. [t, t + duracao) cabe inteiro num intervalo de funcionamento do dia (sem atravessar a pausa);
--   3. t esta na grade de p_passo_min a partir do inicio do intervalo, ou e o fim de uma ocupacao
--      dentro do intervalo (encaixe colado);
--   4. t >= p_agora + antecedencia minima da empresa;
--   5. nao se sobrepoe a agendamento ativo (exceto p_ignorar) nem a compromisso pessoal.
-- Encostar e permitido. p_agora existe para os testes (padrao: agora).
-- Nao confere serviço ativo, "profissional faz o servico" nem horizonte: isso e do backend.
CREATE FUNCTION app.horarios_livres(
  p_profissional uuid, p_duracao_min integer, p_dia date,
  p_ignorar uuid DEFAULT NULL, p_agora timestamptz DEFAULT pg_catalog.now(),
  p_passo_min integer DEFAULT 15)
  RETURNS TABLE (inicio timestamptz, rotulo text)
  LANGUAGE plpgsql STABLE SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_fuso text;
  v_antecedencia integer;
  v_dur interval;
  v_ini timestamptz;
  v_fim timestamptz;
BEGIN
  IF p_duracao_min IS NULL OR p_duracao_min NOT BETWEEN 5 AND 720
     OR p_passo_min IS NULL OR p_passo_min NOT BETWEEN 1 AND 720
     OR p_dia IS NULL OR p_agora IS NULL THEN
    RAISE EXCEPTION 'parametro_invalido' USING ERRCODE = '22023';
  END IF;
  v_dur := pg_catalog.make_interval(mins => p_duracao_min);

  SELECT e.fuso_horario, e.antecedencia_min INTO v_fuso, v_antecedencia
    FROM public.empresas e WHERE e.id = (SELECT app.empresa_atual());
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profissionais p
     WHERE p.empresa_id = (SELECT app.empresa_atual()) AND p.id = p_profissional AND p.ativo
  ) THEN
    RETURN;
  END IF;
  SELECT pg_catalog.min(j.abre), pg_catalog.max(j.fecha) INTO v_ini, v_fim
    FROM app.janelas_funcionamento(p_dia) j;
  IF v_ini IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH ocup AS MATERIALIZED (
    SELECT o.periodo FROM app.ocupacao(p_profissional, pg_catalog.tstzrange(v_ini, v_fim, '[)'), p_ignorar) o
  ),
  cand AS (
    SELECT j.fecha, j.abre + pg_catalog.make_interval(mins => g.k * p_passo_min) AS t
      FROM app.janelas_funcionamento(p_dia) j
     CROSS JOIN LATERAL pg_catalog.generate_series(
       0, (extract(epoch FROM (j.fecha - j.abre)) / 60)::integer / p_passo_min) AS g(k)
    UNION
    SELECT j.fecha, pg_catalog.upper(o.periodo)
      FROM app.janelas_funcionamento(p_dia) j
      JOIN ocup o ON pg_catalog.upper(o.periodo) >= j.abre AND pg_catalog.upper(o.periodo) < j.fecha
  )
  SELECT DISTINCT c.t, pg_catalog.to_char(c.t AT TIME ZONE v_fuso, 'HH24:MI')
    FROM cand c
   WHERE c.t + v_dur <= c.fecha
     AND c.t >= p_agora + pg_catalog.make_interval(mins => v_antecedencia)
     AND NOT EXISTS (
       SELECT 1 FROM ocup o WHERE o.periodo && pg_catalog.tstzrange(c.t, c.t + v_dur, '[)'))
   ORDER BY c.t;
END
$$;

-- Por que o periodo nao cabe na agenda do profissional? NULL = cabe. Valores: profissional_inativo,
-- fora_do_funcionamento, sobre_bloqueio, ocupado. VOLATILE de proposito: cada chamada tira um
-- retrato novo do banco, entao, depois de a trava do profissional ser obtida, enxerga o que a
-- transacao concorrente acabou de gravar (uma funcao STABLE usaria o retrato de antes da trava).
CREATE FUNCTION app.motivo_fora_da_agenda(
  p_profissional uuid, p_periodo tstzrange, p_ignorar uuid DEFAULT NULL) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_fuso text;
  v_dia date;
BEGIN
  IF p_periodo IS NULL OR pg_catalog.isempty(p_periodo)
     OR pg_catalog.lower_inf(p_periodo) OR pg_catalog.upper_inf(p_periodo) THEN
    RAISE EXCEPTION 'periodo_invalido' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profissionais p
     WHERE p.empresa_id = (SELECT app.empresa_atual()) AND p.id = p_profissional AND p.ativo
  ) THEN
    RETURN 'profissional_inativo';
  END IF;
  SELECT e.fuso_horario INTO v_fuso FROM public.empresas e WHERE e.id = (SELECT app.empresa_atual());
  v_dia := (pg_catalog.lower(p_periodo) AT TIME ZONE v_fuso)::date;
  IF NOT EXISTS (
    SELECT 1 FROM app.janelas_funcionamento(v_dia) j
     WHERE j.abre <= pg_catalog.lower(p_periodo) AND pg_catalog.upper(p_periodo) <= j.fecha
  ) THEN
    RETURN 'fora_do_funcionamento';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.bloqueios b
     WHERE b.empresa_id = (SELECT app.empresa_atual())
       AND b.profissional_id = p_profissional AND b.periodo && p_periodo
  ) THEN
    RETURN 'sobre_bloqueio';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.agendamentos a
     WHERE a.empresa_id = (SELECT app.empresa_atual())
       AND a.profissional_id = p_profissional
       AND a.status IN ('proposto', 'confirmado')
       AND a.id IS DISTINCT FROM p_ignorar
       AND a.periodo && p_periodo
  ) THEN
    RETURN 'ocupado';
  END IF;
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------------------------

-- Antes de inserir agendamento. Ordem fixa das travas (evita deadlock): empresa, profissional de
-- destino, linha do agendamento. Empresa FOR SHARE: "substituir horarios" (FOR UPDATE na empresa)
-- espera as marcacoes em curso e as seguintes enxergam a semana nova inteira.
-- A sobreposicao ('ocupado') fica com a restricao de exclusao (23P01), que e a garantia da R1.
CREATE FUNCTION app.agendamento_antes_de_inserir() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_origem public.agendamentos;
  v_motivo text;
BEGIN
  PERFORM 1 FROM public.empresas e WHERE e.id = NEW.empresa_id FOR SHARE;
  PERFORM 1 FROM public.profissionais p
   WHERE p.empresa_id = NEW.empresa_id AND p.id = NEW.profissional_id FOR UPDATE;
  IF NOT FOUND THEN
    -- Profissional inexistente ou de outra empresa: a FK composta recusa (23503).
    RETURN NEW;
  END IF;

  IF NEW.status NOT IN ('proposto', 'confirmado') THEN
    RAISE EXCEPTION 'agendamento_status_inicial_invalido' USING ERRCODE = '23514';
  END IF;

  IF NEW.remarcado_de_id IS NOT NULL THEN
    SELECT a.* INTO v_origem FROM public.agendamentos a
     WHERE a.empresa_id = NEW.empresa_id AND a.id = NEW.remarcado_de_id;
    IF NOT FOUND THEN
      RETURN NEW;  -- a FK composta recusa (23503)
    END IF;
    IF v_origem.status <> 'remarcado' THEN
      RAISE EXCEPTION 'remarcacao_origem_invalida' USING ERRCODE = '23514';
    END IF;
    -- Remarcar mantem servico, cliente, preco original e duracao.
    IF v_origem.servico_id <> NEW.servico_id OR v_origem.cliente_nome <> NEW.cliente_nome
       OR v_origem.preco_centavos <> NEW.preco_centavos
       OR (pg_catalog.upper(v_origem.periodo) - pg_catalog.lower(v_origem.periodo))
          <> (pg_catalog.upper(NEW.periodo) - pg_catalog.lower(NEW.periodo)) THEN
      RAISE EXCEPTION 'remarcacao_inconsistente' USING ERRCODE = '23514';
    END IF;
  END IF;

  v_motivo := app.motivo_fora_da_agenda(NEW.profissional_id, NEW.periodo, NULL);
  IF v_motivo IN ('profissional_inativo', 'fora_do_funcionamento') THEN
    RAISE EXCEPTION '%', v_motivo USING ERRCODE = '23514';
  ELSIF v_motivo = 'sobre_bloqueio' THEN
    RAISE EXCEPTION '%', v_motivo USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_antes_de_inserir() FROM PUBLIC;

-- Unica mudanca permitida: de ativo para cancelado ou remarcado. Nenhuma outra coluna muda.
CREATE FUNCTION app.agendamento_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_livres text[] := ARRAY['status', 'motivo_cancelamento', 'encerrado_em', 'atualizado_em'];
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - v_livres) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - v_livres)
     OR OLD.status NOT IN ('proposto', 'confirmado')
     OR NEW.status NOT IN ('cancelado', 'remarcado') THEN
    RAISE EXCEPTION 'agendamento_imutavel' USING ERRCODE = '23514';
  END IF;
  NEW.encerrado_em := pg_catalog.now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_transicao() FROM PUBLIC;

-- R10: agendamento nao se apaga, nem pelo dono do banco.
CREATE FUNCTION app.agendamento_sem_apagar() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION 'agendamento_nao_apagavel' USING ERRCODE = '42501';
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_sem_apagar() FROM PUBLIC;

CREATE TRIGGER agendamentos_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER agendamentos_1_inserir BEFORE INSERT ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.agendamento_antes_de_inserir();
CREATE TRIGGER agendamentos_1_transicao BEFORE UPDATE ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.agendamento_transicao();
CREATE TRIGGER agendamentos_1_sem_apagar BEFORE DELETE ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.agendamento_sem_apagar();
CREATE TRIGGER agendamentos_2_atualizado_em BEFORE UPDATE ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER agendamentos_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- Compromisso pessoal nao pode cobrir agendamento ativo. Trava o profissional (mesma trava da
-- marcacao): marcar e criar compromisso no mesmo horario se enfileiram e o segundo ve o primeiro.
CREATE FUNCTION app.bloqueio_valido() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  PERFORM 1 FROM public.profissionais p
   WHERE p.empresa_id = NEW.empresa_id AND p.id = NEW.profissional_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NEW;  -- a FK composta recusa (23503)
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.agendamentos a
     WHERE a.empresa_id = NEW.empresa_id AND a.profissional_id = NEW.profissional_id
       AND a.status IN ('proposto', 'confirmado') AND a.periodo && NEW.periodo
  ) THEN
    RAISE EXCEPTION 'bloqueio_sobre_agendamento' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.bloqueio_valido() FROM PUBLIC;

CREATE TRIGGER bloqueios_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.bloqueios
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER bloqueios_1_valido BEFORE INSERT OR UPDATE ON public.bloqueios
  FOR EACH ROW EXECUTE FUNCTION app.bloqueio_valido();
CREATE TRIGGER bloqueios_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.bloqueios
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- Defesa em profundidade: profissional com agendamento ativo que ainda nao terminou nao se
-- desativa. O BEFORE UPDATE ja segura a linha do profissional (mesma trava da marcacao), entao a
-- conferencia enxerga qualquer marcacao concorrente ja confirmada.
CREATE FUNCTION app.profissional_desativar_valido() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.ativo AND NOT NEW.ativo AND EXISTS (
    SELECT 1 FROM public.agendamentos a
     WHERE a.empresa_id = OLD.empresa_id AND a.profissional_id = OLD.id
       AND a.status IN ('proposto', 'confirmado')
       AND pg_catalog.upper(a.periodo) > pg_catalog.clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'profissional_com_agendamento_futuro' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.profissional_desativar_valido() FROM PUBLIC;

CREATE TRIGGER profissionais_1_desativar BEFORE UPDATE OF ativo ON public.profissionais
  FOR EACH ROW EXECUTE FUNCTION app.profissional_desativar_valido();

-- ---------------------------------------------------------------------------------------------
-- Privilegios das funcoes: PUBLIC fora; EXECUTE so nas 4 de leitura (as de trigger nao precisam).
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
  app.janelas_funcionamento(date),
  app.ocupacao(uuid, tstzrange, uuid),
  app.horarios_livres(uuid, integer, date, uuid, timestamptz, integer),
  app.motivo_fora_da_agenda(uuid, tstzrange, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.janelas_funcionamento(date),
  app.ocupacao(uuid, tstzrange, uuid),
  app.horarios_livres(uuid, integer, date, uuid, timestamptz, integer),
  app.motivo_fora_da_agenda(uuid, tstzrange, uuid)
  TO zapat_app;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
