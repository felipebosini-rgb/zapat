-- migrate:up

-- Fatia 1.2b: auditoria de toda mudanca de configuracao (premissas, secao 6): quem, quando, o que.
-- A tabela e por empresa (RLS padrao) e so recebe INSERT e SELECT da aplicacao: sem UPDATE e sem
-- DELETE, entao o historico nao e reescrito pela aplicacao (so o dono do banco, em migracao).
CREATE TABLE public.auditoria (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- Conta que fez a mudanca (app.ator_id, definido por comEmpresa(..., { atorId })). NULL quando a
  -- mudanca nao veio de uma pessoa (migracao, funcao de plataforma). Sem FK de proposito: o
  -- historico sobrevive a qualquer mudanca em plataforma.contas.
  ator_id uuid,
  tabela text NOT NULL,
  registro_id uuid,
  acao text NOT NULL CHECK (acao IN ('inserir', 'alterar', 'apagar')),
  antes jsonb,
  depois jsonb,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auditoria_empresa_idx ON public.auditoria (empresa_id, criado_em);
CREATE INDEX auditoria_registro_idx ON public.auditoria (empresa_id, tabela, registro_id);

SELECT app.aplicar_rls_empresa('public.auditoria');

GRANT SELECT, INSERT ON public.auditoria TO zapat_app;

-- Trigger de auditoria, para qualquer tabela de empresa. SECURITY INVOKER: roda com as permissoes
-- (e a RLS) de quem faz a mudanca, entao so grava na auditoria da propria empresa. O ator vem do
-- contexto da transacao (app.ator_id); UUID invalido da erro e a mudanca inteira falha (fecha).
-- Argumento opcional: nome da coluna que guarda a empresa (padrao empresa_id; em empresas e id).
-- UPDATE que nao muda nada alem de atualizado_em nao gera linha.
CREATE FUNCTION app.auditar() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_antes jsonb;
  v_depois jsonb;
  v_ref jsonb;
  v_acao text;
  v_coluna text := coalesce(TG_ARGV[0], 'empresa_id');
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_depois := to_jsonb(NEW);
    v_ref := v_depois;
    v_acao := 'inserir';
  ELSIF TG_OP = 'UPDATE' THEN
    v_antes := to_jsonb(OLD);
    v_depois := to_jsonb(NEW);
    v_ref := v_depois;
    v_acao := 'alterar';
    IF (v_antes - 'atualizado_em') = (v_depois - 'atualizado_em') THEN
      RETURN NULL;
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    v_antes := to_jsonb(OLD);
    v_ref := v_antes;
    v_acao := 'apagar';
  ELSE
    RAISE EXCEPTION 'auditar: operacao % nao suportada', TG_OP;
  END IF;

  INSERT INTO public.auditoria (empresa_id, ator_id, tabela, registro_id, acao, antes, depois)
  VALUES (
    (v_ref ->> v_coluna)::uuid,
    nullif(current_setting('app.ator_id', true), '')::uuid,
    TG_TABLE_NAME,
    (v_ref ->> 'id')::uuid,
    v_acao, v_antes, v_depois);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.auditar() FROM PUBLIC;

-- Trigger BEFORE UPDATE: mantem atualizado_em sempre correto, sem depender da aplicacao.
CREATE FUNCTION app.tocar_atualizado_em() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.atualizado_em := now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.tocar_atualizado_em() FROM PUBLIC;

-- migrate:down
-- Migrações só para frente (premissas, seção 8): sem reversão.
