-- migrate:up

-- C1 do link de pagamento (B1, PR C), etapa 1: o orcamento volta quando a reserva que o usou nao e
-- paga. So ACRESCENTA (e recria um indice com o mesmo nome). Pecas:
--   1. propostas_agendamento.orcamento_liberado_em (quando uma reserva que usava o orcamento deixou de
--      valer) e paga_ao_reservar (a forma de pagamento que o resumo disse ao cliente, so no INSERT);
--   2. o indice de "orcamento usado" so conta a proposta que ainda usa o orcamento;
--   3. gatilho em agendamentos: proposto -> expirado/cancelado solta o orcamento; expirado ->
--      confirmado prende de novo (o indice unico recusa um segundo uso);
--   4. app.propostas_transicao aceita so essa troca de orcamento_liberado_em, nos dois sentidos;
--   5. app.orcamento_vencido_na_volta e app.orcamento_livre: a definicao unica de "vencido na volta" e
--      de "livre" para as consultas da secretaria;
--   6. devolucoes: motivo novo orcamento_usado.

-- ---------------------------------------------------------------------------------------------
-- 1. Colunas e CHECK
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.propostas_agendamento
  ADD COLUMN orcamento_liberado_em timestamptz,
  ADD COLUMN paga_ao_reservar boolean NOT NULL DEFAULT false;

ALTER TABLE public.propostas_agendamento ADD CONSTRAINT propostas_orcamento_liberado_valido CHECK (
  orcamento_liberado_em IS NULL OR (estado = 'confirmada' AND orcamento_id IS NOT NULL));

-- So a troca de orcamento_liberado_em (e so ela) chega ao banco pela aplicacao; o gatilho de
-- transicao confere quando e em que sentido.
GRANT UPDATE (orcamento_liberado_em) ON public.propostas_agendamento TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 2. Indices
-- ---------------------------------------------------------------------------------------------

-- Um orcamento serve a um atendimento so: a reserva que ja devolveu o orcamento nao conta.
DROP INDEX public.propostas_orcamento_usado_idx;
CREATE UNIQUE INDEX propostas_orcamento_usado_idx
  ON public.propostas_agendamento (empresa_id, orcamento_id)
  WHERE estado = 'confirmada' AND orcamento_id IS NOT NULL AND orcamento_liberado_em IS NULL;

-- O gatilho de agendamentos e as consultas de teste procuram a proposta pelo agendamento.
CREATE INDEX propostas_agendamento_resultado_idx ON public.propostas_agendamento (empresa_id, agendamento_id)
  WHERE agendamento_id IS NOT NULL;

-- As buscas de "orcamento devolvido" (orcamento_vencido_na_volta e as listas da secretaria) acham as
-- propostas com orcamento_liberado_em preenchido por este indice; sem ele, cada orcamento antigo le a
-- empresa inteira (medido na revisao 1 da C1: 50 mil propostas levavam ~100 ms por consulta).
CREATE INDEX propostas_orcamento_liberado_idx ON public.propostas_agendamento (empresa_id, orcamento_id)
  WHERE orcamento_liberado_em IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 3. Transicao da proposta: o ramo novo vem ANTES de "ja resolvida"
-- ---------------------------------------------------------------------------------------------

-- O corpo atual inteiro, com o ramo de orcamento_liberado_em no comeco. Fora desse ramo, nada muda.
CREATE OR REPLACE FUNCTION app.propostas_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- Devolucao do orcamento: numa proposta confirmada, so orcamento_liberado_em muda, e so nos dois
  -- sentidos que o atendimento permite. Qualquer outro caso cai no erro de sempre, logo abaixo.
  IF OLD.estado = 'confirmada' AND NEW.estado = 'confirmada'
     AND (pg_catalog.to_jsonb(NEW) - 'orcamento_liberado_em')
         IS NOT DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'orcamento_liberado_em') THEN
    -- Soltar: a reserva deixou de valer (expirada ou cancelada), tem cobranca e nenhum pagamento confirmou.
    IF OLD.orcamento_liberado_em IS NULL AND NEW.orcamento_liberado_em IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM public.agendamentos a
          WHERE a.empresa_id = NEW.empresa_id AND a.id = NEW.agendamento_id
            AND a.status IN ('expirado', 'cancelado')
            AND EXISTS (SELECT 1 FROM public.cobrancas c
                         WHERE c.empresa_id = a.empresa_id AND c.agendamento_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM public.cobrancas c
                              JOIN public.pagamentos p
                                ON p.empresa_id = c.empresa_id AND p.cobranca_id = c.id
                             WHERE c.empresa_id = a.empresa_id AND c.agendamento_id = a.id
                               AND p.destino = 'confirmou')) THEN
      RETURN NEW;
    END IF;
    -- Prender de novo: o atendimento voltou a ser confirmado.
    IF OLD.orcamento_liberado_em IS NOT NULL AND NEW.orcamento_liberado_em IS NULL
       AND EXISTS (
         SELECT 1 FROM public.agendamentos a
          WHERE a.empresa_id = NEW.empresa_id AND a.id = NEW.agendamento_id
            AND a.status = 'confirmado') THEN
      RETURN NEW;
    END IF;
  END IF;

  IF OLD.estado <> 'aberta' THEN
    RAISE EXCEPTION 'proposta_ja_resolvida' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado = 'aberta' THEN
    RAISE EXCEPTION 'proposta_nao_reabre' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'estado' - 'agendamento_id' - 'resolvida_em')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'estado' - 'agendamento_id' - 'resolvida_em') THEN
    RAISE EXCEPTION 'proposta_imutavel' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado = 'confirmada' AND OLD.expira_em <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'proposta_vencida' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado = 'vencida' AND OLD.expira_em > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'proposta_ainda_valida' USING ERRCODE = '23514';
  END IF;
  NEW.resolvida_em := coalesce(NEW.resolvida_em, pg_catalog.clock_timestamp());
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.propostas_transicao() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Gatilho de agendamentos: solta e prende o orcamento
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.agendamento_orcamento() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.status = 'confirmado' THEN
    -- Expirado -> confirmado: prende o orcamento de volta. Se outra proposta ja o usa, o indice
    -- unico recusa (23505) e a confirmacao inteira falha.
    UPDATE public.propostas_agendamento
       SET orcamento_liberado_em = NULL
     WHERE empresa_id = NEW.empresa_id AND agendamento_id = NEW.id AND estado = 'confirmada'
       AND orcamento_id IS NOT NULL AND orcamento_liberado_em IS NOT NULL;
  ELSE
    -- Proposto -> expirado ou cancelado: solta o orcamento que a reserva usava.
    UPDATE public.propostas_agendamento
       SET orcamento_liberado_em = pg_catalog.clock_timestamp()
     WHERE empresa_id = NEW.empresa_id AND agendamento_id = NEW.id AND estado = 'confirmada'
       AND orcamento_id IS NOT NULL AND orcamento_liberado_em IS NULL;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_orcamento() FROM PUBLIC;

-- Confirmado -> cancelado NAO solta o orcamento: o atendimento aconteceu e segue em uso (como hoje).
CREATE TRIGGER agendamentos_5_orcamento AFTER UPDATE ON public.agendamentos
  FOR EACH ROW WHEN ((OLD.status = 'proposto' AND NEW.status IN ('expirado', 'cancelado'))
                     OR (OLD.status = 'expirado' AND NEW.status = 'confirmado'))
  EXECUTE FUNCTION app.agendamento_orcamento();

-- ---------------------------------------------------------------------------------------------
-- 5. Definicao unica de "vencido na volta" e de "livre" (STABLE: enxerga o que a transacao gravou)
-- ---------------------------------------------------------------------------------------------

-- Aceito, ja devolvido por uma reserva, sem uso atual e com o prazo vencido.
CREATE FUNCTION app.orcamento_vencido_na_volta(p_orcamento uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.orcamentos o
            WHERE o.id = p_orcamento AND o.estado = 'aceito'
              AND o.valido_ate <= pg_catalog.clock_timestamp())
     AND EXISTS (
           SELECT 1 FROM public.propostas_agendamento p
            WHERE p.orcamento_id = p_orcamento AND p.estado = 'confirmada'
              AND p.orcamento_liberado_em IS NOT NULL)
     AND NOT EXISTS (
           SELECT 1 FROM public.propostas_agendamento p
            WHERE p.orcamento_id = p_orcamento AND p.estado = 'confirmada'
              AND p.orcamento_liberado_em IS NULL);
$$;

-- Sem uso atual e sem vencer na volta. Orcamento que nao existe (ou de outra empresa, que a RLS
-- esconde) nao e livre.
CREATE FUNCTION app.orcamento_livre(p_orcamento uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
  SELECT EXISTS (SELECT 1 FROM public.orcamentos o WHERE o.id = p_orcamento)
     AND NOT EXISTS (
           SELECT 1 FROM public.propostas_agendamento p
            WHERE p.orcamento_id = p_orcamento AND p.estado = 'confirmada'
              AND p.orcamento_liberado_em IS NULL)
     AND NOT app.orcamento_vencido_na_volta(p_orcamento);
$$;

REVOKE ALL ON FUNCTION app.orcamento_vencido_na_volta(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.orcamento_livre(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.orcamento_vencido_na_volta(uuid) TO zapat_app;
GRANT EXECUTE ON FUNCTION app.orcamento_livre(uuid) TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 6. Motivo de devolucao novo
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.devolucoes DROP CONSTRAINT devolucoes_motivo_valido,
  ADD CONSTRAINT devolucoes_motivo_valido CHECK (motivo IN (
    'horario_ocupado', 'pagamento_repetido', 'reserva_cancelada', 'valor_diferente',
    'orcamento_usado'));

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Reverter e reverter o codigo da C1,
-- com as reservas abertas resolvidas antes.
