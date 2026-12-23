-- migrate:up

-- Fatia 2.1c-2 (PR A, R20): ligar e desligar a secretaria. Desligada, ou ligada sem o minimo, a
-- secretaria nao responde cliente no canal whatsapp. So ACRESCENTA: a coluna `ligada` nasce true
-- nas empresas que ja tinham nome da atendente (elas ja atendiam), e false nas outras.
-- Pecas:
--   1. secretaria_config: `ligada` (NOT NULL, padrao false) e `primeira_ligacao_em` (quando foi
--      ligada pela primeira vez; so o gatilho escreve, nunca o app);
--   2. app.minimo_da_secretaria(): as quatro condicoes do minimo, numa linha so, filtradas pela
--      empresa do contexto (RLS, SECURITY INVOKER);
--   3. gatilho secretaria_config_1b_ligar: recusa ligar sem o minimo (23514) e controla
--      primeira_ligacao_em (o valor que o app manda nunca vale);
--   4. avisos_email ganha o tipo 'ligada' (e-mail da primeira ligacao, com o conteudo gravado).
-- Migracao sem UPDATE: com FORCE ROW LEVEL SECURITY um UPDATE sem contexto nao falha, muda 0 linhas.

-- ---------------------------------------------------------------------------------------------
-- 1. Colunas de secretaria_config
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.secretaria_config ADD COLUMN ligada boolean, ADD COLUMN primeira_ligacao_em timestamptz;
ALTER TABLE public.secretaria_config
  ALTER COLUMN ligada TYPE boolean USING (nome_atendente IS NOT NULL),
  ALTER COLUMN primeira_ligacao_em TYPE timestamptz USING (CASE WHEN nome_atendente IS NOT NULL THEN now() END);
ALTER TABLE public.secretaria_config ALTER COLUMN ligada SET DEFAULT false, ALTER COLUMN ligada SET NOT NULL;

-- So a ligada pode ser escrita pelo app. primeira_ligacao_em nao tem GRANT: so o gatilho a escreve.
GRANT UPDATE (ligada) ON public.secretaria_config TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 2. O minimo da secretaria (uma linha, nunca nula; so a empresa do contexto)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.minimo_da_secretaria()
  RETURNS TABLE (tem_nome boolean, tem_servico boolean, tem_horario boolean, tem_profissional boolean)
  LANGUAGE sql STABLE SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
  SELECT
    EXISTS (SELECT 1 FROM public.secretaria_config c
             WHERE c.empresa_id = (SELECT app.empresa_atual()) AND c.nome_atendente IS NOT NULL),
    EXISTS (SELECT 1 FROM public.servicos s
             WHERE s.empresa_id = (SELECT app.empresa_atual()) AND s.ativo),
    EXISTS (SELECT 1 FROM public.horarios_funcionamento h
             WHERE h.empresa_id = (SELECT app.empresa_atual())),
    EXISTS (SELECT 1 FROM public.profissionais p
              JOIN public.profissionais_servicos ps
                ON ps.empresa_id = p.empresa_id AND ps.profissional_id = p.id
              JOIN public.servicos s
                ON s.empresa_id = ps.empresa_id AND s.id = ps.servico_id
             WHERE p.empresa_id = (SELECT app.empresa_atual()) AND p.ativo AND s.ativo)
$$;
REVOKE ALL ON FUNCTION app.minimo_da_secretaria() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.minimo_da_secretaria() TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 3. Gatilho: ligar exige o minimo; primeira_ligacao_em
-- ---------------------------------------------------------------------------------------------

-- Ordem dos gatilhos pelo nome: depois de secretaria_config_1_ator e antes de secretaria_config_2_versao.
-- "Esta ligando" = a nova linha esta ligada e (insert, ou a linha antiga nao estava ligada).
CREATE FUNCTION app.secretaria_config_ligar() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_ligando boolean;
  v_completo boolean;
BEGIN
  v_ligando := NEW.ligada AND (TG_OP = 'INSERT' OR NOT OLD.ligada);
  IF v_ligando THEN
    -- O nome vem da linha nova (a antiga ainda nao foi gravada); os outros tres, da funcao.
    SELECT m.tem_servico AND m.tem_horario AND m.tem_profissional
      INTO v_completo
      FROM app.minimo_da_secretaria() m;
    IF NEW.nome_atendente IS NULL OR NOT coalesce(v_completo, false) THEN
      RAISE EXCEPTION 'secretaria_minimo_incompleto' USING ERRCODE = '23514',
        CONSTRAINT = 'secretaria_config_minimo';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.primeira_ligacao_em := CASE WHEN v_ligando THEN now() END;
  ELSE
    NEW.primeira_ligacao_em := OLD.primeira_ligacao_em;
    IF v_ligando AND OLD.primeira_ligacao_em IS NULL THEN
      NEW.primeira_ligacao_em := now();
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.secretaria_config_ligar() FROM PUBLIC;

CREATE TRIGGER secretaria_config_1b_ligar BEFORE INSERT OR UPDATE ON public.secretaria_config
  FOR EACH ROW EXECUTE FUNCTION app.secretaria_config_ligar();

-- ---------------------------------------------------------------------------------------------
-- 4. avisos_email: o aviso da primeira ligacao (tipo 'ligada', sem mudanca, com conteudo)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.avisos_email ALTER COLUMN mudanca_id DROP NOT NULL;
ALTER TABLE public.avisos_email ADD COLUMN tipo text NOT NULL DEFAULT 'mudanca', ADD COLUMN conteudo jsonb;
ALTER TABLE public.avisos_email ADD CONSTRAINT avisos_email_tipo_valido
  CHECK (tipo IN ('mudanca', 'ligada'));
ALTER TABLE public.avisos_email ADD CONSTRAINT avisos_email_tipo_coerente CHECK (
  (tipo = 'mudanca' AND mudanca_id IS NOT NULL AND conteudo IS NULL)
  OR (tipo = 'ligada' AND mudanca_id IS NULL AND conteudo IS NOT NULL));
-- O conteudo e um objeto JSON de ate 90.000 bytes (a lista de precos, no maximo 100 servicos).
ALTER TABLE public.avisos_email ADD CONSTRAINT avisos_email_conteudo_valido CHECK (
  conteudo IS NULL OR (jsonb_typeof(conteudo) = 'object' AND octet_length(conteudo::text) <= 90000));
-- Um aviso de primeira ligacao por dono e por empresa.
CREATE UNIQUE INDEX avisos_email_ligada_conta_key ON public.avisos_email (empresa_id, conta_id)
  WHERE tipo = 'ligada';

-- Nenhum GRANT novo: o INSERT e o UPDATE de avisos_email ja existem.

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Reverter e recriar o banco de desenvolvimento.
