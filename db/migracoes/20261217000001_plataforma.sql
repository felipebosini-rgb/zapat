-- migrate:up

-- Schema "plataforma": dados GLOBAIS de acesso (contas, sessoes, tokens, tentativas, eventos).
-- Fica FORA da RLS por empresa de proposito: uma conta existe antes de haver contexto de empresa
-- (login) e o administrador Axiordos nao pertence a nenhuma. Em troca:
--   * zapat_app NAO recebe nenhum privilegio de tabela ou sequencia neste schema (so USAGE);
--   * todo acesso da aplicacao e por funcoes SECURITY DEFINER estreitas, dono zapat_owner,
--     SET search_path = pg_catalog, nomes qualificados, REVOKE ALL FROM PUBLIC e
--     GRANT EXECUTE so a zapat_app (somente nas funcoes de interface; as internas ficam sem).
-- Os testes C2/C3/C4 (test/plataforma-catalogo.test.ts) garantem essas regras.
CREATE SCHEMA plataforma;
REVOKE ALL ON SCHEMA plataforma FROM PUBLIC;
GRANT USAGE ON SCHEMA plataforma TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------------------------

CREATE TABLE plataforma.contas (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  email text NOT NULL,
  nome text NOT NULL,
  papel text NOT NULL,
  empresa_id uuid REFERENCES public.empresas (id),
  -- NULL = convite pendente (conta sem senha definida). Nunca texto puro (R9).
  senha_hash text,
  ativo boolean NOT NULL DEFAULT true,
  senha_alterada_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contas_email_key UNIQUE (email),
  CONSTRAINT contas_email_normalizado CHECK (
    email = lower(btrim(email)) AND email LIKE '_%@_%' AND length(email) <= 254),
  CONSTRAINT contas_nome_valido CHECK (btrim(nome) <> '' AND length(nome) <= 200),
  CONSTRAINT contas_papel_valido CHECK (papel IN ('admin_axiordos', 'dono', 'funcionario')),
  -- Admin Axiordos nao tem empresa; dono e funcionario tem uma (1 e-mail = 1 conta = 1 empresa).
  CONSTRAINT contas_papel_empresa CHECK ((papel = 'admin_axiordos') = (empresa_id IS NULL)),
  -- R9: so o hash Argon2id em formato PHC (nao basta o prefixo: rejeita texto puro mesmo do dono).
  CONSTRAINT contas_senha_hash_argon2id CHECK (
    senha_hash IS NULL OR (
      length(senha_hash) <= 255
      AND senha_hash ~ '^\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$'))
);
CREATE INDEX contas_empresa_idx ON plataforma.contas (empresa_id);

-- Espelho global das empresas criadas pelo admin (a lista do admin nao depende de contexto de RLS).
CREATE TABLE plataforma.empresas (
  id uuid PRIMARY KEY REFERENCES public.empresas (id),
  nome_cadastro text NOT NULL,
  criada_em timestamptz NOT NULL DEFAULT now(),
  criada_por uuid NOT NULL REFERENCES plataforma.contas (id)
);

CREATE TABLE plataforma.sessoes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  conta_id uuid NOT NULL REFERENCES plataforma.contas (id),
  -- SHA-256 do token do cookie (32 bytes). O token em si nunca chega ao banco.
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  criada_em timestamptz NOT NULL DEFAULT now(),
  ultimo_uso_em timestamptz NOT NULL DEFAULT now(),
  -- Fim absoluto da sessao (criada_em + limite total do papel; veja plataforma.limites_sessao).
  expira_em timestamptz NOT NULL,
  revogada_em timestamptz,
  empresa_atuacao_id uuid REFERENCES public.empresas (id),
  ip inet,
  user_agent text CHECK (length(user_agent) <= 256)
);
CREATE INDEX sessoes_conta_idx ON plataforma.sessoes (conta_id);
CREATE INDEX sessoes_expira_idx ON plataforma.sessoes (expira_em);

CREATE TABLE plataforma.tokens_redefinicao (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  conta_id uuid NOT NULL REFERENCES plataforma.contas (id),
  -- SHA-256 do token do link (32 bytes). O token em claro nunca chega ao banco.
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  criado_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL,
  usado_em timestamptz,
  invalidado_em timestamptz,
  ip_pedido inet,
  -- Validade maxima de 30 minutos (premissas, secao 6).
  CONSTRAINT tokens_redefinicao_validade CHECK (expira_em <= criado_em + interval '30 minutes')
);
CREATE INDEX tokens_redefinicao_conta_idx ON plataforma.tokens_redefinicao (conta_id, criado_em);
CREATE INDEX tokens_redefinicao_ip_idx ON plataforma.tokens_redefinicao (ip_pedido, criado_em);

-- Cada linha e uma tentativa de login RESERVADA (plataforma.reservar_tentativa_login) ANTES de a
-- senha ser conferida. Se a senha confere, abrir_sessao apaga a reserva; se nao, ela fica e conta
-- como falha. Assim o limite vale mesmo com varios pedidos simultaneos (ver docs/banco.md).
CREATE TABLE plataforma.tentativas_login (
  -- Aleatorio (nao uuidv7): e a "senha" para liberar a reserva em abrir_sessao.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SHA-256 do e-mail normalizado (o e-mail em si nao e guardado aqui; vale para e-mail inexistente).
  chave bytea NOT NULL CHECK (octet_length(chave) = 32),
  ip inet NOT NULL,
  momento timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tentativas_login_chave_idx ON plataforma.tentativas_login (chave, momento);
CREATE INDEX tentativas_login_ip_idx ON plataforma.tentativas_login (ip, momento);
-- Limpeza das linhas com mais de 1 dia (feita a cada reserva) sem varrer a tabela.
CREATE INDEX tentativas_login_momento_idx ON plataforma.tentativas_login (momento);

CREATE TABLE plataforma.eventos_acesso (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  momento timestamptz NOT NULL DEFAULT now(),
  tipo text NOT NULL,
  conta_id uuid,
  empresa_id uuid,
  ip inet,
  -- Sem segredo: nunca senha, token, hash ou e-mail de conta inexistente.
  detalhe jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX eventos_acesso_momento_idx ON plataforma.eventos_acesso (momento);

-- ---------------------------------------------------------------------------------------------
-- Funcoes internas (sem EXECUTE para zapat_app; chamadas apenas por outras funcoes definer)
-- ---------------------------------------------------------------------------------------------

-- Tempos de sessao por papel. Unico lugar onde ficam. Mudar aqui vale para sessoes ja abertas
-- quanto ao limite ocioso (calculado na leitura); o limite total e gravado em sessoes.expira_em.
--   dono / funcionario: 3 dias sem uso, 14 dias no total
--   admin_axiordos:     2 horas sem uso, 12 horas no total
CREATE FUNCTION plataforma.limites_sessao(p_papel text, OUT ocioso interval, OUT total interval)
  LANGUAGE sql IMMUTABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
    SELECT CASE WHEN p_papel = 'admin_axiordos' THEN interval '2 hours' ELSE interval '3 days' END,
           CASE WHEN p_papel = 'admin_axiordos' THEN interval '12 hours' ELSE interval '14 days' END
  $$;

-- Sessao valida: nao revogada, dentro do limite total, dentro do limite ocioso, conta ativa.
CREATE FUNCTION plataforma.sessao_valida(p_token_hash bytea)
  RETURNS TABLE (
    sessao_id uuid, conta_id uuid, email text, nome text, papel text, empresa_id uuid,
    empresa_atuacao_id uuid, criada_em timestamptz, ultimo_uso_em timestamptz,
    expira_em timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
    SELECT s.id, c.id, c.email, c.nome, c.papel, c.empresa_id, s.empresa_atuacao_id,
           s.criada_em, s.ultimo_uso_em, s.expira_em
      FROM plataforma.sessoes s
      JOIN plataforma.contas c ON c.id = s.conta_id
      CROSS JOIN LATERAL plataforma.limites_sessao(c.papel) l
     WHERE s.token_hash = p_token_hash
       AND s.revogada_em IS NULL
       AND c.ativo
       AND now() < s.expira_em
       AND now() < s.ultimo_uso_em + l.ocioso
  $$;

-- Exige sessao valida de administrador Axiordos; devolve o id da conta. Senao: 42501.
CREATE FUNCTION plataforma.admin_da_sessao(p_token_hash bytea) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_conta uuid;
BEGIN
  SELECT sv.conta_id INTO v_conta
    FROM plataforma.sessao_valida(p_token_hash) sv
   WHERE sv.papel = 'admin_axiordos';
  IF v_conta IS NULL THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;
  RETURN v_conta;
END
$$;

-- A empresa existe? public.empresas tem FORCE RLS (ate o dono precisa de contexto), entao a
-- funcao define o contexto da empresa consultada e RESTAURA o valor anterior de app.empresa_id
-- antes de sair (nenhum contexto vaza para quem chamou). Nao da para usar SET app.empresa_id na
-- definicao da funcao: o PostgreSQL recusa parametro personalizado ali para quem nao e superusuario.
CREATE FUNCTION plataforma.empresa_existe(p_empresa_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
  v_existe boolean;
BEGIN
  IF p_empresa_id IS NULL THEN
    RETURN false;
  END IF;
  PERFORM pg_catalog.set_config('app.empresa_id', p_empresa_id::text, true);
  v_existe := EXISTS (SELECT 1 FROM public.empresas e WHERE e.id = p_empresa_id);
  PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  RETURN v_existe;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Funcoes de interface (EXECUTE para zapat_app)
-- ---------------------------------------------------------------------------------------------

-- Login: so os campos necessarios para verificar a senha. E-mail normalizado como no CHECK.
CREATE FUNCTION plataforma.credencial_para_login(p_email text)
  RETURNS TABLE (conta_id uuid, senha_hash text, papel text, empresa_id uuid, ativo boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
    SELECT c.id, c.senha_hash, c.papel, c.empresa_id, c.ativo
      FROM plataforma.contas c
     WHERE c.email = lower(btrim(p_email))
  $$;

-- Forca bruta, de forma ATOMICA: reserva a tentativa ANTES de a aplicacao conferir a senha.
-- Dentro de uma unica transacao, com pg_advisory_xact_lock por chave (e-mail) e por IP (sempre
-- nesta ordem, para nao haver deadlock), conta as tentativas dos ultimos 15 minutos (as
-- reservadas ainda em curso contam) e so insere a nova se couber: ate 10 por chave e 30 por IP.
-- Devolve o id da reserva, ou NULL se bloqueado (ai a aplicacao NAO confere a senha). IP ausente
-- tambem devolve NULL: falha fechada, nunca "sem limite". Pedidos simultaneos se enfileiram nos
-- locks, entao 30 pedidos de uma vez resultam em no maximo 10 conferencias de senha por e-mail.
-- Chave que nao e SHA-256 de 32 bytes: erro 23514 (CHECK da tabela).
CREATE FUNCTION plataforma.reservar_tentativa_login(p_chave bytea, p_ip inet) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_chave IS NULL OR p_ip IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('zapat:login:chave:' || pg_catalog.encode(p_chave, 'hex'), 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('zapat:login:ip:' || pg_catalog.host(p_ip), 0));
  DELETE FROM plataforma.tentativas_login t WHERE t.momento < now() - interval '1 day';
  IF (SELECT count(*) FROM plataforma.tentativas_login t
       WHERE t.chave = p_chave AND t.momento > now() - interval '15 minutes') >= 10
     OR (SELECT count(*) FROM plataforma.tentativas_login t
          WHERE t.ip = p_ip AND t.momento > now() - interval '15 minutes') >= 30 THEN
    RETURN NULL;
  END IF;
  INSERT INTO plataforma.tentativas_login (chave, ip) VALUES (p_chave, p_ip) RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- Registra o evento de falha de uma tentativa reservada (a reserva em si ja conta como falha;
-- ela so some se abrir_sessao der certo). Reserva desconhecida: nada.
CREATE FUNCTION plataforma.registrar_falha_login(
  p_tentativa_id uuid, p_conta_id uuid DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_ip inet;
BEGIN
  SELECT t.ip INTO v_ip FROM plataforma.tentativas_login t WHERE t.id = p_tentativa_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, ip) VALUES ('login_falhou', p_conta_id, v_ip);
END
$$;

-- Abre sessao para a conta (chamada depois de a senha ser verificada pela aplicacao).
-- p_hash_verificado: o hash contra o qual a aplicacao conferiu a senha. Sob FOR UPDATE da conta,
-- a sessao so abre se o hash gravado AINDA e esse: se a senha foi redefinida entre a conferencia
-- e agora (corrida login x redefinicao), nada e aberto e nada e gravado.
-- p_novo_hash_senha (opcional): rehash (parametros do Argon2 mudaram); so grava se o hash
-- atual ainda e o verificado. p_tentativa_id (opcional): a reserva de reservar_tentativa_login,
-- apagada no sucesso para nao contar como falha. Conta inexistente, inativa ou sem senha: nada.
-- O limite total vem de plataforma.limites_sessao(papel).
CREATE FUNCTION plataforma.abrir_sessao(
  p_conta_id uuid, p_token_hash bytea, p_ip inet, p_user_agent text,
  p_hash_verificado text, p_tentativa_id uuid DEFAULT NULL, p_novo_hash_senha text DEFAULT NULL)
  RETURNS TABLE (sessao_id uuid, conta_id uuid, papel text, empresa_id uuid, expira_em timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_conta plataforma.contas;
  v_total interval;
  v_id uuid;
  v_expira timestamptz;
BEGIN
  SELECT * INTO v_conta FROM plataforma.contas c WHERE c.id = p_conta_id FOR UPDATE;
  IF NOT FOUND OR NOT v_conta.ativo OR v_conta.senha_hash IS NULL
     OR p_hash_verificado IS NULL OR v_conta.senha_hash <> p_hash_verificado THEN
    RETURN;
  END IF;
  IF p_novo_hash_senha IS NOT NULL THEN
    UPDATE plataforma.contas c SET senha_hash = p_novo_hash_senha, atualizado_em = now()
     WHERE c.id = v_conta.id AND c.senha_hash = p_hash_verificado;
  END IF;
  SELECT l.total INTO v_total FROM plataforma.limites_sessao(v_conta.papel) l;
  v_expira := now() + v_total;
  INSERT INTO plataforma.sessoes (conta_id, token_hash, expira_em, ip, user_agent)
    VALUES (v_conta.id, p_token_hash, v_expira, p_ip, left(p_user_agent, 256))
    RETURNING id INTO v_id;
  IF p_tentativa_id IS NOT NULL THEN
    DELETE FROM plataforma.tentativas_login t WHERE t.id = p_tentativa_id;
  END IF;
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id, ip)
    VALUES ('login', v_conta.id, v_conta.empresa_id, p_ip);
  RETURN QUERY SELECT v_id, v_conta.id, v_conta.papel, v_conta.empresa_id, v_expira;
END
$$;

-- Sessao pelo hash do token. Nada se nao for valida (revogada, expirada, ociosa, conta inativa).
-- Atualiza ultimo_uso_em so se passaram mais de 5 minutos.
CREATE FUNCTION plataforma.sessao_por_token(p_token_hash bytea)
  RETURNS TABLE (
    sessao_id uuid, conta_id uuid, email text, nome text, papel text, empresa_id uuid,
    empresa_atuacao_id uuid, criada_em timestamptz, expira_em timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v record;
BEGIN
  SELECT * INTO v FROM plataforma.sessao_valida(p_token_hash);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v.ultimo_uso_em < now() - interval '5 minutes' THEN
    UPDATE plataforma.sessoes s SET ultimo_uso_em = now() WHERE s.id = v.sessao_id;
  END IF;
  RETURN QUERY SELECT v.sessao_id, v.conta_id, v.email, v.nome, v.papel, v.empresa_id,
                      v.empresa_atuacao_id, v.criada_em, v.expira_em;
END
$$;

-- Encerra (revoga) a sessao. Devolve true se havia uma sessao ativa para revogar.
CREATE FUNCTION plataforma.encerrar_sessao(p_token_hash bytea) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_conta uuid;
BEGIN
  UPDATE plataforma.sessoes s SET revogada_em = now()
   WHERE s.token_hash = p_token_hash AND s.revogada_em IS NULL
   RETURNING s.conta_id INTO v_conta;
  IF v_conta IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id) VALUES ('logout', v_conta);
  RETURN true;
END
$$;

-- Pedido ANONIMO de redefinicao (tela "esqueci minha senha"). Recebe so o HASH do token.
-- Devolve e-mail e nome para a aplicacao enviar o link, ou nada se: IP ausente (falha fechada:
-- sem IP nao ha limite por IP, entao nao ha pedido), conta inexistente/inativa, ja houve 3
-- pedidos da conta na ultima hora, ou 10 pedidos do IP na ultima hora.
-- Pedido aceito invalida os tokens anteriores ainda abertos. Validade: 30 minutos.
-- O convite de conta nova NAO passa por aqui: nasce dentro de criar_conta, sob sessao de admin.
CREATE FUNCTION plataforma.pedir_redefinicao(p_email text, p_token_hash bytea, p_ip inet)
  RETURNS TABLE (email text, nome text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_conta record;
BEGIN
  IF p_ip IS NULL THEN
    RETURN;
  END IF;
  SELECT c.id, c.email, c.nome INTO v_conta
    FROM plataforma.contas c
   WHERE c.email = lower(btrim(p_email)) AND c.ativo
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF (SELECT count(*) FROM plataforma.tokens_redefinicao t
       WHERE t.conta_id = v_conta.id AND t.criado_em > now() - interval '1 hour') >= 3 THEN
    INSERT INTO plataforma.eventos_acesso (tipo, conta_id, ip)
      VALUES ('redefinicao_limitada', v_conta.id, p_ip);
    RETURN;
  END IF;
  IF (SELECT count(*) FROM plataforma.tokens_redefinicao t
       WHERE t.ip_pedido = p_ip AND t.criado_em > now() - interval '1 hour') >= 10 THEN
    INSERT INTO plataforma.eventos_acesso (tipo, conta_id, ip)
      VALUES ('redefinicao_limitada', v_conta.id, p_ip);
    RETURN;
  END IF;
  UPDATE plataforma.tokens_redefinicao t SET invalidado_em = now()
   WHERE t.conta_id = v_conta.id AND t.usado_em IS NULL AND t.invalidado_em IS NULL;
  INSERT INTO plataforma.tokens_redefinicao (conta_id, token_hash, expira_em, ip_pedido)
    VALUES (v_conta.id, p_token_hash, now() + interval '30 minutes', p_ip);
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, ip)
    VALUES ('redefinicao_pedida', v_conta.id, p_ip);
  RETURN QUERY SELECT v_conta.email, v_conta.nome;
END
$$;

-- Consome o token (uso unico, atomico), grava o novo hash, revoga TODAS as sessoes da conta e
-- invalida os outros tokens. Devolve o id da conta, ou NULL se o token nao vale (inexistente,
-- usado, invalidado, expirado, conta inativa). Hash invalido (CHECK) desfaz tudo, inclusive o uso.
CREATE FUNCTION plataforma.redefinir_senha(p_token_hash bytea, p_novo_hash text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_conta uuid;
BEGIN
  UPDATE plataforma.tokens_redefinicao t SET usado_em = now()
    FROM plataforma.contas c
   WHERE t.token_hash = p_token_hash
     AND t.usado_em IS NULL AND t.invalidado_em IS NULL AND t.expira_em > now()
     AND c.id = t.conta_id AND c.ativo
   RETURNING t.conta_id INTO v_conta;
  IF v_conta IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE plataforma.contas c
     SET senha_hash = p_novo_hash, senha_alterada_em = now(), atualizado_em = now()
   WHERE c.id = v_conta;
  UPDATE plataforma.sessoes s SET revogada_em = now()
   WHERE s.conta_id = v_conta AND s.revogada_em IS NULL;
  UPDATE plataforma.tokens_redefinicao t SET invalidado_em = now()
   WHERE t.conta_id = v_conta AND t.usado_em IS NULL AND t.invalidado_em IS NULL;
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id) VALUES ('senha_redefinida', v_conta);
  RETURN v_conta;
END
$$;

-- Admin cria empresa. public.empresas tem FORCE RLS e zapat_app nao tem INSERT nela: a funcao
-- gera o id, define o contexto dessa empresa so durante a chamada, insere e RESTAURA o valor
-- anterior de app.empresa_id antes de sair (teste C4). Se a funcao falhar, a transacao (ou o
-- savepoint) desfaz tambem o contexto.
CREATE FUNCTION plataforma.criar_empresa(
  p_sessao_hash bytea, p_nome_cadastro text, p_nome text,
  p_fuso text DEFAULT 'America/Sao_Paulo') RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_admin uuid;
  v_id uuid;
  v_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
BEGIN
  v_admin := plataforma.admin_da_sessao(p_sessao_hash);
  IF p_nome_cadastro IS NULL OR btrim(p_nome_cadastro) = '' OR length(p_nome_cadastro) > 200
     OR p_nome IS NULL OR btrim(p_nome) = '' OR length(p_nome) > 200 THEN
    RAISE EXCEPTION 'nome_invalido' USING ERRCODE = '22023';
  END IF;
  IF p_fuso IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = p_fuso) THEN
    RAISE EXCEPTION 'fuso_invalido' USING ERRCODE = '22023';
  END IF;
  v_id := uuidv7();
  PERFORM pg_catalog.set_config('app.empresa_id', v_id::text, true);
  INSERT INTO public.empresas (id, nome, fuso_horario) VALUES (v_id, btrim(p_nome), p_fuso);
  INSERT INTO plataforma.empresas (id, nome_cadastro, criada_por)
    VALUES (v_id, btrim(p_nome_cadastro), v_admin);
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id)
    VALUES ('empresa_criada', v_admin, v_id);
  PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  RETURN v_id;
END
$$;

-- Admin lista as empresas registradas em plataforma.empresas, isto e, todas as criadas por
-- criar_empresa (por qualquer admin, nao so por quem chama), mais recentes primeiro.
CREATE FUNCTION plataforma.listar_empresas(p_sessao_hash bytea)
  RETURNS TABLE (id uuid, nome_cadastro text, criada_em timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
BEGIN
  PERFORM plataforma.admin_da_sessao(p_sessao_hash);
  RETURN QUERY
    SELECT e.id, e.nome_cadastro, e.criada_em
      FROM plataforma.empresas e
     ORDER BY e.criada_em DESC, e.id DESC;
END
$$;

-- Admin cria conta de dono ou funcionario numa empresa existente, SEM senha (convite pendente).
-- p_convite_token_hash (opcional): HASH do token do link de "definir senha"; quando informado, o
-- token (30 minutos, sem IP de pedido) nasce na mesma transacao da conta. E o unico caminho do
-- convite: pedir_redefinicao recusa IP ausente, entao so quem tem sessao de admin cria convite
-- sem IP, e o limite por IP (feito para pedidos anonimos) nao barra o admin.
CREATE FUNCTION plataforma.criar_conta(
  p_sessao_hash bytea, p_empresa_id uuid, p_email text, p_nome text, p_papel text,
  p_convite_token_hash bytea DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_admin uuid;
  v_id uuid;
BEGIN
  v_admin := plataforma.admin_da_sessao(p_sessao_hash);
  IF p_papel IS NULL OR p_papel NOT IN ('dono', 'funcionario') THEN
    RAISE EXCEPTION 'papel_invalido' USING ERRCODE = '22023';
  END IF;
  IF NOT plataforma.empresa_existe(p_empresa_id) THEN
    RAISE EXCEPTION 'empresa_inexistente' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO plataforma.contas (email, nome, papel, empresa_id)
    VALUES (lower(btrim(p_email)), btrim(p_nome), p_papel, p_empresa_id)
    RETURNING id INTO v_id;
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id, detalhe)
    VALUES ('conta_criada', v_admin, p_empresa_id,
            pg_catalog.jsonb_build_object('conta_id', v_id, 'papel', p_papel));
  IF p_convite_token_hash IS NOT NULL THEN
    INSERT INTO plataforma.tokens_redefinicao (conta_id, token_hash, expira_em)
      VALUES (v_id, p_convite_token_hash, now() + interval '30 minutes');
    INSERT INTO plataforma.eventos_acesso (tipo, conta_id, detalhe)
      VALUES ('redefinicao_pedida', v_id, pg_catalog.jsonb_build_object('origem', 'convite'));
  END IF;
  RETURN v_id;
END
$$;

-- Admin passa a atuar numa empresa (ou, com NULL, deixa de atuar). So empresa existente.
CREATE FUNCTION plataforma.atuar_em_empresa(p_sessao_hash bytea, p_empresa_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_admin uuid;
BEGIN
  v_admin := plataforma.admin_da_sessao(p_sessao_hash);
  IF p_empresa_id IS NOT NULL AND NOT plataforma.empresa_existe(p_empresa_id) THEN
    RAISE EXCEPTION 'empresa_inexistente' USING ERRCODE = 'P0002';
  END IF;
  UPDATE plataforma.sessoes s SET empresa_atuacao_id = p_empresa_id
   WHERE s.token_hash = p_sessao_hash;
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id)
    VALUES ('atuacao_definida', v_admin, p_empresa_id);
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Privilegios: PUBLIC fora de tudo; EXECUTE so nas funcoes de interface.
-- ---------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION
  plataforma.limites_sessao(text),
  plataforma.sessao_valida(bytea),
  plataforma.admin_da_sessao(bytea),
  plataforma.empresa_existe(uuid),
  plataforma.credencial_para_login(text),
  plataforma.reservar_tentativa_login(bytea, inet),
  plataforma.registrar_falha_login(uuid, uuid),
  plataforma.abrir_sessao(uuid, bytea, inet, text, text, uuid, text),
  plataforma.sessao_por_token(bytea),
  plataforma.encerrar_sessao(bytea),
  plataforma.pedir_redefinicao(text, bytea, inet),
  plataforma.redefinir_senha(bytea, text),
  plataforma.criar_empresa(bytea, text, text, text),
  plataforma.listar_empresas(bytea),
  plataforma.criar_conta(bytea, uuid, text, text, text, bytea),
  plataforma.atuar_em_empresa(bytea, uuid)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  plataforma.credencial_para_login(text),
  plataforma.reservar_tentativa_login(bytea, inet),
  plataforma.registrar_falha_login(uuid, uuid),
  plataforma.abrir_sessao(uuid, bytea, inet, text, text, uuid, text),
  plataforma.sessao_por_token(bytea),
  plataforma.encerrar_sessao(bytea),
  plataforma.pedir_redefinicao(text, bytea, inet),
  plataforma.redefinir_senha(bytea, text),
  plataforma.criar_empresa(bytea, text, text, text),
  plataforma.listar_empresas(bytea),
  plataforma.criar_conta(bytea, uuid, text, text, text, bytea),
  plataforma.atuar_em_empresa(bytea, uuid)
  TO zapat_app;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
