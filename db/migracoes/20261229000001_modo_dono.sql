-- migrate:up

-- Fatia 2.1b (PR A): o Modo Dono por texto, banco e regras. So ACRESCENTA: nao exige tabela vazia,
-- nao converte dado e o codigo anterior continua funcionando com ela (a unica coisa que pode falhar
-- e o CHECK do R$ 0, se o banco de DESENVOLVIMENTO tiver orcamento aprovado com valor 0: recriar o
-- banco; producao ainda nao tem orcamento).
-- Pecas:
--   1. public.auditoria.canal e a troca do corpo de app.auditar() (mesma assinatura, mesmo invoker);
--   2. as funcoes novas: app.modo_dono_ator_pessoa (trigger) e as duas SECURITY DEFINER do schema
--      app que leem plataforma.contas (nada novo em plataforma);
--   3. as 7 tabelas novas: telefones_dono, conversas_dono, mensagens_dono, historico_dono,
--      chamadas_dono, referencias_dono e acoes_dono (todas com RLS, FK composta, ator obrigatorio,
--      recusa dos atores de sistema e GRANT por tabela, nunca DELETE);
--   4. o CHECK do orcamento aprovado com valor maior que zero (D7).
-- Todo dado pessoal (telefone, texto de mensagem, blocos do historico, dados e resumo da acao) fica
-- em bytea CIFRADO pela aplicacao (padrao da 1.3c: byte 0 = 0x01, 33 bytes de sobrecarga, fator 3
-- por caractere); o banco so confere o formato.
-- Os atores de sistema '00000000-0000-4000-8000-000000000001' (link) e '...0002' (secretaria)
-- aparecem como literais em app.modo_dono_ator_pessoa (src/dominio/atores.ts); o teste confere que
-- os dois combinam.

-- ---------------------------------------------------------------------------------------------
-- 1. public.auditoria.canal e app.auditar()
-- ---------------------------------------------------------------------------------------------

-- NULL e o de sempre (painel, link, secretaria). 'modo_dono' = a mudanca veio do Modo Dono. O app
-- continua so com SELECT e INSERT na tabela (o GRANT de tabela cobre a coluna nova).
ALTER TABLE public.auditoria ADD COLUMN canal text;
ALTER TABLE public.auditoria ADD CONSTRAINT auditoria_canal_valido
  CHECK (canal IS NULL OR canal = 'modo_dono');

-- Mesma assinatura, mesmo SECURITY INVOKER e mesmo search_path: CREATE OR REPLACE mantem o dono e a
-- ACL (sem EXECUTE para PUBLIC). Grava tambem app.canal (definido por comEmpresa so quando ha canal
-- no contexto). Valor fora da lista: o CHECK recusa e a mudanca inteira falha (fecha).
CREATE OR REPLACE FUNCTION app.auditar() RETURNS trigger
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

  INSERT INTO public.auditoria (empresa_id, ator_id, tabela, registro_id, acao, antes, depois, canal)
  VALUES (
    (v_ref ->> v_coluna)::uuid,
    nullif(current_setting('app.ator_id', true), '')::uuid,
    TG_TABLE_NAME,
    (v_ref ->> 'id')::uuid,
    v_acao, v_antes, v_depois,
    nullif(current_setting('app.canal', true), ''));
  RETURN NULL;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Funcoes novas
-- ---------------------------------------------------------------------------------------------

-- O Modo Dono e de pessoas (R16, R19): o link publico e a secretaria nunca gravam nas tabelas dele.
-- Mesmo molde de app.financeiro_ator_pessoa. Vale para as 7 tabelas.
CREATE FUNCTION app.modo_dono_ator_pessoa() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid IN (
       '00000000-0000-4000-8000-000000000001'::uuid,
       '00000000-0000-4000-8000-000000000002'::uuid) THEN
    RAISE EXCEPTION 'ator_de_sistema_no_modo_dono' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.modo_dono_ator_pessoa() FROM PUBLIC;

-- A conta e uma conta ATIVA, de papel 'dono', DESTA empresa? So le plataforma.contas (que o app
-- nao le), sem SQL dinamico e sem escrever nada. Regras das funcoes DEFINER (docs/banco.md): dono
-- zapat_owner, SET search_path = pg_catalog, nomes qualificados, REVOKE ALL FROM PUBLIC. Mora no
-- schema app (e nao em plataforma) para nao mudar a lista fechada de funcoes de plataforma (C2c e
-- C2d). O app recebe EXECUTE: o gatilho que chama estas funcoes roda como o app (SECURITY INVOKER),
-- e a leitura do telefone (perfilDoRemetente) reconfere a conta a cada mensagem.
CREATE FUNCTION app.conta_pode_ser_dona(p_conta uuid, p_empresa uuid) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT p_conta IS NOT NULL AND p_empresa IS NOT NULL AND EXISTS (
    SELECT 1 FROM plataforma.contas c
     WHERE c.id = p_conta AND c.ativo AND c.papel = 'dono' AND c.empresa_id = p_empresa)
$$;
REVOKE ALL ON FUNCTION app.conta_pode_ser_dona(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.conta_pode_ser_dona(uuid, uuid) TO zapat_app;

-- Quem pode ter uma conversa do Modo Dono: o dono ativo da empresa, em qualquer canal; o
-- administrador Axiordos ativo SO no simulador; funcionario nunca.
CREATE FUNCTION app.conta_pode_modo_dono(p_conta uuid, p_empresa uuid, p_canal text) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT p_conta IS NOT NULL AND p_empresa IS NOT NULL AND EXISTS (
    SELECT 1 FROM plataforma.contas c
     WHERE c.id = p_conta AND c.ativo
       AND ((c.papel = 'dono' AND c.empresa_id = p_empresa AND p_canal IN ('simulador', 'whatsapp'))
            OR (c.papel = 'admin_axiordos' AND p_canal = 'simulador')))
$$;
REVOKE ALL ON FUNCTION app.conta_pode_modo_dono(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.conta_pode_modo_dono(uuid, uuid, text) TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 3a. public.telefones_dono (R16, D3): ate 2 telefones pessoais por empresa, so de contas 'dono'
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.telefones_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- Sem FK para plataforma.contas (como auditoria.ator_id); a validade e conferida por gatilho e a
  -- cada leitura (app.conta_pode_ser_dona).
  conta_id uuid NOT NULL,
  posicao smallint NOT NULL,
  -- E.164 cifrado (telefones_dono.telefone) e o indice cego (o mesmo HMAC de clientes).
  telefone bytea NOT NULL,
  telefone_indice bytea NOT NULL,
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  desligado_em timestamptz,
  CONSTRAINT telefones_dono_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT telefones_dono_posicao_valida CHECK (posicao IN (1, 2)),
  CONSTRAINT telefones_dono_telefone_cifrado CHECK (
    octet_length(telefone) BETWEEN 34 AND 81 AND substring(telefone FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT telefones_dono_indice_32 CHECK (octet_length(telefone_indice) = 32),
  CONSTRAINT telefones_dono_desligado_coerente CHECK (ativo = (desligado_em IS NULL))
);

-- Ate 2 ativos por empresa (posicoes 1 e 2) e o mesmo telefone ativo so uma vez.
CREATE UNIQUE INDEX telefones_dono_posicao_ativa_idx ON public.telefones_dono (empresa_id, posicao)
  WHERE ativo;
CREATE UNIQUE INDEX telefones_dono_indice_ativo_idx
  ON public.telefones_dono (empresa_id, telefone_indice) WHERE ativo;
CREATE INDEX telefones_dono_conta_idx ON public.telefones_dono (empresa_id, conta_id);

SELECT app.aplicar_rls_empresa('public.telefones_dono');
-- So SELECT nesta fatia (pergunta 2): os testes gravam como dono do banco, com o contexto da
-- empresa. Na 1.4, a tela com codigo de 6 digitos ganha INSERT e UPDATE (ativo, desligado_em).
GRANT SELECT ON public.telefones_dono TO zapat_app;

-- So conta ativa de papel 'dono' DESTA empresa cadastra (vale tambem para o dono do banco). Desligar
-- (ativo: true para false) sempre pode, mesmo que a conta tenha sido desativada depois.
CREATE FUNCTION app.telefones_dono_so_de_dono() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NOT NEW.ativo THEN
    RETURN NEW;
  END IF;
  IF NOT app.conta_pode_ser_dona(NEW.conta_id, NEW.empresa_id) THEN
    RAISE EXCEPTION 'telefone_so_de_dono' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.telefones_dono_so_de_dono() FROM PUBLIC;

-- So `ativo` vai de verdadeiro para falso, uma vez; o resto da linha e imutavel.
CREATE FUNCTION app.telefones_dono_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NOT OLD.ativo THEN
    RAISE EXCEPTION 'telefone_desligado_nao_volta' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'ativo' - 'desligado_em')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'ativo' - 'desligado_em') THEN
    RAISE EXCEPTION 'telefone_imutavel' USING ERRCODE = '23514';
  END IF;
  IF NOT NEW.ativo THEN
    NEW.desligado_em := coalesce(NEW.desligado_em, pg_catalog.clock_timestamp());
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.telefones_dono_transicao() FROM PUBLIC;

CREATE TRIGGER telefones_dono_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.telefones_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER telefones_dono_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.telefones_dono
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();
CREATE TRIGGER telefones_dono_2_so_de_dono BEFORE INSERT OR UPDATE ON public.telefones_dono
  FOR EACH ROW EXECUTE FUNCTION app.telefones_dono_so_de_dono();
CREATE TRIGGER telefones_dono_3_transicao BEFORE UPDATE ON public.telefones_dono
  FOR EACH ROW EXECUTE FUNCTION app.telefones_dono_transicao();
-- Autorizar e desligar um telefone e acao do dono: fica na auditoria (o telefone vai cifrado).
CREATE TRIGGER telefones_dono_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.telefones_dono
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- 3b. public.conversas_dono: a janela de 24 horas de UMA pessoa com o Modo Dono num canal
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.conversas_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- A pessoa: a conta do dono (ou do administrador atuando, so no simulador). Sem FK (como
  -- auditoria.ator_id); o gatilho confere a conta na abertura.
  conta_id uuid NOT NULL,
  canal text NOT NULL,
  -- Indice cego do telefone pessoal: nulo no simulador (a sessao do painel faz o papel dele).
  telefone_indice bytea,
  aberta_em timestamptz NOT NULL DEFAULT now(),
  janela_fim timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  modelo_atual text NOT NULL,
  subiu_em timestamptz,
  motivo_subida text,
  recusas_seguidas integer NOT NULL DEFAULT 0,
  trocas_sem_resolver integer NOT NULL DEFAULT 0,
  mensagens_dono integer NOT NULL DEFAULT 0,
  -- Custo em nano-dolar e em microcentavo de real, sempre inteiros (R13).
  custo_nano_usd bigint NOT NULL DEFAULT 0,
  custo_microcentavos bigint NOT NULL DEFAULT 0,
  alerta_custo_em timestamptz,
  teto_em timestamptz,
  -- Texto da parte da empresa no prompt, CONGELADO na abertura (o historico so cresce).
  contexto_empresa text NOT NULL,
  versao_prompt text NOT NULL,
  -- A "vez" do turno (arrendamento de 3 minutos).
  turno_id uuid,
  turno_desde timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversas_dono_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT conversas_dono_canal_valido CHECK (canal IN ('simulador', 'whatsapp')),
  CONSTRAINT conversas_dono_telefone_do_canal CHECK (
    (canal = 'simulador' AND telefone_indice IS NULL)
    OR (canal = 'whatsapp' AND telefone_indice IS NOT NULL AND octet_length(telefone_indice) = 32)),
  CONSTRAINT conversas_dono_janela_24h CHECK (janela_fim = aberta_em + interval '24 hours'),
  CONSTRAINT conversas_dono_modelo_valido CHECK (char_length(modelo_atual) BETWEEN 1 AND 100),
  CONSTRAINT conversas_dono_motivo_subida_valido CHECK (motivo_subida IS NULL OR motivo_subida IN (
    'recusas_seguidas', 'ferramenta_repetida', 'trocas_sem_resolver', 'cliente_repetiu',
    'cliente_irritado', 'pedir_reforco', 'erro_modelo')),
  CONSTRAINT conversas_dono_subida_completa CHECK ((subiu_em IS NULL) = (motivo_subida IS NULL)),
  CONSTRAINT conversas_dono_contadores_validos CHECK (
    recusas_seguidas >= 0 AND trocas_sem_resolver >= 0 AND mensagens_dono >= 0),
  CONSTRAINT conversas_dono_custos_validos CHECK (custo_nano_usd >= 0 AND custo_microcentavos >= 0),
  CONSTRAINT conversas_dono_contexto_tamanho CHECK (char_length(contexto_empresa) BETWEEN 1 AND 12000),
  CONSTRAINT conversas_dono_versao_prompt_valida CHECK (char_length(versao_prompt) BETWEEN 1 AND 100),
  CONSTRAINT conversas_dono_turno_completo CHECK ((turno_id IS NULL) = (turno_desde IS NULL))
);

CREATE INDEX conversas_dono_pessoa_idx
  ON public.conversas_dono (empresa_id, conta_id, canal, janela_fim DESC);
CREATE INDEX conversas_dono_telefone_idx
  ON public.conversas_dono (empresa_id, telefone_indice, janela_fim DESC)
  WHERE telefone_indice IS NOT NULL;

SELECT app.aplicar_rls_empresa('public.conversas_dono');
GRANT SELECT, INSERT ON public.conversas_dono TO zapat_app;
GRANT UPDATE (modelo_atual, subiu_em, motivo_subida, recusas_seguidas, trocas_sem_resolver,
              mensagens_dono, custo_nano_usd, custo_microcentavos, alerta_custo_em, teto_em,
              turno_id, turno_desde)
  ON public.conversas_dono TO zapat_app;

-- Dono ativo da empresa em qualquer canal; administrador ativo so no simulador; funcionario nunca.
CREATE FUNCTION app.conversas_dono_so_do_dono() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NOT app.conta_pode_modo_dono(NEW.conta_id, NEW.empresa_id, NEW.canal) THEN
    RAISE EXCEPTION 'modo_dono_so_do_dono' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.conversas_dono_so_do_dono() FROM PUBLIC;

-- O modelo sobe uma vez e nao desce; custo e mensagens so crescem; o alerta e o teto nao se
-- desfazem; a empresa, a pessoa, o canal, o telefone, a janela e o contexto sao imutaveis.
CREATE FUNCTION app.conversas_dono_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.empresa_id IS DISTINCT FROM OLD.empresa_id OR NEW.conta_id IS DISTINCT FROM OLD.conta_id
     OR NEW.canal IS DISTINCT FROM OLD.canal
     OR NEW.telefone_indice IS DISTINCT FROM OLD.telefone_indice
     OR NEW.aberta_em IS DISTINCT FROM OLD.aberta_em
     OR NEW.janela_fim IS DISTINCT FROM OLD.janela_fim
     OR NEW.contexto_empresa IS DISTINCT FROM OLD.contexto_empresa
     OR NEW.versao_prompt IS DISTINCT FROM OLD.versao_prompt THEN
    RAISE EXCEPTION 'conversa_dono_imutavel' USING ERRCODE = '23514';
  END IF;
  IF NEW.modelo_atual <> OLD.modelo_atual AND (OLD.subiu_em IS NOT NULL OR NEW.subiu_em IS NULL) THEN
    RAISE EXCEPTION 'modelo_so_sobe_uma_vez' USING ERRCODE = '23514';
  END IF;
  IF OLD.subiu_em IS NOT NULL AND (
       NEW.subiu_em IS DISTINCT FROM OLD.subiu_em
       OR NEW.motivo_subida IS DISTINCT FROM OLD.motivo_subida) THEN
    RAISE EXCEPTION 'subida_so_uma_vez' USING ERRCODE = '23514';
  END IF;
  IF OLD.subiu_em IS NULL AND NEW.subiu_em IS NOT NULL AND NEW.modelo_atual = OLD.modelo_atual THEN
    RAISE EXCEPTION 'subida_sem_troca_de_modelo' USING ERRCODE = '23514';
  END IF;
  IF NEW.custo_nano_usd < OLD.custo_nano_usd OR NEW.custo_microcentavos < OLD.custo_microcentavos THEN
    RAISE EXCEPTION 'custo_so_cresce' USING ERRCODE = '23514';
  END IF;
  IF NEW.mensagens_dono < OLD.mensagens_dono THEN
    RAISE EXCEPTION 'mensagens_so_crescem' USING ERRCODE = '23514';
  END IF;
  IF OLD.alerta_custo_em IS NOT NULL AND NEW.alerta_custo_em IS DISTINCT FROM OLD.alerta_custo_em THEN
    RAISE EXCEPTION 'alerta_so_uma_vez' USING ERRCODE = '23514';
  END IF;
  IF OLD.teto_em IS NOT NULL AND NEW.teto_em IS DISTINCT FROM OLD.teto_em THEN
    RAISE EXCEPTION 'teto_so_uma_vez' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.conversas_dono_transicao() FROM PUBLIC;

-- Sem auditar (volume alto): o que importa vai para chamadas_dono e acoes_dono.
CREATE TRIGGER conversas_dono_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.conversas_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER conversas_dono_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.conversas_dono
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();
CREATE TRIGGER conversas_dono_2_so_do_dono BEFORE INSERT ON public.conversas_dono
  FOR EACH ROW EXECUTE FUNCTION app.conversas_dono_so_do_dono();
CREATE TRIGGER conversas_dono_3_transicao BEFORE UPDATE ON public.conversas_dono
  FOR EACH ROW EXECUTE FUNCTION app.conversas_dono_transicao();
CREATE TRIGGER conversas_dono_4_atualizado_em BEFORE UPDATE ON public.conversas_dono
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();

-- ---------------------------------------------------------------------------------------------
-- 3c. public.mensagens_dono (o que foi DITO) e public.historico_dono (o que vai para a API)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.mensagens_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_dono_id uuid NOT NULL,
  seq integer NOT NULL,
  autor text NOT NULL,
  -- Ate 4.000 caracteres (3 bytes por caractere no pior caso): 33 + 3 * 4000.
  texto bytea NOT NULL,
  -- Id da mensagem na Meta (1.4): UNIQUE por empresa, base da R6.
  id_externo text,
  -- Mensagem do dono ja tratada por um turno.
  processada_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mensagens_dono_conversa_fk FOREIGN KEY (empresa_id, conversa_dono_id)
    REFERENCES public.conversas_dono (empresa_id, id),
  CONSTRAINT mensagens_dono_seq_key UNIQUE (empresa_id, conversa_dono_id, seq),
  CONSTRAINT mensagens_dono_id_externo_key UNIQUE (empresa_id, id_externo),
  CONSTRAINT mensagens_dono_seq_valida CHECK (seq >= 1),
  CONSTRAINT mensagens_dono_autor_valido CHECK (autor IN ('dono', 'secretaria')),
  CONSTRAINT mensagens_dono_texto_cifrado CHECK (
    octet_length(texto) BETWEEN 34 AND 12033 AND substring(texto FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT mensagens_dono_id_externo_valido CHECK (
    id_externo IS NULL OR char_length(id_externo) BETWEEN 1 AND 200),
  CONSTRAINT mensagens_dono_processada_so_do_dono CHECK (autor = 'dono' OR processada_em IS NULL)
);

CREATE INDEX mensagens_dono_pendentes_idx
  ON public.mensagens_dono (empresa_id, conversa_dono_id, seq)
  WHERE autor = 'dono' AND processada_em IS NULL;
CREATE INDEX mensagens_dono_dia_idx ON public.mensagens_dono (empresa_id, criado_em)
  WHERE autor = 'dono';

SELECT app.aplicar_rls_empresa('public.mensagens_dono');
GRANT SELECT, INSERT ON public.mensagens_dono TO zapat_app;
GRANT UPDATE (processada_em) ON public.mensagens_dono TO zapat_app;

-- A mensagem nasce nao tratada; so se marca como tratada, uma vez.
CREATE FUNCTION app.mensagens_dono_valida() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.processada_em IS NOT NULL THEN
      RAISE EXCEPTION 'mensagem_nasce_nao_tratada' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.processada_em IS NOT NULL THEN
    RAISE EXCEPTION 'mensagem_ja_tratada' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.mensagens_dono_valida() FROM PUBLIC;

CREATE TRIGGER mensagens_dono_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.mensagens_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER mensagens_dono_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.mensagens_dono
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();
CREATE TRIGGER mensagens_dono_2_valida BEFORE INSERT OR UPDATE ON public.mensagens_dono
  FOR EACH ROW EXECUTE FUNCTION app.mensagens_dono_valida();

CREATE TABLE public.historico_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_dono_id uuid NOT NULL,
  seq integer NOT NULL,
  papel text NOT NULL,
  -- O JSON dos blocos de conteudo, exatamente o que vai para a API, cifrado; ate 256 KB.
  blocos bytea NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT historico_dono_conversa_fk FOREIGN KEY (empresa_id, conversa_dono_id)
    REFERENCES public.conversas_dono (empresa_id, id),
  CONSTRAINT historico_dono_seq_key UNIQUE (empresa_id, conversa_dono_id, seq),
  CONSTRAINT historico_dono_seq_valida CHECK (seq >= 1),
  CONSTRAINT historico_dono_papel_valido CHECK (papel IN ('user', 'assistant', 'system')),
  CONSTRAINT historico_dono_blocos_cifrados CHECK (
    octet_length(blocos) BETWEEN 34 AND 262144 AND substring(blocos FROM 1 FOR 1) = '\x01'::bytea)
);

SELECT app.aplicar_rls_empresa('public.historico_dono');
-- So cresce: nada se altera nem se apaga.
GRANT SELECT, INSERT ON public.historico_dono TO zapat_app;

CREATE TRIGGER historico_dono_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.historico_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER historico_dono_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.historico_dono
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();

-- ---------------------------------------------------------------------------------------------
-- 3d. public.chamadas_dono (M9): uma linha por chamada ao modelo, sem texto de conversa
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.chamadas_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_dono_id uuid NOT NULL,
  turno_id uuid NOT NULL,
  modelo text NOT NULL,
  esforco text NOT NULL,
  motivo text NOT NULL,
  motivo_subida text,
  tokens_entrada integer NOT NULL,
  tokens_saida integer NOT NULL,
  tokens_cache_leitura integer NOT NULL,
  tokens_cache_escrita_5m integer NOT NULL,
  tokens_cache_escrita_1h integer NOT NULL,
  custo_nano_usd bigint NOT NULL,
  cambio_centavos_por_dolar integer NOT NULL,
  custo_microcentavos bigint NOT NULL,
  stop_reason text,
  -- Codigo fixo, nunca mensagem.
  erro text,
  duracao_ms integer NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chamadas_dono_conversa_fk FOREIGN KEY (empresa_id, conversa_dono_id)
    REFERENCES public.conversas_dono (empresa_id, id),
  CONSTRAINT chamadas_dono_modelo_valido CHECK (char_length(modelo) BETWEEN 1 AND 100),
  CONSTRAINT chamadas_dono_esforco_valido CHECK (esforco IN ('low', 'medium', 'high')),
  CONSTRAINT chamadas_dono_motivo_valido CHECK (motivo IN ('padrao', 'reforco', 'erro_haiku')),
  CONSTRAINT chamadas_dono_motivo_subida_valido CHECK (motivo_subida IS NULL OR motivo_subida IN (
    'recusas_seguidas', 'ferramenta_repetida', 'trocas_sem_resolver', 'cliente_repetiu',
    'cliente_irritado', 'pedir_reforco', 'erro_modelo')),
  CONSTRAINT chamadas_dono_tokens_validos CHECK (
    tokens_entrada >= 0 AND tokens_saida >= 0 AND tokens_cache_leitura >= 0
    AND tokens_cache_escrita_5m >= 0 AND tokens_cache_escrita_1h >= 0),
  CONSTRAINT chamadas_dono_cambio_valido CHECK (cambio_centavos_por_dolar > 0),
  CONSTRAINT chamadas_dono_custo_valido CHECK (custo_nano_usd >= 0 AND custo_microcentavos >= 0),
  -- R13: microcentavos = teto(nano-dolar * cambio / 1000), tudo inteiro; arredonda para cima.
  CONSTRAINT chamadas_dono_custo_coerente CHECK (
    custo_microcentavos = (custo_nano_usd * cambio_centavos_por_dolar + 999) / 1000),
  CONSTRAINT chamadas_dono_stop_valido CHECK (stop_reason IS NULL OR char_length(stop_reason) BETWEEN 1 AND 40),
  CONSTRAINT chamadas_dono_erro_valido CHECK (erro IS NULL OR erro ~ '^[a-z_]{1,40}$'),
  CONSTRAINT chamadas_dono_duracao_valida CHECK (duracao_ms >= 0)
);

CREATE INDEX chamadas_dono_conversa_idx
  ON public.chamadas_dono (empresa_id, conversa_dono_id, criado_em);

SELECT app.aplicar_rls_empresa('public.chamadas_dono');
-- Custo registrado nao se edita (mesmo espirito da R14).
GRANT SELECT, INSERT ON public.chamadas_dono TO zapat_app;

CREATE TRIGGER chamadas_dono_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.chamadas_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER chamadas_dono_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.chamadas_dono
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();

-- ---------------------------------------------------------------------------------------------
-- 3e. public.referencias_dono: os codigos curtos (P, S, A, B, O, C) de uma conversa do dono
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.referencias_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_dono_id uuid NOT NULL,
  codigo text NOT NULL,
  tipo text NOT NULL,
  -- Sem FK: aponta para tabelas diferentes e o bloqueio pode ter sido apagado. A execucao sempre
  -- RELE o alvo pela RLS da empresa. Nada pessoal: so ids.
  alvo_id uuid NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT referencias_dono_conversa_fk FOREIGN KEY (empresa_id, conversa_dono_id)
    REFERENCES public.conversas_dono (empresa_id, id),
  CONSTRAINT referencias_dono_codigo_key UNIQUE (empresa_id, conversa_dono_id, codigo),
  CONSTRAINT referencias_dono_alvo_key UNIQUE (empresa_id, conversa_dono_id, tipo, alvo_id),
  CONSTRAINT referencias_dono_codigo_valido CHECK (codigo ~ '^[PSABOC][1-9][0-9]{0,2}$'),
  CONSTRAINT referencias_dono_tipo_valido CHECK (
    tipo IN ('profissional', 'servico', 'agendamento', 'bloqueio', 'orcamento', 'conversa')),
  -- A letra vem do tipo.
  CONSTRAINT referencias_dono_letra_do_tipo CHECK (
    left(codigo, 1) = CASE tipo
      WHEN 'profissional' THEN 'P' WHEN 'servico' THEN 'S' WHEN 'agendamento' THEN 'A'
      WHEN 'bloqueio' THEN 'B' WHEN 'orcamento' THEN 'O' WHEN 'conversa' THEN 'C' END)
);

SELECT app.aplicar_rls_empresa('public.referencias_dono');
GRANT SELECT, INSERT ON public.referencias_dono TO zapat_app;

CREATE TRIGGER referencias_dono_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.referencias_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER referencias_dono_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.referencias_dono
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();

-- ---------------------------------------------------------------------------------------------
-- 3f. public.acoes_dono: o pedido esperando o "sim" (R17)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.acoes_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_dono_id uuid NOT NULL,
  conta_id uuid NOT NULL,
  tipo text NOT NULL,
  -- O JSON normalizado (ids, instantes, nome do cliente, titulo, valor, validade, motivo) e o texto
  -- EXATO mostrado ao dono, cifrados (acoes_dono.dados e acoes_dono.resumo).
  dados bytea NOT NULL,
  resumo bytea NOT NULL,
  -- O seq da mensagem da secretaria que leva o resumo (reservado na preparacao).
  seq_resumo integer NOT NULL,
  estado text NOT NULL DEFAULT 'aberta',
  -- Codigo fechado do que aconteceu: 'ok' ou o motivo da recusa.
  resultado text,
  -- O que foi criado ou mudado.
  alvo_id uuid,
  criada_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  resolvida_em timestamptz,
  CONSTRAINT acoes_dono_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT acoes_dono_conversa_fk FOREIGN KEY (empresa_id, conversa_dono_id)
    REFERENCES public.conversas_dono (empresa_id, id),
  CONSTRAINT acoes_dono_tipo_valido CHECK (tipo IN (
    'bloquear', 'desbloquear', 'marcar', 'remarcar', 'cancelar', 'aprovar_orcamento',
    'recusar_orcamento', 'liberar_conversa')),
  CONSTRAINT acoes_dono_estado_valido CHECK (estado IN (
    'aberta', 'executando', 'confirmada', 'falhou', 'descartada', 'vencida', 'interrompida')),
  CONSTRAINT acoes_dono_dados_cifrados CHECK (
    octet_length(dados) BETWEEN 34 AND 6033 AND substring(dados FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT acoes_dono_resumo_cifrado CHECK (
    octet_length(resumo) BETWEEN 34 AND 4533 AND substring(resumo FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT acoes_dono_seq_valida CHECK (seq_resumo >= 1),
  CONSTRAINT acoes_dono_resultado_valido CHECK (resultado IS NULL OR resultado ~ '^[a-z_]{1,40}$'),
  CONSTRAINT acoes_dono_validade_15min CHECK (expira_em = criada_em + interval '15 minutes'),
  CONSTRAINT acoes_dono_resolvida_so_no_fim CHECK (
    (estado IN ('aberta', 'executando')) = (resolvida_em IS NULL)),
  CONSTRAINT acoes_dono_resultado_so_no_fim CHECK (
    estado NOT IN ('aberta', 'executando') OR resultado IS NULL),
  CONSTRAINT acoes_dono_alvo_so_confirmada CHECK (alvo_id IS NULL OR estado = 'confirmada')
);

-- Uma aberta (ou executando) por conversa: a nova descarta a anterior na mesma transacao.
CREATE UNIQUE INDEX acoes_dono_uma_ativa_idx ON public.acoes_dono (empresa_id, conversa_dono_id)
  WHERE estado IN ('aberta', 'executando');
CREATE INDEX acoes_dono_conversa_idx ON public.acoes_dono (empresa_id, conversa_dono_id, criada_em);

SELECT app.aplicar_rls_empresa('public.acoes_dono');
GRANT SELECT, INSERT ON public.acoes_dono TO zapat_app;
GRANT UPDATE (estado, resultado, alvo_id, resolvida_em) ON public.acoes_dono TO zapat_app;

-- aberta vai para executando, descartada ou vencida; executando vai para confirmada, falhou ou
-- interrompida; estado final nao muda. Executar depois de expira_em (relogio do banco) e recusado
-- (acao_vencida); 'vencida' so depois do prazo (acao_ainda_valida). So o estado, o resultado, o
-- alvo e a hora da resolucao mudam: o resto (tipo, dados, resumo, seq, conta e conversa) e
-- imutavel, ate para o dono do banco.
CREATE FUNCTION app.acoes_dono_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - 'estado' - 'resultado' - 'alvo_id' - 'resolvida_em')
     IS DISTINCT FROM
     (pg_catalog.to_jsonb(OLD) - 'estado' - 'resultado' - 'alvo_id' - 'resolvida_em') THEN
    RAISE EXCEPTION 'acao_imutavel' USING ERRCODE = '23514';
  END IF;
  IF OLD.estado NOT IN ('aberta', 'executando') THEN
    RAISE EXCEPTION 'acao_ja_resolvida' USING ERRCODE = '23514';
  END IF;
  IF NOT (
       (OLD.estado = 'aberta' AND NEW.estado IN ('executando', 'descartada', 'vencida'))
       OR (OLD.estado = 'executando' AND NEW.estado IN ('confirmada', 'falhou', 'interrompida'))) THEN
    RAISE EXCEPTION 'acao_transicao_invalida' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado = 'executando' AND OLD.expira_em <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'acao_vencida' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado = 'vencida' AND OLD.expira_em > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'acao_ainda_valida' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado NOT IN ('aberta', 'executando') THEN
    NEW.resolvida_em := coalesce(NEW.resolvida_em, pg_catalog.clock_timestamp());
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.acoes_dono_transicao() FROM PUBLIC;

CREATE TRIGGER acoes_dono_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.acoes_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER acoes_dono_1_ator_pessoa BEFORE INSERT OR UPDATE ON public.acoes_dono
  FOR EACH ROW EXECUTE FUNCTION app.modo_dono_ator_pessoa();
CREATE TRIGGER acoes_dono_2_transicao BEFORE UPDATE ON public.acoes_dono
  FOR EACH ROW EXECUTE FUNCTION app.acoes_dono_transicao();

-- Uma acao nasce 'aberta', sem resultado, sem alvo e sem hora de resolucao (recusado com 23514:
-- 'acao_nova_invalida'). O prazo e do relogio do banco: criada_em e expira_em do INSERT sao
-- ignorados e forcados para now() e now() + 15 minutos, entao o app nao ganha prazo maior nem
-- cria acao ja vencida. O CHECK acoes_dono_validade_15min continua como segunda barreira.
CREATE FUNCTION app.acoes_dono_nova() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.estado IS DISTINCT FROM 'aberta' OR NEW.resultado IS NOT NULL
     OR NEW.alvo_id IS NOT NULL OR NEW.resolvida_em IS NOT NULL THEN
    RAISE EXCEPTION 'acao_nova_invalida' USING ERRCODE = '23514';
  END IF;
  NEW.criada_em := pg_catalog.now();
  NEW.expira_em := pg_catalog.now() + interval '15 minutes';
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.acoes_dono_nova() FROM PUBLIC;
CREATE TRIGGER acoes_dono_2_nova BEFORE INSERT ON public.acoes_dono
  FOR EACH ROW EXECUTE FUNCTION app.acoes_dono_nova();
-- "O dono pediu, viu este resumo e disse sim" fica na auditoria (dados e resumo vao cifrados).
CREATE TRIGGER acoes_dono_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.acoes_dono
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- 4. Orcamento de R$ 0 (D7): aprovado por uma pessoa so com valor maior que zero
-- ---------------------------------------------------------------------------------------------

-- Vale para o painel e para o Modo Dono (os dois aprovam com aprovado_por). O desconto pela regra
-- (sem aprovado_por) continua podendo dar R$ 0 com desconto de 100 % (pergunta 11, rever na 2.1c).
-- Comparacao de coluna anulavel com IS NOT NULL explicito (docs/banco.md).
-- O nome comeca por orcamentos_valor_valido para ordenar depois de orcamentos_valor_valido: o
-- PostgreSQL confere os CHECKs em ordem alfabetica, e um valor negativo continua sendo recusado
-- pelo CHECK antigo (teste OA5 de orcamentos-banco.test.ts sem alteracao).
ALTER TABLE public.orcamentos ADD CONSTRAINT orcamentos_valor_valido_aprovado_positivo
  CHECK (aprovado_por IS NULL OR (valor_centavos IS NOT NULL AND valor_centavos > 0));

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. So acrescenta (alem de trocar o
-- corpo de app.auditar(), que continua gravando NULL em canal sem contexto): reverter e recriar o
-- banco de desenvolvimento.
