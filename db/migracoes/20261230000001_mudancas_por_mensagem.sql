-- migrate:up

-- Fatia 2.1c-1 (PR A): mudar por mensagem, banco e regras. So ACRESCENTA (e troca os tres CHECKs de
-- acoes_dono, mantendo os nomes, para aceitar os 7 tipos novos e os limites maiores de dados e de
-- resumo). Nao exige tabela vazia e nao converte dado. A unica coisa que pode falhar e o CHECK
-- orcamentos_valor_valido_regra_positivo, se o banco de DESENVOLVIMENTO tiver desconto pela regra com
-- valor 0 (recriar o banco; producao: a contagem e feita na implantacao).
-- Pecas:
--   1. public.mudancas_config (historico das mudancas; a funcao mudancas_config_valida confere o
--      ator, o canal e o desfazer) e public.avisos_email (fila dos avisos de dinheiro; sem auditoria);
--   2. app.donos_da_empresa() e app.empresas_para_avisos(): as duas SECURITY DEFINER que leem
--      plataforma.contas (mesmo molde de app.conta_pode_ser_dona);
--   3. acoes_dono: os tres CHECKs de tipo, dados e resumo;
--   4. orcamentos: o CHECK do desconto pela regra que zera o preco (decisao 7 da fatia 2.1c).

-- ---------------------------------------------------------------------------------------------
-- 1a. public.mudancas_config: o historico. Configuracao da empresa, sem dado de cliente: fica em
-- claro (como secretaria_config e a auditoria). O app so le e insere; nunca atualiza nem apaga.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.mudancas_config (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- 'modo_dono' (a mudanca veio de uma acao do dono) ou 'desfazer' (a mudanca que desfaz outra).
  origem text NOT NULL,
  -- A acao que gerou a mudanca (so no modo_dono).
  acao_id uuid,
  -- A mudanca que esta desfazendo (so no desfazer).
  desfaz_id uuid,
  -- A conta de quem fez a mudanca (sem FK, como acoes_dono.conta_id).
  conta_id uuid NOT NULL,
  -- Copiado na hora: o nome da pessoa muda depois, o historico nao.
  autor_nome text NOT NULL,
  tipo text NOT NULL,
  -- Os itens (antes e depois de cada campo mudado), em JSON.
  itens jsonb NOT NULL,
  -- Se algum item mexe em dinheiro (decide o aviso por e-mail).
  dinheiro boolean NOT NULL,
  -- O resumo que o dono viu, sem o fecho.
  resumo text NOT NULL,
  -- Hora do relogio do banco em milissegundos, forcada pelo gatilho mudancas_config_2_valida.
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mudancas_config_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT mudancas_config_acao_fk FOREIGN KEY (empresa_id, acao_id)
    REFERENCES public.acoes_dono (empresa_id, id),
  CONSTRAINT mudancas_config_desfaz_fk FOREIGN KEY (empresa_id, desfaz_id)
    REFERENCES public.mudancas_config (empresa_id, id),
  CONSTRAINT mudancas_config_acao_key UNIQUE (empresa_id, acao_id),
  CONSTRAINT mudancas_config_desfaz_key UNIQUE (empresa_id, desfaz_id),
  CONSTRAINT mudancas_config_origem_valida CHECK (origem IN ('modo_dono', 'desfazer')),
  CONSTRAINT mudancas_config_origem_coerente CHECK (
    (origem = 'modo_dono' AND acao_id IS NOT NULL AND desfaz_id IS NULL)
    OR (origem = 'desfazer' AND acao_id IS NULL AND desfaz_id IS NOT NULL)),
  CONSTRAINT mudancas_config_tipo_valido CHECK (tipo IN (
    'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
    'mudar_desconto', 'mudar_informacao', 'mudar_atendimento')),
  -- Lista de 1 a 20 itens. O CASE garante a ordem: jsonb_array_length dá erro em quem não é lista.
  CONSTRAINT mudancas_config_itens_forma CHECK (
    CASE WHEN jsonb_typeof(itens) = 'array' THEN jsonb_array_length(itens) BETWEEN 1 AND 20
         ELSE false END),
  CONSTRAINT mudancas_config_itens_tamanho CHECK (octet_length(itens::text) <= 90000),
  CONSTRAINT mudancas_config_autor_valido CHECK (char_length(autor_nome) BETWEEN 1 AND 200),
  CONSTRAINT mudancas_config_resumo_valido CHECK (char_length(resumo) BETWEEN 1 AND 4000)
);

CREATE INDEX mudancas_config_lista_idx ON public.mudancas_config (empresa_id, criado_em DESC, id DESC);

SELECT app.aplicar_rls_empresa('public.mudancas_config');
GRANT SELECT, INSERT ON public.mudancas_config TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 1b. public.avisos_email: a fila dos avisos de dinheiro. Gravada na mesma transacao da mudanca;
-- quem envia e a PR B. O endereco nao fica aqui: e relido no envio. Sem auditoria (a fila e tecnica;
-- o que se audita e a mudanca).
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.avisos_email (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  mudanca_id uuid NOT NULL,
  -- O dono que recebe o aviso.
  conta_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'pendente',
  tentativas smallint NOT NULL DEFAULT 0,
  proxima_em timestamptz NOT NULL DEFAULT now(),
  enviado_em timestamptz,
  -- Codigo fechado (nunca a mensagem do servidor de e-mail).
  erro text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT avisos_email_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT avisos_email_mudanca_fk FOREIGN KEY (empresa_id, mudanca_id)
    REFERENCES public.mudancas_config (empresa_id, id),
  CONSTRAINT avisos_email_mudanca_conta_key UNIQUE (empresa_id, mudanca_id, conta_id),
  CONSTRAINT avisos_email_estado_valido CHECK (estado IN ('pendente', 'enviado', 'falhou')),
  CONSTRAINT avisos_email_tentativas_validas CHECK (tentativas BETWEEN 0 AND 7),
  CONSTRAINT avisos_email_erro_valido CHECK (erro IS NULL OR erro ~ '^[a-z_]{1,40}$'),
  CONSTRAINT avisos_email_enviado_coerente CHECK ((estado = 'enviado') = (enviado_em IS NOT NULL))
);

CREATE INDEX avisos_email_pendentes_idx ON public.avisos_email (empresa_id, proxima_em)
  WHERE estado = 'pendente';

SELECT app.aplicar_rls_empresa('public.avisos_email');
GRANT SELECT, INSERT ON public.avisos_email TO zapat_app;
GRANT UPDATE (estado, tentativas, proxima_em, enviado_em, erro) ON public.avisos_email TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 1c. Gatilhos. Ordem pelo nome (o PostgreSQL dispara os BEFORE em ordem alfabetica).
-- ---------------------------------------------------------------------------------------------

-- Confere o que o app nao pode decidir sozinho (D9, D17, D18). SECURITY INVOKER; sem EXECUTE para PUBLIC nem
-- para o app (o gatilho roda com as permissoes de quem grava, como os outros gatilhos do modulo).
CREATE FUNCTION app.mudancas_config_valida() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- A conta gravada e a do ator (a pessoa que disse "sim" ou desfez).
  IF NEW.conta_id IS DISTINCT FROM nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid THEN
    RAISE EXCEPTION 'mudanca_conta_diferente_do_ator' USING ERRCODE = '42501';
  END IF;
  -- Origem e canal combinam: o modo_dono vem so do canal do Modo Dono; o desfazer, sem canal.
  IF NEW.origem = 'modo_dono'
     AND coalesce(pg_catalog.current_setting('app.canal', true), '') <> 'modo_dono' THEN
    RAISE EXCEPTION 'mudanca_canal_invalido' USING ERRCODE = '23514';
  END IF;
  IF NEW.origem = 'desfazer'
     AND nullif(pg_catalog.current_setting('app.canal', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'mudanca_canal_invalido' USING ERRCODE = '23514';
  END IF;
  -- Um desfazer desfaz so uma mudanca do Modo Dono desta empresa (nunca outro desfazer).
  IF NEW.desfaz_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.mudancas_config m
        WHERE m.empresa_id = NEW.empresa_id AND m.id = NEW.desfaz_id AND m.origem = 'modo_dono') THEN
    RAISE EXCEPTION 'desfazer_invalido' USING ERRCODE = '23514';
  END IF;
  -- A mudanca do modo_dono so existe com o "sim" da acao (D17): a acao desta empresa, ainda
  -- executando, da mesma conta e do mesmo tipo. Sem ela: mudanca_sem_acao.
  IF NEW.origem = 'modo_dono' AND NEW.acao_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.acoes_dono a
        WHERE a.empresa_id = NEW.empresa_id AND a.id = NEW.acao_id AND a.estado = 'executando'
          AND a.conta_id = NEW.conta_id AND a.tipo = NEW.tipo) THEN
    RAISE EXCEPTION 'mudanca_sem_acao' USING ERRCODE = '23514';
  END IF;
  -- A hora e a da gravacao, em milissegundos (D18): com now() uma transacao que esperou a trava
  -- sairia fora de ordem; truncada, a lista ordena pela coluna e o indice serve.
  NEW.criado_em := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.mudancas_config_valida() FROM PUBLIC;

CREATE TRIGGER mudancas_config_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.mudancas_config
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER mudancas_config_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.mudancas_config
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();
CREATE TRIGGER mudancas_config_2_valida BEFORE INSERT ON public.mudancas_config
  FOR EACH ROW EXECUTE FUNCTION app.mudancas_config_valida();
CREATE TRIGGER mudancas_config_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.mudancas_config
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

CREATE TRIGGER avisos_email_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.avisos_email
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();

-- ---------------------------------------------------------------------------------------------
-- 2. Funcoes SECURITY DEFINER (schema app, nunca plataforma). Mesmo molde de conta_pode_ser_dona:
-- dono zapat_owner, SET search_path = pg_catalog, nomes qualificados, sem SQL dinamico, sem
-- escrever, REVOKE ALL FROM PUBLIC e GRANT EXECUTE so para zapat_app.
-- ---------------------------------------------------------------------------------------------

-- Os donos ativos DESTA empresa (a do contexto). Sem contexto: zero linhas. Contexto que nao e UUID:
-- erro (app.empresa_atual falha fechado).
CREATE FUNCTION app.donos_da_empresa() RETURNS TABLE (conta_id uuid, nome text, email text)
  LANGUAGE sql SECURITY DEFINER STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT c.id, c.nome, c.email
    FROM plataforma.contas c
   WHERE c.ativo AND c.papel = 'dono' AND c.empresa_id = (SELECT app.empresa_atual())
   ORDER BY c.id
$$;
REVOKE ALL ON FUNCTION app.donos_da_empresa() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.donos_da_empresa() TO zapat_app;

-- As empresas que podem receber aviso: as que tem dono ATIVO, lido de plataforma.contas. Nao filtra
-- public.empresas.ativo (FORCE RLS impede ler essa tabela sem contexto, e plataforma.empresas nao tem
-- coluna de ativa): quem usa (PR B) confere a empresa dentro de comEmpresa. Sem contexto, devolve as
-- empresas de todos (a funcao nao le dado de empresa, so o vinculo do dono).
CREATE FUNCTION app.empresas_para_avisos() RETURNS TABLE (empresa_id uuid)
  LANGUAGE sql SECURITY DEFINER STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT DISTINCT c.empresa_id
    FROM plataforma.contas c
   WHERE c.ativo AND c.papel = 'dono' AND c.empresa_id IS NOT NULL
   ORDER BY 1
$$;
REVOKE ALL ON FUNCTION app.empresas_para_avisos() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.empresas_para_avisos() TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 3. acoes_dono: os 7 tipos novos e os limites maiores (mesmos nomes de CHECK, trocados no mesmo
-- ALTER TABLE). Nada mais muda na tabela: GRANTs, gatilhos e indices ficam.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.acoes_dono
  DROP CONSTRAINT acoes_dono_tipo_valido,
  ADD CONSTRAINT acoes_dono_tipo_valido CHECK (tipo IN (
    'bloquear', 'desbloquear', 'marcar', 'remarcar', 'cancelar', 'aprovar_orcamento',
    'recusar_orcamento', 'liberar_conversa',
    'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
    'mudar_desconto', 'mudar_informacao', 'mudar_atendimento')),
  DROP CONSTRAINT acoes_dono_dados_cifrados,
  ADD CONSTRAINT acoes_dono_dados_cifrados CHECK (
    octet_length(dados) BETWEEN 34 AND 80033 AND substring(dados FROM 1 FOR 1) = '\x01'::bytea),
  DROP CONSTRAINT acoes_dono_resumo_cifrado,
  ADD CONSTRAINT acoes_dono_resumo_cifrado CHECK (
    octet_length(resumo) BETWEEN 34 AND 12033 AND substring(resumo FROM 1 FOR 1) = '\x01'::bytea);

-- ---------------------------------------------------------------------------------------------
-- 4. Orcamento de desconto pela regra que zera o preco (decisao 7). O nome vem depois de
-- orcamentos_valor_valido e de orcamentos_valor_valido_aprovado_positivo na ordem alfabetica: os
-- CHECKs antigos continuam respondendo primeiro.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.orcamentos ADD CONSTRAINT orcamentos_valor_valido_regra_positivo
  CHECK (NOT (origem = 'desconto' AND aprovado_por IS NULL AND valor_centavos IS NOT NULL)
         OR valor_centavos > 0);

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Reverter e recriar o banco de
-- desenvolvimento.
