-- migrate:up

-- Fatia 1.5a (PR A): a secretaria que conversa, testada pelo simulador. So ACRESCENTA: nao exige
-- tabela vazia, nao converte dado e o codigo anterior continua funcionando com ela.
-- Pecas:
--   1. empresas.cota_conversas_mes (cota do plano, R11; sem GRANT UPDATE ao app);
--   2. agendamentos: origem 'secretaria' e o trigger do ator de sistema da secretaria;
--   3. as 7 tabelas novas: secretaria_config, conversas, mensagens, historico_modelo,
--      propostas_agendamento, chamadas_modelo e avisos_dono (todas com RLS, FK composta, ator
--      obrigatorio e GRANT por tabela, nunca DELETE);
--   4. as funcoes de trigger novas (todas SECURITY INVOKER, search_path = pg_catalog, sem EXECUTE
--      para PUBLIC nem para o app).
-- Todo dado pessoal (telefone, texto de mensagem, blocos do historico, nome do cliente e resumo do
-- aviso) fica em bytea CIFRADO pela aplicacao (padrao da 1.3c: byte 0 = 0x01, 33 bytes de
-- sobrecarga, fator 3 por caractere); o banco so confere o formato.
-- O ator '00000000-0000-4000-8000-000000000002' (src/dominio/atores.ts, ATOR_SECRETARIA) NAO e
-- conta: nao existe em plataforma.contas, nao loga, nao tem senha. O mesmo literal aparece nas
-- funcoes abaixo (o teste S3 confere que os dois combinam).

-- ---------------------------------------------------------------------------------------------
-- 1. Cota do plano (R11)
-- ---------------------------------------------------------------------------------------------

-- NULL = sem cota definida (sem avisos). Sem GRANT UPDATE: quem define e a Axiordos (a tela fica
-- para a 1.6, com os planos). Nos testes, o dono do banco define.
ALTER TABLE public.empresas ADD COLUMN cota_conversas_mes integer;
ALTER TABLE public.empresas ADD CONSTRAINT empresas_cota_conversas_valida
  CHECK (cota_conversas_mes IS NULL OR cota_conversas_mes > 0);

-- ---------------------------------------------------------------------------------------------
-- 2. public.agendamentos: origem 'secretaria' e o ator da secretaria
-- ---------------------------------------------------------------------------------------------

-- A origem e QUEM marcou (a secretaria), nao o canal: o mesmo valor vale para simulador e WhatsApp.
ALTER TABLE public.agendamentos DROP CONSTRAINT agendamentos_origem_valida;
ALTER TABLE public.agendamentos ADD CONSTRAINT agendamentos_origem_valida
  CHECK (origem IN ('painel', 'link', 'secretaria'));
ALTER TABLE public.agendamentos ADD CONSTRAINT agendamentos_secretaria_tem_cliente
  CHECK (origem <> 'secretaria' OR cliente_id IS NOT NULL);

-- Defesa em profundidade, alem do codigo (BEFORE, depois de agendamentos_1_ator_link pela ordem
-- alfabetica dos triggers; todas as recusas sao 42501):
--   - o ator da secretaria so insere origem 'secretaria', ou uma remarcacao (remarcado_de_id nao
--     nulo), cuja origem agendamento_antes_de_inserir ja obriga a ser igual a do original;
--   - ninguem alem do ator da secretaria FABRICA uma marcacao "pela secretaria" (origem
--     'secretaria' sem remarcado_de_id); a remarcacao feita no painel passa, e a origem dela tem de
--     ser igual a do original;
--   - o ator da secretaria so altera (cancela, remarca) linha que tem cliente_id. Quem e o cliente
--     da conversa, o backend confere (src/db/secretaria-agenda.ts).
CREATE FUNCTION app.agendamento_ator_secretaria() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_secretaria CONSTANT uuid := '00000000-0000-4000-8000-000000000002';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_ator IS NOT DISTINCT FROM c_secretaria AND NEW.origem <> 'secretaria'
       AND NEW.remarcado_de_id IS NULL THEN
      RAISE EXCEPTION 'ator_secretaria_fora_da_secretaria' USING ERRCODE = '42501';
    END IF;
    IF NEW.origem = 'secretaria' AND NEW.remarcado_de_id IS NULL
       AND v_ator IS DISTINCT FROM c_secretaria THEN
      RAISE EXCEPTION 'origem_secretaria_sem_ator' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF v_ator IS NOT DISTINCT FROM c_secretaria AND OLD.cliente_id IS NULL THEN
      RAISE EXCEPTION 'ator_secretaria_sem_cliente' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_ator_secretaria() FROM PUBLIC;

CREATE TRIGGER agendamentos_2_ator_secretaria BEFORE INSERT OR UPDATE ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.agendamento_ator_secretaria();

-- Nenhum GRANT novo: o INSERT ja vale para a tabela inteira e o UPDATE continua so em
-- (status, motivo_cancelamento). A imutabilidade (agendamento_transicao) cobre tudo. O status
-- 'proposto' NAO e usado: a restricao de exclusao (R1) o considera ocupado e a proposta da
-- secretaria nao ocupa a agenda (ela mora em propostas_agendamento).

-- ---------------------------------------------------------------------------------------------
-- 3a. public.secretaria_config (uma linha por empresa; sem linha = ainda nao configurada)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.secretaria_config (
  empresa_id uuid PRIMARY KEY REFERENCES public.empresas (id),
  -- Letras (com acento), espaco, apostrofo e hifen; sem espaco nas pontas; pelo menos uma letra.
  nome_atendente text,
  tom text NOT NULL DEFAULT 'informal',
  informar_precos boolean NOT NULL DEFAULT true,
  -- Texto do negocio fica em claro: nao e dado pessoal e precisa aparecer na auditoria. O backend
  -- confere caractere de controle; o banco confere o tamanho.
  informacoes_negocio text,
  versao integer NOT NULL DEFAULT 1,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT secretaria_config_nome_valido CHECK (
    nome_atendente IS NULL OR (
      char_length(nome_atendente) BETWEEN 1 AND 40
      AND nome_atendente = btrim(nome_atendente)
      AND nome_atendente ~ '^[A-Za-zÀ-ÖØ-öø-ÿ'' -]+$'
      AND nome_atendente ~ '[A-Za-zÀ-ÖØ-öø-ÿ]')),
  CONSTRAINT secretaria_config_tom_valido CHECK (tom IN ('formal', 'informal')),
  CONSTRAINT secretaria_config_informacoes_tamanho CHECK (
    informacoes_negocio IS NULL OR char_length(informacoes_negocio) BETWEEN 1 AND 4000),
  CONSTRAINT secretaria_config_versao_valida CHECK (versao >= 1)
);

SELECT app.aplicar_rls_empresa('public.secretaria_config');
GRANT SELECT, INSERT ON public.secretaria_config TO zapat_app;
GRANT UPDATE (nome_atendente, tom, informar_precos, informacoes_negocio)
  ON public.secretaria_config TO zapat_app;

-- A secretaria nunca reconfigura a si mesma (defesa em profundidade).
CREATE FUNCTION app.secretaria_config_ator() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid
     IS NOT DISTINCT FROM '00000000-0000-4000-8000-000000000002'::uuid THEN
    RAISE EXCEPTION 'secretaria_nao_configura_a_si' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.secretaria_config_ator() FROM PUBLIC;

-- A versao nasce 1 e so sobe quando algo muda de verdade (salvar o mesmo valor nao a move).
CREATE FUNCTION app.secretaria_config_versao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.versao := 1;
  ELSIF (pg_catalog.to_jsonb(NEW) - 'versao' - 'atualizado_em')
        IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'versao' - 'atualizado_em') THEN
    NEW.versao := OLD.versao + 1;
  ELSE
    NEW.versao := OLD.versao;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.secretaria_config_versao() FROM PUBLIC;

CREATE TRIGGER secretaria_config_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.secretaria_config
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER secretaria_config_1_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.secretaria_config
  FOR EACH ROW EXECUTE FUNCTION app.secretaria_config_ator();
CREATE TRIGGER secretaria_config_2_versao BEFORE INSERT OR UPDATE ON public.secretaria_config
  FOR EACH ROW EXECUTE FUNCTION app.secretaria_config_versao();
CREATE TRIGGER secretaria_config_3_atualizado_em BEFORE UPDATE ON public.secretaria_config
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER secretaria_config_auditoria
  AFTER INSERT OR UPDATE OR DELETE ON public.secretaria_config
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- 3b. public.conversas: a janela de 24 horas de um telefone com a empresa num canal
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.conversas (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  canal text NOT NULL,
  teste boolean NOT NULL,
  -- E.164 cifrado (conversas.telefone) e o indice cego (o mesmo HMAC de clientes.telefone_indice).
  telefone bytea NOT NULL,
  telefone_indice bytea NOT NULL,
  cliente_id uuid,
  -- Conta do dono ou administrador que abriu o teste (sem FK, como auditoria.ator_id).
  iniciada_por uuid,
  aberta_em timestamptz NOT NULL DEFAULT now(),
  janela_fim timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  -- "Encerrada" nao e estado gravado: e janela_fim <= now().
  estado text NOT NULL DEFAULT 'ativa',
  motivo_dono text,
  modelo_atual text NOT NULL,
  subiu_em timestamptz,
  motivo_subida text,
  recusas_seguidas integer NOT NULL DEFAULT 0,
  trocas_sem_resolver integer NOT NULL DEFAULT 0,
  mensagens_cliente integer NOT NULL DEFAULT 0,
  -- Custo em nano-dolar (bilionesimo de dolar) e em microcentavo de real (milionesimo de centavo),
  -- sempre inteiros (R13).
  custo_nano_usd bigint NOT NULL DEFAULT 0,
  custo_microcentavos bigint NOT NULL DEFAULT 0,
  alerta_custo_em timestamptz,
  conta_na_cota boolean NOT NULL,
  excedente boolean NOT NULL DEFAULT false,
  -- Texto da parte da empresa no prompt, CONGELADO na abertura (o historico so cresce).
  contexto_empresa text NOT NULL,
  versao_prompt text NOT NULL,
  -- A "vez" do turno (arrendamento de 3 minutos).
  turno_id uuid,
  turno_desde timestamptz,
  desfecho text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversas_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT conversas_cliente_fk FOREIGN KEY (empresa_id, cliente_id)
    REFERENCES public.clientes (empresa_id, id),
  CONSTRAINT conversas_canal_valido CHECK (canal IN ('simulador', 'whatsapp')),
  CONSTRAINT conversas_simulador_e_teste CHECK (canal <> 'simulador' OR teste),
  CONSTRAINT conversas_telefone_cifrado CHECK (
    octet_length(telefone) BETWEEN 34 AND 81 AND substring(telefone FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT conversas_telefone_indice_32 CHECK (octet_length(telefone_indice) = 32),
  CONSTRAINT conversas_janela_24h CHECK (janela_fim = aberta_em + interval '24 hours'),
  CONSTRAINT conversas_estado_valido CHECK (estado IN ('ativa', 'precisa_do_dono')),
  CONSTRAINT conversas_motivo_dono_valido CHECK (motivo_dono IS NULL OR motivo_dono IN (
    'desconto', 'orcamento', 'pedido_do_cliente', 'nao_sei_responder', 'reclamacao',
    'limite_agendamentos', 'teto_custo', 'erro_modelo', 'laco', 'conversa_longa', 'outro')),
  CONSTRAINT conversas_estado_e_motivo CHECK ((estado = 'precisa_do_dono') = (motivo_dono IS NOT NULL)),
  CONSTRAINT conversas_modelo_valido CHECK (char_length(modelo_atual) BETWEEN 1 AND 100),
  CONSTRAINT conversas_motivo_subida_valido CHECK (motivo_subida IS NULL OR motivo_subida IN (
    'recusas_seguidas', 'ferramenta_repetida', 'trocas_sem_resolver', 'cliente_repetiu',
    'cliente_irritado', 'pedir_reforco', 'erro_modelo')),
  CONSTRAINT conversas_subida_completa CHECK ((subiu_em IS NULL) = (motivo_subida IS NULL)),
  CONSTRAINT conversas_contadores_validos CHECK (
    recusas_seguidas >= 0 AND trocas_sem_resolver >= 0 AND mensagens_cliente >= 0),
  CONSTRAINT conversas_custos_validos CHECK (custo_nano_usd >= 0 AND custo_microcentavos >= 0),
  CONSTRAINT conversas_cota_so_fora_de_teste CHECK (conta_na_cota = NOT teste),
  CONSTRAINT conversas_excedente_so_na_cota CHECK (NOT excedente OR conta_na_cota),
  CONSTRAINT conversas_contexto_tamanho CHECK (char_length(contexto_empresa) BETWEEN 1 AND 12000),
  CONSTRAINT conversas_versao_prompt_valida CHECK (char_length(versao_prompt) BETWEEN 1 AND 100),
  CONSTRAINT conversas_turno_completo CHECK ((turno_id IS NULL) = (turno_desde IS NULL)),
  CONSTRAINT conversas_desfecho_valido CHECK (desfecho IS NULL OR desfecho IN ('resolvido', 'chamou_dono'))
);

CREATE INDEX conversas_telefone_idx ON public.conversas (empresa_id, telefone_indice, janela_fim DESC);
CREATE INDEX conversas_cota_idx ON public.conversas (empresa_id, aberta_em) WHERE conta_na_cota;
CREATE INDEX conversas_precisa_do_dono_idx ON public.conversas (empresa_id)
  WHERE estado = 'precisa_do_dono';

SELECT app.aplicar_rls_empresa('public.conversas');
GRANT SELECT, INSERT ON public.conversas TO zapat_app;
GRANT UPDATE (cliente_id, estado, motivo_dono, modelo_atual, subiu_em, motivo_subida,
              recusas_seguidas, trocas_sem_resolver, mensagens_cliente, custo_nano_usd,
              custo_microcentavos, alerta_custo_em, excedente, turno_id, turno_desde, desfecho)
  ON public.conversas TO zapat_app;

-- M5: o modelo sobe uma vez e nao desce. Custos e contador de mensagens so crescem; o excedente so
-- vai de falso para verdadeiro; o cliente da conversa, uma vez achado, nao troca.
CREATE FUNCTION app.conversas_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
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
  IF NEW.mensagens_cliente < OLD.mensagens_cliente THEN
    RAISE EXCEPTION 'mensagens_so_crescem' USING ERRCODE = '23514';
  END IF;
  IF OLD.excedente AND NOT NEW.excedente THEN
    RAISE EXCEPTION 'excedente_so_liga' USING ERRCODE = '23514';
  END IF;
  IF OLD.cliente_id IS NOT NULL AND NEW.cliente_id IS DISTINCT FROM OLD.cliente_id THEN
    RAISE EXCEPTION 'cliente_da_conversa_nao_troca' USING ERRCODE = '23514';
  END IF;
  IF OLD.alerta_custo_em IS NOT NULL AND NEW.alerta_custo_em IS DISTINCT FROM OLD.alerta_custo_em THEN
    RAISE EXCEPTION 'alerta_so_uma_vez' USING ERRCODE = '23514';
  END IF;
  IF OLD.desfecho IS NOT NULL AND NEW.desfecho IS NULL THEN
    RAISE EXCEPTION 'desfecho_nao_some' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.conversas_transicao() FROM PUBLIC;

-- Sem auditar (volume alto): o que importa vai para chamadas_modelo e avisos_dono.
CREATE TRIGGER conversas_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.conversas
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER conversas_1_transicao BEFORE UPDATE ON public.conversas
  FOR EACH ROW EXECUTE FUNCTION app.conversas_transicao();
CREATE TRIGGER conversas_2_atualizado_em BEFORE UPDATE ON public.conversas
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();

-- ---------------------------------------------------------------------------------------------
-- 3c. public.mensagens (o que foi DITO) e public.historico_modelo (o que vai para a API)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.mensagens (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_id uuid NOT NULL,
  seq integer NOT NULL,
  autor text NOT NULL,
  -- Ate 4.000 caracteres (3 bytes por caractere no pior caso): 33 + 3 * 4000.
  texto bytea NOT NULL,
  -- Id da mensagem na Meta (1.4): UNIQUE por empresa, base da R6.
  id_externo text,
  -- Mensagem do cliente ja tratada por um turno.
  processada_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mensagens_conversa_fk FOREIGN KEY (empresa_id, conversa_id)
    REFERENCES public.conversas (empresa_id, id),
  CONSTRAINT mensagens_seq_key UNIQUE (empresa_id, conversa_id, seq),
  CONSTRAINT mensagens_id_externo_key UNIQUE (empresa_id, id_externo),
  CONSTRAINT mensagens_seq_valida CHECK (seq >= 1),
  CONSTRAINT mensagens_autor_valido CHECK (autor IN ('cliente', 'secretaria')),
  CONSTRAINT mensagens_texto_cifrado CHECK (
    octet_length(texto) BETWEEN 34 AND 12033 AND substring(texto FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT mensagens_id_externo_valido CHECK (id_externo IS NULL OR char_length(id_externo) BETWEEN 1 AND 200),
  CONSTRAINT mensagens_processada_so_do_cliente CHECK (autor = 'cliente' OR processada_em IS NULL)
);

CREATE INDEX mensagens_pendentes_idx ON public.mensagens (empresa_id, conversa_id, seq)
  WHERE autor = 'cliente' AND processada_em IS NULL;
CREATE INDEX mensagens_cliente_criado_idx ON public.mensagens (empresa_id, criado_em)
  WHERE autor = 'cliente';

SELECT app.aplicar_rls_empresa('public.mensagens');
GRANT SELECT, INSERT ON public.mensagens TO zapat_app;
GRANT UPDATE (processada_em) ON public.mensagens TO zapat_app;

-- A mensagem nasce nao tratada; so se marca como tratada, uma vez.
CREATE FUNCTION app.mensagens_valida() RETURNS trigger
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
REVOKE ALL ON FUNCTION app.mensagens_valida() FROM PUBLIC;

CREATE TRIGGER mensagens_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.mensagens
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER mensagens_1_valida BEFORE INSERT OR UPDATE ON public.mensagens
  FOR EACH ROW EXECUTE FUNCTION app.mensagens_valida();

CREATE TABLE public.historico_modelo (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_id uuid NOT NULL,
  seq integer NOT NULL,
  papel text NOT NULL,
  -- O JSON dos blocos de conteudo, exatamente o que vai para a API (texto, raciocinio, chamadas e
  -- resultados de ferramenta), cifrado; ate 256 KB.
  blocos bytea NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT historico_modelo_conversa_fk FOREIGN KEY (empresa_id, conversa_id)
    REFERENCES public.conversas (empresa_id, id),
  CONSTRAINT historico_modelo_seq_key UNIQUE (empresa_id, conversa_id, seq),
  CONSTRAINT historico_modelo_seq_valida CHECK (seq >= 1),
  CONSTRAINT historico_modelo_papel_valido CHECK (papel IN ('user', 'assistant')),
  CONSTRAINT historico_modelo_blocos_cifrados CHECK (
    octet_length(blocos) BETWEEN 34 AND 262144 AND substring(blocos FROM 1 FOR 1) = '\x01'::bytea)
);

SELECT app.aplicar_rls_empresa('public.historico_modelo');
-- So cresce: nada se altera nem se apaga.
GRANT SELECT, INSERT ON public.historico_modelo TO zapat_app;

CREATE TRIGGER historico_modelo_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.historico_modelo
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();

-- ---------------------------------------------------------------------------------------------
-- 3d. public.propostas_agendamento (R5: a proposta NAO ocupa a agenda)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.propostas_agendamento (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_id uuid NOT NULL,
  tipo text NOT NULL,
  servico_id uuid,
  profissional_id uuid,
  inicio timestamptz,
  duracao_min integer,
  -- Sempre o preco do servico (R4, R13), em centavos inteiros.
  preco_centavos integer,
  -- Nome que o cliente disse (so em 'marcar'), cifrado (propostas_agendamento.cliente_nome).
  cliente_nome bytea,
  agendamento_alvo_id uuid,
  -- A ultima mensagem do cliente quando a proposta nasceu (base do "sim na mensagem seguinte").
  seq_mensagem_cliente integer NOT NULL,
  estado text NOT NULL DEFAULT 'aberta',
  criada_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  agendamento_id uuid,
  resolvida_em timestamptz,
  CONSTRAINT propostas_agendamento_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT propostas_conversa_fk FOREIGN KEY (empresa_id, conversa_id)
    REFERENCES public.conversas (empresa_id, id),
  CONSTRAINT propostas_servico_fk FOREIGN KEY (empresa_id, servico_id)
    REFERENCES public.servicos (empresa_id, id),
  CONSTRAINT propostas_profissional_fk FOREIGN KEY (empresa_id, profissional_id)
    REFERENCES public.profissionais (empresa_id, id),
  CONSTRAINT propostas_alvo_fk FOREIGN KEY (empresa_id, agendamento_alvo_id)
    REFERENCES public.agendamentos (empresa_id, id),
  CONSTRAINT propostas_agendamento_fk FOREIGN KEY (empresa_id, agendamento_id)
    REFERENCES public.agendamentos (empresa_id, id),
  CONSTRAINT propostas_tipo_valido CHECK (tipo IN ('marcar', 'remarcar', 'cancelar')),
  CONSTRAINT propostas_estado_valido CHECK (
    estado IN ('aberta', 'confirmada', 'substituida', 'vencida', 'indisponivel')),
  -- A forma de cada tipo: marcar tem tudo e nome; remarcar tem tudo e alvo, sem nome; cancelar so
  -- tem o alvo.
  CONSTRAINT propostas_forma_do_tipo CHECK (
    (tipo = 'marcar' AND servico_id IS NOT NULL AND profissional_id IS NOT NULL
       AND inicio IS NOT NULL AND duracao_min IS NOT NULL AND preco_centavos IS NOT NULL
       AND cliente_nome IS NOT NULL AND agendamento_alvo_id IS NULL)
    OR (tipo = 'remarcar' AND servico_id IS NOT NULL AND profissional_id IS NOT NULL
       AND inicio IS NOT NULL AND duracao_min IS NOT NULL AND preco_centavos IS NOT NULL
       AND cliente_nome IS NULL AND agendamento_alvo_id IS NOT NULL)
    OR (tipo = 'cancelar' AND servico_id IS NULL AND profissional_id IS NULL
       AND inicio IS NULL AND duracao_min IS NULL AND preco_centavos IS NULL
       AND cliente_nome IS NULL AND agendamento_alvo_id IS NOT NULL)),
  CONSTRAINT propostas_duracao_valida CHECK (duracao_min IS NULL OR duracao_min BETWEEN 5 AND 720),
  CONSTRAINT propostas_preco_valido CHECK (
    preco_centavos IS NULL OR preco_centavos BETWEEN 0 AND 100000000),
  CONSTRAINT propostas_nome_cifrado CHECK (
    cliente_nome IS NULL OR (octet_length(cliente_nome) BETWEEN 34 AND 633
      AND substring(cliente_nome FROM 1 FOR 1) = '\x01'::bytea)),
  CONSTRAINT propostas_seq_valida CHECK (seq_mensagem_cliente >= 0),
  CONSTRAINT propostas_validade_15min CHECK (expira_em = criada_em + interval '15 minutes'),
  CONSTRAINT propostas_resolvida_so_fora_de_aberta CHECK ((estado = 'aberta') = (resolvida_em IS NULL)),
  -- Confirmada exige o agendamento resultante (exceto cancelar); so a confirmada o tem.
  CONSTRAINT propostas_confirmada_tem_agendamento CHECK (
    estado <> 'confirmada' OR tipo = 'cancelar' OR agendamento_id IS NOT NULL),
  CONSTRAINT propostas_agendamento_so_confirmada CHECK (agendamento_id IS NULL OR estado = 'confirmada')
);

-- No maximo uma proposta aberta por conversa: a nova substitui a anterior na mesma transacao.
CREATE UNIQUE INDEX propostas_uma_aberta_idx ON public.propostas_agendamento (empresa_id, conversa_id)
  WHERE estado = 'aberta';
CREATE INDEX propostas_conversa_idx ON public.propostas_agendamento (empresa_id, conversa_id, criada_em);

SELECT app.aplicar_rls_empresa('public.propostas_agendamento');
GRANT SELECT, INSERT ON public.propostas_agendamento TO zapat_app;
GRANT UPDATE (estado, agendamento_id, resolvida_em) ON public.propostas_agendamento TO zapat_app;

-- So sai de 'aberta' e nunca volta; so o estado, o agendamento e a hora da resolucao mudam (o
-- resto e imutavel, ate para o dono do banco); confirmar depois de expirar e recusado pelo proprio
-- banco (a conferencia do backend usa o mesmo relogio); 'vencida' so depois de expirar.
CREATE FUNCTION app.propostas_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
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

CREATE TRIGGER propostas_agendamento_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.propostas_agendamento
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER propostas_agendamento_1_transicao BEFORE UPDATE ON public.propostas_agendamento
  FOR EACH ROW EXECUTE FUNCTION app.propostas_transicao();

-- ---------------------------------------------------------------------------------------------
-- 3e. public.chamadas_modelo (M9): uma linha por chamada ao modelo, sem texto de conversa
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.chamadas_modelo (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_id uuid NOT NULL,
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
  CONSTRAINT chamadas_modelo_conversa_fk FOREIGN KEY (empresa_id, conversa_id)
    REFERENCES public.conversas (empresa_id, id),
  CONSTRAINT chamadas_modelo_modelo_valido CHECK (char_length(modelo) BETWEEN 1 AND 100),
  CONSTRAINT chamadas_modelo_esforco_valido CHECK (esforco IN ('low', 'medium', 'high')),
  CONSTRAINT chamadas_modelo_motivo_valido CHECK (motivo IN ('padrao', 'reforco', 'erro_haiku')),
  CONSTRAINT chamadas_modelo_motivo_subida_valido CHECK (motivo_subida IS NULL OR motivo_subida IN (
    'recusas_seguidas', 'ferramenta_repetida', 'trocas_sem_resolver', 'cliente_repetiu',
    'cliente_irritado', 'pedir_reforco', 'erro_modelo')),
  CONSTRAINT chamadas_modelo_tokens_validos CHECK (
    tokens_entrada >= 0 AND tokens_saida >= 0 AND tokens_cache_leitura >= 0
    AND tokens_cache_escrita_5m >= 0 AND tokens_cache_escrita_1h >= 0),
  CONSTRAINT chamadas_modelo_cambio_valido CHECK (cambio_centavos_por_dolar > 0),
  CONSTRAINT chamadas_modelo_custo_valido CHECK (custo_nano_usd >= 0 AND custo_microcentavos >= 0),
  -- R13: microcentavos = teto(nano-dolar * cambio / 1000), tudo inteiro; arredonda para cima (a
  -- conta nunca subestima o teto).
  CONSTRAINT chamadas_modelo_custo_coerente CHECK (
    custo_microcentavos = (custo_nano_usd * cambio_centavos_por_dolar + 999) / 1000),
  CONSTRAINT chamadas_modelo_stop_valido CHECK (stop_reason IS NULL OR char_length(stop_reason) BETWEEN 1 AND 40),
  CONSTRAINT chamadas_modelo_erro_valido CHECK (erro IS NULL OR erro ~ '^[a-z_]{1,40}$'),
  CONSTRAINT chamadas_modelo_duracao_valida CHECK (duracao_ms >= 0)
);

CREATE INDEX chamadas_modelo_conversa_idx ON public.chamadas_modelo (empresa_id, conversa_id, criado_em);

SELECT app.aplicar_rls_empresa('public.chamadas_modelo');
-- Custo registrado nao se edita (mesmo espirito da R14).
GRANT SELECT, INSERT ON public.chamadas_modelo TO zapat_app;

CREATE TRIGGER chamadas_modelo_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.chamadas_modelo
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();

-- ---------------------------------------------------------------------------------------------
-- 3f. public.avisos_dono: "precisa do dono" (R8 parcial) e avisos de cota (R11)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.avisos_dono (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  tipo text NOT NULL,
  conversa_id uuid,
  motivo text,
  -- O resumo que a secretaria escreveu em chamar_dono, cifrado (avisos_dono.resumo): ate 300
  -- caracteres, 33 + 3 * 300.
  resumo bytea,
  -- Primeiro dia do mes, no fuso da empresa (so nos avisos de cota).
  referencia_mes date,
  criado_em timestamptz NOT NULL DEFAULT now(),
  resolvido_em timestamptz,
  resolvido_por uuid,
  CONSTRAINT avisos_dono_conversa_fk FOREIGN KEY (empresa_id, conversa_id)
    REFERENCES public.conversas (empresa_id, id),
  CONSTRAINT avisos_dono_tipo_valido CHECK (tipo IN ('precisa_do_dono', 'cota_80', 'cota_100')),
  CONSTRAINT avisos_dono_motivo_valido CHECK (motivo IS NULL OR motivo IN (
    'desconto', 'orcamento', 'pedido_do_cliente', 'nao_sei_responder', 'reclamacao',
    'limite_agendamentos', 'teto_custo', 'erro_modelo', 'laco', 'conversa_longa', 'outro')),
  CONSTRAINT avisos_dono_forma_do_tipo CHECK (
    (tipo = 'precisa_do_dono' AND conversa_id IS NOT NULL AND motivo IS NOT NULL
       AND referencia_mes IS NULL)
    OR (tipo IN ('cota_80', 'cota_100') AND referencia_mes IS NOT NULL AND resumo IS NULL)),
  CONSTRAINT avisos_dono_resumo_cifrado CHECK (
    resumo IS NULL OR (octet_length(resumo) BETWEEN 34 AND 933
      AND substring(resumo FROM 1 FOR 1) = '\x01'::bytea)),
  CONSTRAINT avisos_dono_resolucao_completa CHECK ((resolvido_em IS NULL) = (resolvido_por IS NULL))
);

-- Um aviso de cada tipo de cota por mes.
CREATE UNIQUE INDEX avisos_dono_cota_mes_idx ON public.avisos_dono (empresa_id, tipo, referencia_mes)
  WHERE tipo IN ('cota_80', 'cota_100');
-- No maximo um "precisa do dono" aberto por conversa.
CREATE UNIQUE INDEX avisos_dono_um_aberto_idx ON public.avisos_dono (empresa_id, conversa_id)
  WHERE tipo = 'precisa_do_dono' AND resolvido_em IS NULL;
CREATE INDEX avisos_dono_abertos_idx ON public.avisos_dono (empresa_id, criado_em)
  WHERE resolvido_em IS NULL;

SELECT app.aplicar_rls_empresa('public.avisos_dono');
GRANT SELECT, INSERT ON public.avisos_dono TO zapat_app;
GRANT UPDATE (resolvido_em, resolvido_por) ON public.avisos_dono TO zapat_app;

-- So se resolve um aviso aberto, uma vez; so a resolucao muda.
CREATE FUNCTION app.avisos_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.resolvido_em IS NOT NULL THEN
    RAISE EXCEPTION 'aviso_ja_resolvido' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'resolvido_em' - 'resolvido_por')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'resolvido_em' - 'resolvido_por') THEN
    RAISE EXCEPTION 'aviso_imutavel' USING ERRCODE = '23514';
  END IF;
  NEW.resolvido_em := coalesce(NEW.resolvido_em, pg_catalog.clock_timestamp());
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.avisos_transicao() FROM PUBLIC;

CREATE TRIGGER avisos_dono_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.avisos_dono
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER avisos_dono_1_transicao BEFORE UPDATE ON public.avisos_dono
  FOR EACH ROW EXECUTE FUNCTION app.avisos_transicao();
-- A resolucao e acao do dono: fica na auditoria (o resumo vai cifrado, em hexadecimal).
CREATE TRIGGER avisos_dono_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.avisos_dono
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. So acrescenta; reverter e recriar o
-- banco de desenvolvimento. Nao reverter o codigo mantendo agendamentos de origem 'secretaria'.
