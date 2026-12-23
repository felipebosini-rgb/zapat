-- migrate:up

-- Fatia B1 (PR B, etapa 1): ligar a conta do Mercado Pago. So a tabela da tentativa de ligar a conta
-- (uso unico, vence em 10 min). Soma e alarga: nada aqui mexe em tabela existente.
-- O ator e a propria pessoa que esta ligando (conta_id = ator da transacao). Sem auditoria: a
-- tentativa e credencial temporaria (como mp_chaves). Regras em docs/banco.md ("Cobranca na reserva").

-- ---------------------------------------------------------------------------------------------
-- 1. Tentativa de ligar a conta (uma por clique em "ligar", usada uma vez)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.mp_autorizacoes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- Quem iniciou (uma pessoa da empresa). So ela consome a tentativa.
  conta_id uuid NOT NULL,
  -- SHA-256 do codigo de estado (o texto nunca fica no banco) e da sessao de quem iniciou.
  estado_hash bytea NOT NULL,
  sessao_hash bytea NOT NULL,
  -- Verificador PKCE, cifrado por campo (mesmo formato de mp_chaves.acesso).
  verificador bytea NOT NULL,
  expira_em timestamptz NOT NULL,
  usada_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mp_autorizacoes_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT mp_autorizacoes_estado_key UNIQUE (empresa_id, estado_hash),
  CONSTRAINT mp_autorizacoes_estado_hash_valido CHECK (octet_length(estado_hash) = 32),
  CONSTRAINT mp_autorizacoes_sessao_hash_valido CHECK (octet_length(sessao_hash) = 32),
  CONSTRAINT mp_autorizacoes_verificador_cifrado CHECK (
    octet_length(verificador) BETWEEN 34 AND 4096 AND substring(verificador FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT mp_autorizacoes_prazo CHECK (
    expira_em > criado_em AND expira_em <= criado_em + interval '10 minutes')
);

SELECT app.aplicar_rls_empresa('public.mp_autorizacoes');
GRANT SELECT, INSERT ON public.mp_autorizacoes TO zapat_app;
GRANT UPDATE (usada_em) ON public.mp_autorizacoes TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 2. Funcoes de ator e de transicao
-- ---------------------------------------------------------------------------------------------

-- So pessoa: recusa o ator de link, o da secretaria e o de pagamento.
CREATE FUNCTION app.recusa_link_secretaria_pagamento() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF v_ator IN ('00000000-0000-4000-8000-000000000001'::uuid,
                '00000000-0000-4000-8000-000000000002'::uuid,
                '00000000-0000-4000-8000-000000000004'::uuid) THEN
    RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.recusa_link_secretaria_pagamento() FROM PUBLIC;

-- A tentativa e da pessoa que a iniciou. Insercao: conta_id = ator. Uso: so usada_em, de nulo para
-- uma data, e so antes de expirar (relogio do banco).
CREATE FUNCTION app.mp_autorizacao_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF NEW.conta_id IS DISTINCT FROM v_ator THEN
    RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'usada_em') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'usada_em')
     OR OLD.usada_em IS NOT NULL OR NEW.usada_em IS NULL
     OR pg_catalog.clock_timestamp() >= OLD.expira_em THEN
    RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.mp_autorizacao_transicao() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Gatilhos (a ordem do nome importa: o de ator vem antes do de regra)
-- ---------------------------------------------------------------------------------------------

CREATE TRIGGER mp_autorizacoes_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.mp_autorizacoes
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER mp_autorizacoes_1_ator BEFORE INSERT OR UPDATE ON public.mp_autorizacoes
  FOR EACH ROW EXECUTE FUNCTION app.recusa_link_secretaria_pagamento();
CREATE TRIGGER mp_autorizacoes_2_transicao BEFORE INSERT OR UPDATE ON public.mp_autorizacoes
  FOR EACH ROW EXECUTE FUNCTION app.mp_autorizacao_transicao();
CREATE TRIGGER mp_autorizacoes_3_sem_apagar BEFORE DELETE ON public.mp_autorizacoes
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_sem_apagar();

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
