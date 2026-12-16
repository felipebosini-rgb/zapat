-- migrate:up

-- Schema de infraestrutura (funcoes de RLS). A aplicacao so ganha USAGE e EXECUTE no necessario.
CREATE SCHEMA app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO zapat_app;

-- A aplicacao le/escreve em public, mas nao cria nada la.
GRANT USAGE ON SCHEMA public TO zapat_app;

-- Empresa do contexto da transacao. Definida por comEmpresa() via set_config(..., true).
-- Sem contexto devolve NULL (comparacao com NULL nunca e verdadeira: nenhuma linha).
-- UUID invalido levanta erro (falha fechada).
CREATE FUNCTION app.empresa_atual() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(pg_catalog.current_setting('app.empresa_id', true), '')::uuid $$;
REVOKE ALL ON FUNCTION app.empresa_atual() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.empresa_atual() TO zapat_app;

-- Liga RLS (ENABLE + FORCE) numa tabela com coluna empresa_id e cria a politica padrao.
-- Uso nas migracoes (como zapat_owner): SELECT app.aplicar_rls_empresa('public.minha_tabela');
CREATE FUNCTION app.aplicar_rls_empresa(tabela regclass) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = tabela AND attname = 'empresa_id' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'a tabela % nao tem a coluna empresa_id', tabela;
  END IF;

  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tabela);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tabela);
  EXECUTE format('DROP POLICY IF EXISTS isolamento_empresa ON %s', tabela);
  EXECUTE format(
    'CREATE POLICY isolamento_empresa ON %s FOR ALL '
    'USING (empresa_id = (SELECT app.empresa_atual())) '
    'WITH CHECK (empresa_id = (SELECT app.empresa_atual()))',
    tabela);
END
$$;
REVOKE ALL ON FUNCTION app.aplicar_rls_empresa(regclass) FROM PUBLIC;

-- migrate:down
-- Migrações só para frente (premissas, seção 8): sem reversão.
