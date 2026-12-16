-- migrate:up

-- Fatia 1.3a: preparo da agenda (btree_gist, fuso valido, antecedencia minima, ator obrigatorio).

-- Restricao de exclusao da agenda (R1) precisa de btree_gist para comparar uuid com "=" dentro de
-- um indice GiST. A extensao e "trusted": o dono do banco (zapat_owner, sem superusuario) a cria.
-- Fica em public: o preparo dos testes derruba o schema public e a migracao a recria.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

-- ---------------------------------------------------------------------------------------------
-- Fuso horario valido (a agenda converte hora local em instante so no PostgreSQL)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.validar_fuso() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.fuso_horario IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = NEW.fuso_horario
  ) THEN
    RAISE EXCEPTION 'fuso_invalido' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.validar_fuso() FROM PUBLIC;

CREATE TRIGGER empresas_fuso_valido BEFORE INSERT OR UPDATE OF fuso_horario ON public.empresas
  FOR EACH ROW EXECUTE FUNCTION app.validar_fuso();

-- ---------------------------------------------------------------------------------------------
-- Antecedencia minima (vale tambem para o painel), em minutos: de 0 a 7 dias.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.empresas ADD COLUMN antecedencia_min integer NOT NULL DEFAULT 60;
ALTER TABLE public.empresas ADD CONSTRAINT empresas_antecedencia_valida
  CHECK (antecedencia_min BETWEEN 0 AND 10080);
GRANT UPDATE (antecedencia_min) ON public.empresas TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- Ator obrigatorio: gravar sem app.ator_id (comEmpresa sem atorId) e recusado com 42501.
-- Ligado so nas tabelas da agenda (nas anteriores mudaria testes e o fluxo criar_empresa).
-- UUID invalido tambem falha (fecha).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.exigir_ator() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF nullif(pg_catalog.current_setting('app.ator_id', true), '') IS NULL THEN
    RAISE EXCEPTION 'ator_obrigatorio' USING ERRCODE = '42501';
  END IF;
  PERFORM nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.exigir_ator() FROM PUBLIC;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
