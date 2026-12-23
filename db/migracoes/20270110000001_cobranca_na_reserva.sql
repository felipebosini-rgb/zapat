-- migrate:up

-- Fatia B1 (PR A, etapa 1): cobranca na reserva pelo Mercado Pago, so a parte de banco e regras.
-- Soma e alarga: nada aqui exige tabela vazia, nada converte dado existente, e o codigo anterior
-- continua valendo (servicos.cobrar_online comeca desligado; os status novos so existem depois que
-- o codigo novo os grava). Pecas:
--   1. servicos.cobrar_online (com a regra: so servico de preco fixo e acima de zero);
--   2. agendamentos: status 'proposto' (aguardando pagamento) e 'expirado' (nao foi pago a tempo);
--   3. atores: o pagamento online (ATOR_PAGAMENTO) e quem pode mudar o que em cada tabela nova;
--   4. tabelas novas do pagamento (conexao com a conta do MP, chaves cifradas, cobranca, avisos,
--      pagamentos e devolucoes), todas com RLS, auditoria onde o plano manda e FKs compostas;
--   5. plataforma: indice minimo SEM dado de empresa (para o aviso achar a empresa), e duas funcoes
--      que devolvem so ids; os espelhos sao mantidos por gatilhos na mesma transacao;
--   6. restricoes adiadas (no COMMIT) que amarram proposto a cobranca e pagamento confirmado ao
--      agendamento.
-- O ator de pagamento e o literal ...0004. Regras em docs/banco.md ("Cobranca na reserva").

-- ---------------------------------------------------------------------------------------------
-- 1. servicos: cobrar online so serviço de preco fixo e acima de zero
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.servicos
  ADD COLUMN cobrar_online boolean NOT NULL DEFAULT false;
ALTER TABLE public.servicos
  ADD CONSTRAINT servicos_cobrar_online_valido CHECK (
    NOT cobrar_online OR (tipo_preco = 'fixo' AND preco_centavos > 0));

-- ---------------------------------------------------------------------------------------------
-- 2. agendamentos: proposto (aguardando pagamento) e expirado (nao pago a tempo)
-- ---------------------------------------------------------------------------------------------

-- Proposto ja ocupa a agenda (a restricao de exclusao e app.ocupacao contam proposto desde a 1.3a).
-- Expirado nao ocupa: e separado de cancelado porque pode voltar a valer se o dinheiro chegar.
ALTER TABLE public.agendamentos
  DROP CONSTRAINT agendamentos_status_valido,
  ADD CONSTRAINT agendamentos_status_valido CHECK (
    status IN ('proposto', 'confirmado', 'cancelado', 'remarcado', 'expirado'));
ALTER TABLE public.agendamentos
  DROP CONSTRAINT agendamentos_encerrado_coerente,
  ADD CONSTRAINT agendamentos_encerrado_coerente CHECK (
    (status IN ('cancelado', 'remarcado', 'expirado')) = (encerrado_em IS NOT NULL));

-- ---------------------------------------------------------------------------------------------
-- 3. Atores de sistema (o literal do pagamento; o de avisos nao aparece nesta migracao)
-- ---------------------------------------------------------------------------------------------
-- Link ...0001, secretaria ...0002 e pagamento ...0004. Os tres aparecem nos gatilhos abaixo.

-- ---------------------------------------------------------------------------------------------
-- 4. Tabelas novas em public. Todas: RLS + FORCE, FKs compostas, sem DELETE.
-- ---------------------------------------------------------------------------------------------

-- 4.1 Conexao com a conta do Mercado Pago. Historico (uma linha por conta e ambiente), porque a
-- devolucao precisa da chave da conta que recebeu. Auditada: nao tem segredo.
CREATE TABLE public.mp_conexoes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  mp_usuario text NOT NULL,
  ambiente text NOT NULL,
  estado text NOT NULL,
  -- Quem ligou a conta e quando (de novo, ao religar a mesma conta). Sem FK de proposito: o
  -- historico nao depende da conta de pessoa.
  ligada_por uuid NOT NULL,
  ligada_em timestamptz NOT NULL DEFAULT now(),
  -- Codigo curto do problema (sem texto livre), ou nulo.
  problema text,
  -- Quando a chave pode ser apagada (so em 'encerrando').
  apagar_chave_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mp_conexoes_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT mp_conexoes_conta_key UNIQUE (empresa_id, mp_usuario, ambiente),
  CONSTRAINT mp_conexoes_usuario_valido CHECK (mp_usuario ~ '^[0-9]{1,20}$'),
  CONSTRAINT mp_conexoes_ambiente_valido CHECK (ambiente IN ('teste', 'producao')),
  CONSTRAINT mp_conexoes_estado_valido CHECK (
    estado IN ('ligada', 'encerrando', 'sem_acesso', 'desligada')),
  CONSTRAINT mp_conexoes_problema_valido CHECK (
    problema IS NULL OR problema ~ '^[a-z_]{1,40}$'),
  CONSTRAINT mp_conexoes_apagar_coerente CHECK (
    (estado = 'encerrando') = (apagar_chave_em IS NOT NULL))
);
-- Uma conta ligada por empresa.
CREATE UNIQUE INDEX mp_conexoes_uma_ligada ON public.mp_conexoes (empresa_id) WHERE estado = 'ligada';

SELECT app.aplicar_rls_empresa('public.mp_conexoes');
GRANT SELECT, INSERT ON public.mp_conexoes TO zapat_app;
GRANT UPDATE (estado, ligada_por, ligada_em, problema, apagar_chave_em)
  ON public.mp_conexoes TO zapat_app;

-- 4.2 Chaves da conta (credencial): cifradas por campo, SEM auditoria (como agendamentos_gestao).
-- Nao tem id: a chave e a propria conexao.
CREATE TABLE public.mp_chaves (
  conexao_id uuid PRIMARY KEY,
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  acesso bytea,
  renovacao bytea,
  expira_em timestamptz NOT NULL,
  versao integer NOT NULL DEFAULT 1,
  renovando_ate timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mp_chaves_conexao_fk FOREIGN KEY (empresa_id, conexao_id)
    REFERENCES public.mp_conexoes (empresa_id, id),
  CONSTRAINT mp_chaves_versao_valida CHECK (versao > 0),
  -- Os dois tokens juntos (presentes ou apagados), e cada um com o formato do cifrado.
  CONSTRAINT mp_chaves_tokens_juntos CHECK ((acesso IS NULL) = (renovacao IS NULL)),
  CONSTRAINT mp_chaves_acesso_cifrado CHECK (acesso IS NULL OR (
    octet_length(acesso) BETWEEN 34 AND 4096 AND substring(acesso FROM 1 FOR 1) = '\x01'::bytea)),
  CONSTRAINT mp_chaves_renovacao_cifrada CHECK (renovacao IS NULL OR (
    octet_length(renovacao) BETWEEN 34 AND 4096 AND substring(renovacao FROM 1 FOR 1) = '\x01'::bytea))
);
CREATE INDEX mp_chaves_empresa_idx ON public.mp_chaves (empresa_id, conexao_id);

SELECT app.aplicar_rls_empresa('public.mp_chaves');
GRANT SELECT, INSERT ON public.mp_chaves TO zapat_app;
GRANT UPDATE (acesso, renovacao, expira_em, versao, renovando_ate) ON public.mp_chaves TO zapat_app;

-- 4.3 Cobranca de um agendamento proposto. Uma por agendamento.
CREATE TABLE public.cobrancas (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  agendamento_id uuid NOT NULL,
  conexao_id uuid NOT NULL,
  -- 128 bits em base64url: o que vai ao MP como external_reference e o que o aviso traz de volta.
  referencia text NOT NULL,
  valor_centavos integer NOT NULL,
  reserva_ate timestamptz NOT NULL,
  checkout_id text,
  checkout_url text,
  estado text NOT NULL DEFAULT 'criando',
  conferir_em timestamptz,
  conferencias integer NOT NULL DEFAULT 0,
  falhas integer NOT NULL DEFAULT 0,
  conferindo_ate timestamptz,
  avisos_seq integer NOT NULL DEFAULT 0,
  -- Ultima consulta com SUCESSO ao MP (uma consulta que falhou nao conta).
  consultada_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cobrancas_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT cobrancas_agendamento_key UNIQUE (empresa_id, agendamento_id),
  CONSTRAINT cobrancas_referencia_key UNIQUE (empresa_id, referencia),
  CONSTRAINT cobrancas_agendamento_fk FOREIGN KEY (empresa_id, agendamento_id)
    REFERENCES public.agendamentos (empresa_id, id),
  CONSTRAINT cobrancas_conexao_fk FOREIGN KEY (empresa_id, conexao_id)
    REFERENCES public.mp_conexoes (empresa_id, id),
  CONSTRAINT cobrancas_referencia_formato CHECK (referencia ~ '^[A-Za-z0-9_-]{22}$'),
  CONSTRAINT cobrancas_valor_valido CHECK (valor_centavos BETWEEN 1 AND 100000000),
  CONSTRAINT cobrancas_reserva_depois_de_criar CHECK (reserva_ate > criado_em),
  CONSTRAINT cobrancas_checkout_id_valido CHECK (
    checkout_id IS NULL OR length(checkout_id) BETWEEN 1 AND 200),
  CONSTRAINT cobrancas_checkout_url_valida CHECK (
    checkout_url IS NULL OR (checkout_url ~ '^https://' AND length(checkout_url) <= 2000)),
  CONSTRAINT cobrancas_checkout_juntos CHECK ((checkout_id IS NULL) = (checkout_url IS NULL)),
  CONSTRAINT cobrancas_estado_valido CHECK (
    estado IN ('criando', 'aguardando', 'paga', 'encerrada')),
  -- Sem checkout ainda, 'criando'; com checkout, 'aguardando' (ou ja paga ou encerrada).
  CONSTRAINT cobrancas_criando_sem_checkout CHECK (estado <> 'criando' OR checkout_url IS NULL),
  CONSTRAINT cobrancas_aguardando_com_checkout CHECK (
    estado <> 'aguardando' OR checkout_url IS NOT NULL),
  CONSTRAINT cobrancas_conferencias_valida CHECK (conferencias >= 0),
  CONSTRAINT cobrancas_falhas_validas CHECK (falhas >= 0),
  CONSTRAINT cobrancas_avisos_seq_valido CHECK (avisos_seq >= 0)
);
CREATE INDEX cobrancas_conexao_idx ON public.cobrancas (empresa_id, conexao_id);
CREATE INDEX cobrancas_conferir_idx ON public.cobrancas (empresa_id, conferir_em);

SELECT app.aplicar_rls_empresa('public.cobrancas');
GRANT SELECT, INSERT ON public.cobrancas TO zapat_app;
GRANT UPDATE (estado, checkout_id, checkout_url, conferir_em, conferencias, falhas,
              conferindo_ate, avisos_seq, consultada_em)
  ON public.cobrancas TO zapat_app;

-- 4.4 Avisos recebidos do MP: so dizem O QUE consultar (sem valor de prova). Conjunto, para um
-- aviso nao apagar o outro; ate 20 por cobranca. Sem auditoria.
CREATE TABLE public.cobrancas_avisos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  cobranca_id uuid NOT NULL,
  mp_pagamento text NOT NULL,
  consultado_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cobrancas_avisos_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT cobrancas_avisos_um_por_pagamento UNIQUE (empresa_id, cobranca_id, mp_pagamento),
  CONSTRAINT cobrancas_avisos_cobranca_fk FOREIGN KEY (empresa_id, cobranca_id)
    REFERENCES public.cobrancas (empresa_id, id),
  CONSTRAINT cobrancas_avisos_pagamento_valido CHECK (mp_pagamento ~ '^[0-9]{1,20}$')
);

SELECT app.aplicar_rls_empresa('public.cobrancas_avisos');
GRANT SELECT, INSERT ON public.cobrancas_avisos TO zapat_app;
GRANT UPDATE (consultado_em) ON public.cobrancas_avisos TO zapat_app;

-- 4.5 Pagamentos recebidos do MP. O destino diz o que foi feito com cada um.
CREATE TABLE public.pagamentos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  cobranca_id uuid NOT NULL,
  mp_pagamento text NOT NULL,
  situacao text NOT NULL,
  valor_centavos integer NOT NULL,
  devolvido_centavos integer NOT NULL DEFAULT 0,
  taxa_centavos integer,
  liquido_centavos integer,
  aprovado_em timestamptz,
  destino text NOT NULL DEFAULT 'nenhum',
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pagamentos_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT pagamentos_um_por_mp UNIQUE (empresa_id, mp_pagamento),
  CONSTRAINT pagamentos_cobranca_fk FOREIGN KEY (empresa_id, cobranca_id)
    REFERENCES public.cobrancas (empresa_id, id),
  CONSTRAINT pagamentos_mp_valido CHECK (mp_pagamento ~ '^[0-9]{1,20}$'),
  CONSTRAINT pagamentos_situacao_valida CHECK (situacao IN (
    'pending', 'approved', 'authorized', 'in_process', 'in_mediation',
    'rejected', 'cancelled', 'refunded', 'charged_back')),
  CONSTRAINT pagamentos_valor_valido CHECK (valor_centavos >= 0),
  CONSTRAINT pagamentos_devolvido_valido CHECK (
    devolvido_centavos BETWEEN 0 AND valor_centavos),
  CONSTRAINT pagamentos_taxa_valida CHECK (taxa_centavos IS NULL OR taxa_centavos >= 0),
  CONSTRAINT pagamentos_liquido_valido CHECK (liquido_centavos IS NULL OR liquido_centavos >= 0),
  CONSTRAINT pagamentos_destino_valido CHECK (destino IN ('nenhum', 'confirmou', 'devolver'))
);
-- Um pagamento confirma no maximo um horario, e a cobranca so tem um pagamento que confirma.
CREATE UNIQUE INDEX pagamentos_um_confirma ON public.pagamentos (cobranca_id)
  WHERE destino = 'confirmou';
CREATE INDEX pagamentos_cobranca_idx ON public.pagamentos (empresa_id, cobranca_id);

SELECT app.aplicar_rls_empresa('public.pagamentos');
GRANT SELECT, INSERT ON public.pagamentos TO zapat_app;
GRANT UPDATE (situacao, devolvido_centavos, taxa_centavos, liquido_centavos, aprovado_em, destino)
  ON public.pagamentos TO zapat_app;

-- 4.6 Devolucoes. O id e a chave de idempotencia no MP (a mesma chave em toda repeticao).
CREATE TABLE public.devolucoes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  pagamento_id uuid NOT NULL,
  motivo text NOT NULL,
  valor_centavos integer NOT NULL,
  estado text NOT NULL DEFAULT 'pendente',
  rodada integer NOT NULL DEFAULT 0,
  tentativas integer NOT NULL DEFAULT 0,
  proxima_em timestamptz NOT NULL DEFAULT now(),
  enviando_ate timestamptz,
  mp_devolucao text,
  erro text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT devolucoes_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT devolucoes_um_por_pagamento UNIQUE (empresa_id, pagamento_id),
  CONSTRAINT devolucoes_pagamento_fk FOREIGN KEY (empresa_id, pagamento_id)
    REFERENCES public.pagamentos (empresa_id, id),
  CONSTRAINT devolucoes_motivo_valido CHECK (motivo IN (
    'horario_ocupado', 'pagamento_repetido', 'reserva_cancelada', 'valor_diferente')),
  CONSTRAINT devolucoes_valor_valido CHECK (valor_centavos > 0),
  CONSTRAINT devolucoes_estado_valido CHECK (estado IN ('pendente', 'feita', 'falhou')),
  CONSTRAINT devolucoes_rodada_valida CHECK (rodada >= 0),
  CONSTRAINT devolucoes_tentativas_validas CHECK (tentativas >= 0),
  CONSTRAINT devolucoes_mp_valido CHECK (mp_devolucao IS NULL OR mp_devolucao ~ '^[0-9]{1,20}$'),
  CONSTRAINT devolucoes_erro_valido CHECK (erro IS NULL OR erro ~ '^[a-z_]{1,40}$')
);

SELECT app.aplicar_rls_empresa('public.devolucoes');
GRANT SELECT, INSERT ON public.devolucoes TO zapat_app;
GRANT UPDATE (estado, rodada, tentativas, proxima_em, enviando_ate, mp_devolucao, erro)
  ON public.devolucoes TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 5. Funcoes de ator (quem pode o que nas tabelas novas)
-- ---------------------------------------------------------------------------------------------

-- Recusa o ator de link e o da secretaria (mp_conexoes e mp_chaves: so pagamento e pessoa).
CREATE FUNCTION app.recusa_link_e_secretaria() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF v_ator IN ('00000000-0000-4000-8000-000000000001'::uuid,
                '00000000-0000-4000-8000-000000000002'::uuid) THEN
    RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.recusa_link_e_secretaria() FROM PUBLIC;

-- So o ator de pagamento (cobrancas_avisos, pagamentos).
CREATE FUNCTION app.so_pagamento() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF v_ator IS DISTINCT FROM '00000000-0000-4000-8000-000000000004'::uuid THEN
    RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.so_pagamento() FROM PUBLIC;

-- Cobrancas: o INSERT so vem do link ou da secretaria; no UPDATE, estado e checkout so o pagamento.
CREATE FUNCTION app.cobranca_ator() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_link CONSTANT uuid := '00000000-0000-4000-8000-000000000001';
  c_secretaria CONSTANT uuid := '00000000-0000-4000-8000-000000000002';
  c_pagamento CONSTANT uuid := '00000000-0000-4000-8000-000000000004';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_ator IS DISTINCT FROM c_link AND v_ator IS DISTINCT FROM c_secretaria THEN
      RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF v_ator IN (c_link, c_secretaria) THEN
    RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
  END IF;
  -- Quem nao e o pagamento so mexe em conferir_em (e no atualizado_em, que o gatilho grava). O
  -- resto da linha e do pagamento.
  IF v_ator IS DISTINCT FROM c_pagamento AND (
       (pg_catalog.to_jsonb(NEW) - ARRAY['conferir_em', 'atualizado_em'])
         IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - ARRAY['conferir_em', 'atualizado_em'])) THEN
    RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.cobranca_ator() FROM PUBLIC;

-- Devolucoes: o INSERT so vem do pagamento; link e secretaria nunca mexem. A pessoa mexe so no
-- que a regra de transicao permite (abaixo).
CREATE FUNCTION app.devolucao_ator() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_link CONSTANT uuid := '00000000-0000-4000-8000-000000000001';
  c_secretaria CONSTANT uuid := '00000000-0000-4000-8000-000000000002';
  c_pagamento CONSTANT uuid := '00000000-0000-4000-8000-000000000004';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF v_ator IN (c_link, c_secretaria) THEN
    RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' AND v_ator IS DISTINCT FROM c_pagamento THEN
    RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.devolucao_ator() FROM PUBLIC;

-- Nada se apaga (R10), nem para o dono do banco.
CREATE FUNCTION app.pagamento_sem_apagar() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION 'nao_apagavel' USING ERRCODE = '42501';
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_sem_apagar() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 6. Regras de transicao e de cada insercao/alteracao
-- ---------------------------------------------------------------------------------------------

-- mp_conexoes: so o que e de estado muda; a conta (empresa, id, usuario e ambiente) e imutavel.
CREATE FUNCTION app.mp_conexao_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_livres text[] := ARRAY['estado', 'ligada_por', 'ligada_em', 'problema', 'apagar_chave_em',
                           'atualizado_em'];
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - v_livres) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - v_livres) THEN
    RAISE EXCEPTION 'conexao_imutavel' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.mp_conexao_transicao() FROM PUBLIC;

-- cobrancas: INSERT so nasce 'criando', para um proposto do link ou da secretaria do mesmo valor,
-- com conta ligada.
CREATE FUNCTION app.cobranca_antes_de_inserir() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_link CONSTANT uuid := '00000000-0000-4000-8000-000000000001';
  c_secretaria CONSTANT uuid := '00000000-0000-4000-8000-000000000002';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  v_agendamento public.agendamentos;
BEGIN
  SELECT a.* INTO v_agendamento FROM public.agendamentos a
   WHERE a.empresa_id = NEW.empresa_id AND a.id = NEW.agendamento_id;
  IF NOT FOUND OR v_agendamento.status <> 'proposto'
     OR v_agendamento.preco_centavos <> NEW.valor_centavos
     OR NOT ((v_ator = c_link AND v_agendamento.origem = 'link')
             OR (v_ator = c_secretaria AND v_agendamento.origem = 'secretaria'))
     OR NEW.estado <> 'criando' THEN
    RAISE EXCEPTION 'cobranca_invalida' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.mp_conexoes m
     WHERE m.empresa_id = NEW.empresa_id AND m.id = NEW.conexao_id AND m.estado = 'ligada') THEN
    RAISE EXCEPTION 'cobranca_invalida' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.cobranca_antes_de_inserir() FROM PUBLIC;

-- cobrancas: imutaveis; checkout nao muda depois de preenchido; contadores so sobem; e as
-- transicoes de estado (criando -> aguardando | encerrada; aguardando -> encerrada; qualquer -> paga).
CREATE FUNCTION app.cobranca_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_livres text[] := ARRAY['estado', 'checkout_id', 'checkout_url', 'conferir_em', 'conferencias',
                           'falhas', 'conferindo_ate', 'avisos_seq', 'consultada_em',
                           'atualizado_em'];
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - v_livres) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - v_livres) THEN
    RAISE EXCEPTION 'cobranca_imutavel' USING ERRCODE = '23514';
  END IF;
  IF (OLD.checkout_id IS NOT NULL AND NEW.checkout_id IS DISTINCT FROM OLD.checkout_id)
     OR (OLD.checkout_url IS NOT NULL AND NEW.checkout_url IS DISTINCT FROM OLD.checkout_url)
     OR NEW.avisos_seq < OLD.avisos_seq
     OR NEW.conferencias < OLD.conferencias THEN
    RAISE EXCEPTION 'cobranca_imutavel' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado IS DISTINCT FROM OLD.estado THEN
    IF NEW.estado = 'paga' THEN
      -- Qualquer estado vai a paga, mas so com o pagamento que confirmou (gravado antes, na mesma
      -- transacao).
      IF NOT EXISTS (
           SELECT 1 FROM public.pagamentos p
            WHERE p.empresa_id = NEW.empresa_id AND p.cobranca_id = NEW.id
              AND p.destino = 'confirmou') THEN
        RAISE EXCEPTION 'cobranca_imutavel' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD.estado = 'criando' AND NEW.estado IN ('aguardando', 'encerrada') THEN
      NULL;
    ELSIF OLD.estado = 'aguardando' AND NEW.estado = 'encerrada' THEN
      -- So encerra depois de uma consulta com sucesso, posterior ao ultimo ponto da conferencia
      -- (1485 minutos = 24 h 45 min, o ultimo de CONFERENCIAS_MIN).
      IF NEW.consultada_em IS NULL
         OR NEW.consultada_em < NEW.criado_em + interval '1485 minutes' THEN
        RAISE EXCEPTION 'cobranca_imutavel' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'cobranca_imutavel' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.cobranca_transicao() FROM PUBLIC;

-- cobrancas_avisos: no maximo 20 por cobranca.
CREATE FUNCTION app.cobranca_aviso_limite() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF (SELECT count(*) FROM public.cobrancas_avisos v
       WHERE v.empresa_id = NEW.empresa_id AND v.cobranca_id = NEW.cobranca_id) >= 20 THEN
    RAISE EXCEPTION 'avisos_demais' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.cobranca_aviso_limite() FROM PUBLIC;

-- pagamentos: imutaveis; destino so sai de 'nenhum'; ao virar 'confirmou' (ou nascer assim): aprovado,
-- sem devolucao e do valor da cobranca; ao virar 'devolver': aprovado.
CREATE FUNCTION app.pagamento_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_livres text[] := ARRAY['situacao', 'devolvido_centavos', 'taxa_centavos', 'liquido_centavos',
                           'aprovado_em', 'destino', 'atualizado_em'];
  v_valor integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (pg_catalog.to_jsonb(NEW) - v_livres) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - v_livres)
       OR (OLD.destino <> 'nenhum' AND NEW.destino IS DISTINCT FROM OLD.destino) THEN
      RAISE EXCEPTION 'pagamento_invalido' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.destino = 'confirmou' AND (TG_OP = 'INSERT' OR OLD.destino <> 'confirmou') THEN
    SELECT c.valor_centavos INTO v_valor FROM public.cobrancas c
     WHERE c.empresa_id = NEW.empresa_id AND c.id = NEW.cobranca_id;
    IF NEW.situacao <> 'approved' OR NEW.devolvido_centavos <> 0
       OR v_valor IS NULL OR NEW.valor_centavos <> v_valor THEN
      RAISE EXCEPTION 'pagamento_invalido' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.destino = 'devolver' AND (TG_OP = 'INSERT' OR OLD.destino <> 'devolver') THEN
    IF NEW.situacao <> 'approved' THEN
      RAISE EXCEPTION 'pagamento_invalido' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_transicao() FROM PUBLIC;

-- devolucoes: nasce 'pendente' de pagamento com destino 'devolver'; imutaveis; 'feita' e final;
-- a pessoa so faz falhou -> pendente (rodada + 1) ou mexe em proxima_em.
CREATE FUNCTION app.devolucao_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_pagamento CONSTANT uuid := '00000000-0000-4000-8000-000000000004';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  v_livres text[] := ARRAY['estado', 'rodada', 'tentativas', 'proxima_em', 'enviando_ate',
                           'mp_devolucao', 'erro', 'atualizado_em'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.estado <> 'pendente' OR NOT EXISTS (
         SELECT 1 FROM public.pagamentos p
          WHERE p.empresa_id = NEW.empresa_id AND p.id = NEW.pagamento_id
            AND p.destino = 'devolver' AND p.valor_centavos = NEW.valor_centavos) THEN
      RAISE EXCEPTION 'devolucao_invalida' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - v_livres) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - v_livres)
     OR OLD.estado = 'feita' THEN
    RAISE EXCEPTION 'devolucao_invalida' USING ERRCODE = '23514';
  END IF;
  IF v_ator IS DISTINCT FROM c_pagamento THEN
    -- Pessoa da empresa: so falhou -> pendente (rodada + 1), ou so mudar proxima_em.
    IF NOT (
         (OLD.estado = 'falhou' AND NEW.estado = 'pendente' AND NEW.rodada = OLD.rodada + 1
          AND (pg_catalog.to_jsonb(NEW) - ARRAY['estado', 'rodada', 'proxima_em', 'atualizado_em'])
            = (pg_catalog.to_jsonb(OLD) - ARRAY['estado', 'rodada', 'proxima_em', 'atualizado_em']))
         OR (NEW.estado = OLD.estado AND NEW.rodada = OLD.rodada
          AND (pg_catalog.to_jsonb(NEW) - ARRAY['proxima_em', 'atualizado_em'])
            = (pg_catalog.to_jsonb(OLD) - ARRAY['proxima_em', 'atualizado_em']))
       ) THEN
      RAISE EXCEPTION 'devolucao_invalida' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.devolucao_transicao() FROM PUBLIC;

-- Agendamentos: transicoes do pagamento (secao 3 do plano). Substitui a versao da 1.3a: o
-- confirmado passa a sair de proposto/expirado so com pagamento, o expirado so com a reserva vencida,
-- e o pagamento nunca cancela nem remarca.
CREATE OR REPLACE FUNCTION app.agendamento_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_pagamento CONSTANT uuid := '00000000-0000-4000-8000-000000000004';
  v_livres text[] := ARRAY['status', 'motivo_cancelamento', 'encerrado_em', 'atualizado_em'];
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  v_motivo text;
  v_cobranca public.cobrancas;
BEGIN
  -- 1. So o status (e o que ele leva junto) muda.
  IF (pg_catalog.to_jsonb(NEW) - v_livres) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - v_livres) THEN
    RAISE EXCEPTION 'agendamento_imutavel' USING ERRCODE = '23514';
  END IF;

  -- 2. Confirmar (vindo de proposto ou de expirado): so o pagamento, e so com pagamento aprovado
  -- do valor certo. Vindo de expirado, antes trava o profissional e confere a agenda de novo.
  IF OLD.status IN ('proposto', 'expirado') AND NEW.status = 'confirmado' THEN
    IF v_ator IS DISTINCT FROM c_pagamento THEN
      RAISE EXCEPTION 'confirmacao_so_com_pagamento' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.cobrancas c
        JOIN public.pagamentos p ON p.empresa_id = c.empresa_id AND p.cobranca_id = c.id
       WHERE c.empresa_id = NEW.empresa_id AND c.agendamento_id = NEW.id
         AND p.destino = 'confirmou' AND p.situacao = 'approved'
         AND p.devolvido_centavos = 0 AND p.valor_centavos = NEW.preco_centavos) THEN
      RAISE EXCEPTION 'pagamento_nao_confere' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'expirado' THEN
      PERFORM 1 FROM public.profissionais p
       WHERE p.empresa_id = NEW.empresa_id AND p.id = NEW.profissional_id FOR UPDATE;
      v_motivo := app.motivo_fora_da_agenda(NEW.profissional_id, NEW.periodo, NEW.id);
      IF v_motivo IN ('profissional_inativo', 'fora_do_funcionamento') THEN
        RAISE EXCEPTION '%', v_motivo USING ERRCODE = '23514';
      ELSIF v_motivo IN ('sobre_bloqueio', 'ocupado') THEN
        RAISE EXCEPTION '%', v_motivo USING ERRCODE = '23P01';
      END IF;
    END IF;
    NEW.encerrado_em := NULL;
    RETURN NEW;
  END IF;

  -- 3. Expirar (proposto -> expirado): so o pagamento, e so com a reserva vencida (ou sem checkout).
  IF OLD.status = 'proposto' AND NEW.status = 'expirado' THEN
    IF v_ator IS DISTINCT FROM c_pagamento THEN
      RAISE EXCEPTION 'expiracao_so_pelo_pagamento' USING ERRCODE = '42501';
    END IF;
    SELECT c.* INTO v_cobranca FROM public.cobrancas c
     WHERE c.empresa_id = NEW.empresa_id AND c.agendamento_id = NEW.id;
    IF NOT FOUND
       OR NOT (pg_catalog.clock_timestamp() >= v_cobranca.reserva_ate
               OR v_cobranca.estado = 'criando') THEN
      RAISE EXCEPTION 'reserva_ainda_vale' USING ERRCODE = '23514';
    END IF;
    NEW.encerrado_em := pg_catalog.now();
    RETURN NEW;
  END IF;

  -- 4. Cancelar ou remarcar (de proposto ou de confirmado): nunca o pagamento.
  IF (OLD.status = 'proposto' AND NEW.status = 'cancelado')
     OR (OLD.status = 'confirmado' AND NEW.status IN ('cancelado', 'remarcado')) THEN
    IF v_ator IS NOT DISTINCT FROM c_pagamento THEN
      RAISE EXCEPTION 'ator_pagamento_fora_do_pagamento' USING ERRCODE = '42501';
    END IF;
    NEW.encerrado_em := pg_catalog.now();
    RETURN NEW;
  END IF;

  -- 5. Todo o resto (proposto -> remarcado, expirado -> cancelado, ficar igual...) e imutavel.
  RAISE EXCEPTION 'agendamento_imutavel' USING ERRCODE = '23514';
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_transicao() FROM PUBLIC;

-- Agendamentos: proposto so nasce do link ou da secretaria (com origem igual), de servico que cobra
-- online e sem remarcacao; confirmado do link ou da secretaria em servico que cobra online recusa
-- (a R22 no banco: mesmo um defeito no codigo nao marca de graca); o pagamento nao marca nada.
CREATE FUNCTION app.agendamento_pagamento() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_link CONSTANT uuid := '00000000-0000-4000-8000-000000000001';
  c_secretaria CONSTANT uuid := '00000000-0000-4000-8000-000000000002';
  c_pagamento CONSTANT uuid := '00000000-0000-4000-8000-000000000004';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  v_cobra boolean;
BEGIN
  IF v_ator IS NOT DISTINCT FROM c_pagamento THEN
    RAISE EXCEPTION 'ator_pagamento_nao_marca' USING ERRCODE = '42501';
  END IF;
  SELECT s.cobrar_online INTO v_cobra FROM public.servicos s
   WHERE s.empresa_id = NEW.empresa_id AND s.id = NEW.servico_id;
  v_cobra := coalesce(v_cobra, false);

  IF NEW.status = 'proposto' THEN
    IF NOT ((v_ator IS NOT DISTINCT FROM c_link AND NEW.origem = 'link')
            OR (v_ator IS NOT DISTINCT FROM c_secretaria AND NEW.origem = 'secretaria'))
       OR NEW.remarcado_de_id IS NOT NULL OR NOT v_cobra THEN
      RAISE EXCEPTION 'proposto_invalido' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status = 'confirmado' AND NEW.remarcado_de_id IS NULL AND v_cobra
        AND (v_ator IS NOT DISTINCT FROM c_link OR v_ator IS NOT DISTINCT FROM c_secretaria) THEN
    RAISE EXCEPTION 'servico_exige_pagamento' USING ERRCODE = '42501',
      CONSTRAINT = 'servico_exige_pagamento';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_pagamento() FROM PUBLIC;

-- Agendamentos: a exclusao do banco e a confirmacao de proposto/expirado; o gatilho adiado abaixo
-- so confere que todo proposto tem cobranca no COMMIT.
CREATE FUNCTION app.agendamento_proposto_tem_cobranca() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.cobrancas c
     WHERE c.empresa_id = NEW.empresa_id AND c.agendamento_id = NEW.id) THEN
    RAISE EXCEPTION 'proposto_sem_cobranca' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_proposto_tem_cobranca() FROM PUBLIC;

-- Pagamentos com destino: no COMMIT, o confirmou precisa de um agendamento confirmado; o devolver
-- precisa de uma devolucao. Em UPDATE que nao muda o destino, nada a conferir: o dono pode ter
-- cancelado o atendimento pago depois, e atualizar a taxa ou a situacao nao pode falhar por isso.
CREATE FUNCTION app.pagamento_destino_cumprido() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.destino IS NOT DISTINCT FROM OLD.destino THEN
    RETURN NULL;
  END IF;
  IF NEW.destino = 'confirmou' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.cobrancas c
        JOIN public.agendamentos a ON a.empresa_id = c.empresa_id AND a.id = c.agendamento_id
       WHERE c.empresa_id = NEW.empresa_id AND c.id = NEW.cobranca_id
         AND a.status = 'confirmado') THEN
      RAISE EXCEPTION 'destino_sem_efeito' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.destino = 'devolver' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.devolucoes d
       WHERE d.empresa_id = NEW.empresa_id AND d.pagamento_id = NEW.id) THEN
      RAISE EXCEPTION 'destino_sem_efeito' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_destino_cumprido() FROM PUBLIC;

-- Agendamentos ligados a uma cobranca: o gatilho de guarda de 'agendamento_gestao_valida' passa a
-- aceitar o proposto (o link ja gera o codigo de gestao na hora de marcar).
CREATE OR REPLACE FUNCTION app.agendamento_gestao_valida() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_link CONSTANT uuid := '00000000-0000-4000-8000-000000000001';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF v_ator IS DISTINCT FROM c_link OR NOT EXISTS (
    SELECT 1 FROM public.agendamentos a
     WHERE a.empresa_id = NEW.empresa_id AND a.id = NEW.agendamento_id
       AND a.origem = 'link' AND a.status IN ('proposto', 'confirmado')
  ) THEN
    RAISE EXCEPTION 'gestao_invalida' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

-- financeiro: o ator de pagamento tambem nao grava la (a B3 abre a excecao com regra propria).
CREATE OR REPLACE FUNCTION app.financeiro_ator_pessoa() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid IN (
       '00000000-0000-4000-8000-000000000001'::uuid,
       '00000000-0000-4000-8000-000000000002'::uuid,
       '00000000-0000-4000-8000-000000000004'::uuid) THEN
    RAISE EXCEPTION 'ator_de_sistema_no_financeiro' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Espelhos em plataforma (SECURITY DEFINER; so NEW e OLD, nunca leem tabela de public)
-- ---------------------------------------------------------------------------------------------
-- O espelho nao le public: com FORCE RLS, o resultado dependeria do contexto da transacao. Por isso
-- os valores vem so de NEW/OLD. Cada funcao mantem as tarefas que o laco da B1 le (plataforma).

CREATE FUNCTION app.pagamento_espelho_cobranca() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  INSERT INTO plataforma.cobrancas_referencia (referencia, empresa_id, cobranca_id)
  VALUES (NEW.referencia, NEW.empresa_id, NEW.id);
  INSERT INTO plataforma.tarefas_pagamento (tarefa, id, empresa_id, vence_em)
  VALUES ('liberar', NEW.agendamento_id, NEW.empresa_id, NEW.reserva_ate)
  ON CONFLICT (tarefa, id) DO UPDATE
    SET empresa_id = EXCLUDED.empresa_id, vence_em = EXCLUDED.vence_em;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_espelho_cobranca() FROM PUBLIC;

CREATE FUNCTION app.pagamento_espelho_conferir() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.conferir_em IS NULL THEN
    DELETE FROM plataforma.tarefas_pagamento t WHERE t.tarefa = 'conferir' AND t.id = NEW.id;
  ELSE
    INSERT INTO plataforma.tarefas_pagamento (tarefa, id, empresa_id, vence_em)
    VALUES ('conferir', NEW.id, NEW.empresa_id, greatest(NEW.conferir_em, NEW.conferindo_ate))
    ON CONFLICT (tarefa, id) DO UPDATE
      SET empresa_id = EXCLUDED.empresa_id, vence_em = EXCLUDED.vence_em;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_espelho_conferir() FROM PUBLIC;

CREATE FUNCTION app.pagamento_espelho_agendamento() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  DELETE FROM plataforma.tarefas_pagamento t WHERE t.tarefa = 'liberar' AND t.id = NEW.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_espelho_agendamento() FROM PUBLIC;

CREATE FUNCTION app.pagamento_espelho_devolucao() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.estado = 'pendente' THEN
    INSERT INTO plataforma.tarefas_pagamento (tarefa, id, empresa_id, vence_em)
    VALUES ('devolver', NEW.id, NEW.empresa_id, greatest(NEW.proxima_em, NEW.enviando_ate))
    ON CONFLICT (tarefa, id) DO UPDATE
      SET empresa_id = EXCLUDED.empresa_id, vence_em = EXCLUDED.vence_em;
  ELSE
    DELETE FROM plataforma.tarefas_pagamento t WHERE t.tarefa = 'devolver' AND t.id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_espelho_devolucao() FROM PUBLIC;

CREATE FUNCTION app.pagamento_espelho_chave() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.acesso IS NOT NULL THEN
    INSERT INTO plataforma.tarefas_pagamento (tarefa, id, empresa_id, vence_em)
    VALUES ('renovar', NEW.conexao_id, NEW.empresa_id,
            greatest(NEW.expira_em - interval '30 days', NEW.renovando_ate))
    ON CONFLICT (tarefa, id) DO UPDATE
      SET empresa_id = EXCLUDED.empresa_id, vence_em = EXCLUDED.vence_em;
  ELSE
    DELETE FROM plataforma.tarefas_pagamento t WHERE t.tarefa = 'renovar' AND t.id = NEW.conexao_id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_espelho_chave() FROM PUBLIC;

CREATE FUNCTION app.pagamento_espelho_conexao() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.estado = 'encerrando' THEN
    INSERT INTO plataforma.tarefas_pagamento (tarefa, id, empresa_id, vence_em)
    VALUES ('apagar_chave', NEW.id, NEW.empresa_id, NEW.apagar_chave_em)
    ON CONFLICT (tarefa, id) DO UPDATE
      SET empresa_id = EXCLUDED.empresa_id, vence_em = EXCLUDED.vence_em;
  ELSE
    DELETE FROM plataforma.tarefas_pagamento t WHERE t.tarefa = 'apagar_chave' AND t.id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_espelho_conexao() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 8. plataforma: indice minimo fora da RLS (so ids, sem dado de empresa)
-- ---------------------------------------------------------------------------------------------

-- Cada cobranca, pela referencia que o MP devolve no aviso. A referencia e unica no mundo; sem
-- isso o aviso nao acha a empresa (a RLS esconderia a linha de quem nao esta no contexto).
CREATE TABLE plataforma.cobrancas_referencia (
  referencia text PRIMARY KEY,
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  cobranca_id uuid NOT NULL,
  CONSTRAINT cobrancas_referencia_formato CHECK (referencia ~ '^[A-Za-z0-9_-]{22}$')
);

-- A fila de tarefas de pagamento que o laco le: quem, o que, e quando vence. Sem nenhum valor.
CREATE TABLE plataforma.tarefas_pagamento (
  tarefa text NOT NULL,
  id uuid NOT NULL,
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  vence_em timestamptz NOT NULL,
  PRIMARY KEY (tarefa, id),
  CONSTRAINT tarefas_pagamento_tarefa_valida CHECK (
    tarefa IN ('liberar', 'conferir', 'devolver', 'renovar', 'apagar_chave'))
);
CREATE INDEX tarefas_pagamento_vence_idx ON plataforma.tarefas_pagamento (vence_em);

-- Acha a empresa de uma cobranca pela referencia (so ids).
CREATE FUNCTION plataforma.empresa_da_cobranca(p_referencia text)
  RETURNS TABLE (empresa_id uuid, cobranca_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  RETURN QUERY
    SELECT r.empresa_id, r.cobranca_id
      FROM plataforma.cobrancas_referencia r
     WHERE r.referencia = p_referencia;
END
$$;
REVOKE ALL ON FUNCTION plataforma.empresa_da_cobranca(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plataforma.empresa_da_cobranca(text) TO zapat_app;

-- Tarefas vencidas, das que o laco pediu (so ids; nunca dado). VOLATILE: clock_timestamp() muda na
-- mesma transacao. Limite fora de 1 a 500 (ou nulo) e recusado.
CREATE FUNCTION plataforma.pagamentos_a_fazer(p_tarefas text[], p_limite integer)
  RETURNS TABLE (tarefa text, id uuid, empresa_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'parametro_invalido' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT t.tarefa, t.id, t.empresa_id
      FROM plataforma.tarefas_pagamento t
     WHERE t.tarefa = ANY (p_tarefas) AND t.vence_em <= pg_catalog.clock_timestamp()
     ORDER BY t.vence_em, t.id
     LIMIT p_limite;
END
$$;
REVOKE ALL ON FUNCTION plataforma.pagamentos_a_fazer(text[], integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plataforma.pagamentos_a_fazer(text[], integer) TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 9. Gatilhos das tabelas (a ordem de nome importa: o de ator vem antes do de regra)
-- ---------------------------------------------------------------------------------------------

-- mp_conexoes
CREATE TRIGGER mp_conexoes_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.mp_conexoes
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER mp_conexoes_1_ator BEFORE INSERT OR UPDATE ON public.mp_conexoes
  FOR EACH ROW EXECUTE FUNCTION app.recusa_link_e_secretaria();
CREATE TRIGGER mp_conexoes_1_transicao BEFORE UPDATE ON public.mp_conexoes
  FOR EACH ROW EXECUTE FUNCTION app.mp_conexao_transicao();
CREATE TRIGGER mp_conexoes_2_atualizado_em BEFORE UPDATE ON public.mp_conexoes
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER mp_conexoes_3_sem_apagar BEFORE DELETE ON public.mp_conexoes
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_sem_apagar();
CREATE TRIGGER mp_conexoes_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.mp_conexoes
  FOR EACH ROW EXECUTE FUNCTION app.auditar();
CREATE TRIGGER mp_conexoes_espelho AFTER INSERT OR UPDATE ON public.mp_conexoes
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_espelho_conexao();

-- mp_chaves (sem auditoria: e credencial)
CREATE TRIGGER mp_chaves_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.mp_chaves
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER mp_chaves_1_ator BEFORE INSERT OR UPDATE ON public.mp_chaves
  FOR EACH ROW EXECUTE FUNCTION app.recusa_link_e_secretaria();
CREATE TRIGGER mp_chaves_2_atualizado_em BEFORE UPDATE ON public.mp_chaves
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER mp_chaves_3_sem_apagar BEFORE DELETE ON public.mp_chaves
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_sem_apagar();
CREATE TRIGGER mp_chaves_espelho AFTER INSERT OR UPDATE ON public.mp_chaves
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_espelho_chave();

-- cobrancas
CREATE TRIGGER cobrancas_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER cobrancas_1_ator BEFORE INSERT OR UPDATE ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.cobranca_ator();
CREATE TRIGGER cobrancas_1_inserir BEFORE INSERT ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.cobranca_antes_de_inserir();
CREATE TRIGGER cobrancas_2_transicao BEFORE UPDATE ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.cobranca_transicao();
CREATE TRIGGER cobrancas_2_atualizado_em BEFORE UPDATE ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER cobrancas_3_sem_apagar BEFORE DELETE ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_sem_apagar();
CREATE TRIGGER cobrancas_auditoria_insert AFTER INSERT ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.auditar();
CREATE TRIGGER cobrancas_auditoria_estado AFTER UPDATE ON public.cobrancas
  FOR EACH ROW WHEN (OLD.estado IS DISTINCT FROM NEW.estado)
  EXECUTE FUNCTION app.auditar();
CREATE TRIGGER cobrancas_espelho_liberar AFTER INSERT ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_espelho_cobranca();
CREATE TRIGGER cobrancas_espelho_conferir AFTER INSERT OR UPDATE ON public.cobrancas
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_espelho_conferir();

-- cobrancas_avisos (sem auditoria, sem atualizado_em)
CREATE TRIGGER cobrancas_avisos_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.cobrancas_avisos
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER cobrancas_avisos_1_ator BEFORE INSERT OR UPDATE ON public.cobrancas_avisos
  FOR EACH ROW EXECUTE FUNCTION app.so_pagamento();
CREATE TRIGGER cobrancas_avisos_1_limite BEFORE INSERT ON public.cobrancas_avisos
  FOR EACH ROW EXECUTE FUNCTION app.cobranca_aviso_limite();
CREATE TRIGGER cobrancas_avisos_3_sem_apagar BEFORE DELETE ON public.cobrancas_avisos
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_sem_apagar();

-- pagamentos
CREATE TRIGGER pagamentos_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.pagamentos
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER pagamentos_1_ator BEFORE INSERT OR UPDATE ON public.pagamentos
  FOR EACH ROW EXECUTE FUNCTION app.so_pagamento();
CREATE TRIGGER pagamentos_2_transicao BEFORE INSERT OR UPDATE ON public.pagamentos
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_transicao();
CREATE TRIGGER pagamentos_2_atualizado_em BEFORE UPDATE ON public.pagamentos
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER pagamentos_3_sem_apagar BEFORE DELETE ON public.pagamentos
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_sem_apagar();
CREATE TRIGGER pagamentos_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.pagamentos
  FOR EACH ROW EXECUTE FUNCTION app.auditar();
CREATE CONSTRAINT TRIGGER pagamentos_destino_cumprido AFTER INSERT OR UPDATE ON public.pagamentos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.destino <> 'nenhum')
  EXECUTE FUNCTION app.pagamento_destino_cumprido();

-- devolucoes
CREATE TRIGGER devolucoes_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.devolucoes
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER devolucoes_1_ator BEFORE INSERT OR UPDATE ON public.devolucoes
  FOR EACH ROW EXECUTE FUNCTION app.devolucao_ator();
CREATE TRIGGER devolucoes_2_transicao BEFORE INSERT OR UPDATE ON public.devolucoes
  FOR EACH ROW EXECUTE FUNCTION app.devolucao_transicao();
CREATE TRIGGER devolucoes_2_atualizado_em BEFORE UPDATE ON public.devolucoes
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER devolucoes_3_sem_apagar BEFORE DELETE ON public.devolucoes
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_sem_apagar();
CREATE TRIGGER devolucoes_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.devolucoes
  FOR EACH ROW EXECUTE FUNCTION app.auditar();
CREATE TRIGGER devolucoes_espelho AFTER INSERT OR UPDATE ON public.devolucoes
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_espelho_devolucao();

-- agendamentos: proposto e expirado, o pagamento e o espelho de 'liberar'
CREATE TRIGGER agendamentos_3_pagamento BEFORE INSERT ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.agendamento_pagamento();
CREATE TRIGGER agendamentos_4_espelho AFTER UPDATE ON public.agendamentos
  FOR EACH ROW WHEN (OLD.status = 'proposto' AND NEW.status <> 'proposto')
  EXECUTE FUNCTION app.pagamento_espelho_agendamento();
CREATE CONSTRAINT TRIGGER agendamentos_proposto_com_cobranca AFTER INSERT ON public.agendamentos
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'proposto')
  EXECUTE FUNCTION app.agendamento_proposto_tem_cobranca();

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
