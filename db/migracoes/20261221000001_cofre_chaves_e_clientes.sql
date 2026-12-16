-- migrate:up

-- Fatia 1.3c (PR A): criptografia por campo. Duas pecas:
--
-- 1. Cofre de chaves (plataforma.chaves_empresa): a DEK (chave de dados) de cada empresa, guardada
--    EMBRULHADA pela chave mestra (que fica fora do banco: ambiente agora, OCI Vault na 1.6). A
--    tabela mora no schema "plataforma", fora da RLS por empresa, e o app nao tem NENHUM
--    privilegio nela: so chama as 2 funcoes SECURITY DEFINER estreitas abaixo (regras 1 a 6 de
--    docs/banco.md; o teste C2 de test/plataforma-catalogo.test.ts confere o catalogo).
-- 2. public.clientes: nome e telefone cifrados (bytea) e o indice cego do telefone, com RLS.
--
-- Limite documentado: zapat_app le a DEK embrulhada de qualquer empresa (chaves_da_empresa recebe o
-- id da empresa). Sem a chave mestra, que nao esta no banco, o bytea nao serve para nada.

-- ---------------------------------------------------------------------------------------------
-- Cofre
-- ---------------------------------------------------------------------------------------------

CREATE TABLE plataforma.chaves_empresa (
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  versao integer NOT NULL DEFAULT 1 CHECK (versao >= 1),
  -- nonce (12) || DEK cifrada (32) || tag (16) = 60 bytes hoje; o piso e nonce + tag.
  chave_cifrada bytea NOT NULL CHECK (octet_length(chave_cifrada) BETWEEN 28 AND 4096),
  -- Qual chave mestra embrulhou esta DEK ("env:<hex>"); nunca a chave em si.
  mestra_id text NOT NULL CHECK (mestra_id ~ '^[A-Za-z0-9:._-]{1,255}$'),
  criada_em timestamptz NOT NULL DEFAULT now(),
  -- Preenchido pela rotacao da chave mestra (scripts/rotacionar-chave-mestra.ts, papel dono).
  recifrada_em timestamptz,
  PRIMARY KEY (empresa_id, versao)
);
-- Sem GRANT para zapat_app nem para PUBLIC. O app nunca atualiza nem apaga chave: a rotacao e feita
-- pelo papel dono.

-- As DEKs da empresa (todas as versoes, da mais antiga para a mais nova). Nenhuma linha = a
-- empresa ainda nao tem chave. Fora de comEmpresa: o cofre chama em autocommit no pool.
CREATE FUNCTION plataforma.chaves_da_empresa(p_empresa uuid)
  RETURNS TABLE (versao integer, chave_cifrada bytea, mestra_id text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
    SELECT c.versao, c.chave_cifrada, c.mestra_id
      FROM plataforma.chaves_empresa c
     WHERE c.empresa_id = p_empresa
     ORDER BY c.versao;
END
$$;

-- Cria a chave da empresa (versao 1) se ainda nao existe e devolve a que ficou gravada. Duas
-- chamadas concorrentes (processos diferentes, ou um dono com a transacao aberta) terminam com UMA
-- linha: o INSERT ... ON CONFLICT DO NOTHING espera a transacao que inseriu primeiro. Quem chama
-- tem de usar SEMPRE a linha devolvida, nunca a que gerou. Se criou, registra o evento
-- chave_empresa_criada em plataforma.eventos_acesso (sem chave, sem mestra_id, sem bytes).
-- Empresa inexistente: violacao da FK (23503, ErroEmpresaInexistente no TypeScript).
-- Entrada invalida: 22023. Fica em autocommit: dentro de uma transacao que desse ROLLBACK a chave
-- sumiria e o que ja foi cifrado com ela ficaria ilegivel.
CREATE FUNCTION plataforma.criar_chave_empresa(
  p_empresa uuid, p_chave_cifrada bytea, p_mestra_id text)
  RETURNS TABLE (versao integer, chave_cifrada bytea, mestra_id text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_n integer;
BEGIN
  IF p_empresa IS NULL
     OR p_chave_cifrada IS NULL
     OR pg_catalog.octet_length(p_chave_cifrada) NOT BETWEEN 28 AND 4096
     OR p_mestra_id IS NULL
     OR p_mestra_id !~ '^[A-Za-z0-9:._-]{1,255}$' THEN
    RAISE EXCEPTION 'chave_invalida' USING ERRCODE = '22023';
  END IF;
  INSERT INTO plataforma.chaves_empresa (empresa_id, versao, chave_cifrada, mestra_id)
    VALUES (p_empresa, 1, p_chave_cifrada, p_mestra_id)
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    INSERT INTO plataforma.eventos_acesso (tipo, empresa_id, detalhe)
      VALUES ('chave_empresa_criada', p_empresa,
              pg_catalog.jsonb_build_object('versao', 1));
  END IF;
  RETURN QUERY
    SELECT c.versao, c.chave_cifrada, c.mestra_id
      FROM plataforma.chaves_empresa c
     WHERE c.empresa_id = p_empresa AND c.versao = 1;
END
$$;

REVOKE ALL ON FUNCTION
  plataforma.chaves_da_empresa(uuid),
  plataforma.criar_chave_empresa(uuid, bytea, text)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  plataforma.chaves_da_empresa(uuid),
  plataforma.criar_chave_empresa(uuid, bytea, text)
  TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- Clientes (nome e telefone cifrados)
-- ---------------------------------------------------------------------------------------------

-- Formato do cifrado (src/seguranca/cifra.ts): 0x01 || versao (4) || nonce (12) || texto || tag (16),
-- ou seja, 33 bytes de sobrecarga e no minimo 34 (texto vazio nunca e cifrado). O banco confere o
-- formato e o tamanho; nao consegue conferir a autenticidade (isso e do backend).
CREATE TABLE public.clientes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- Ate 200 caracteres (3 bytes por caractere no pior caso): 33 + 3 * 200.
  nome bytea NOT NULL,
  -- E.164 cifrado (ate 16 caracteres; folga ate 48 bytes de texto).
  telefone bytea NOT NULL,
  -- HMAC-SHA256 do E.164 com chave da empresa: acha o cliente sem decifrar nada. UNIQUE por empresa.
  telefone_indice bytea NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clientes_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT clientes_telefone_indice_key UNIQUE (empresa_id, telefone_indice),
  CONSTRAINT clientes_nome_cifrado CHECK (
    octet_length(nome) BETWEEN 34 AND 633 AND substring(nome FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT clientes_telefone_cifrado CHECK (
    octet_length(telefone) BETWEEN 34 AND 81 AND substring(telefone FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT clientes_telefone_indice_32 CHECK (octet_length(telefone_indice) = 32)
);

SELECT app.aplicar_rls_empresa('public.clientes');
-- Sem UPDATE e sem DELETE: nome e telefone nao mudam por aqui (acharOuCriarCliente nao altera um
-- cliente existente).
GRANT SELECT, INSERT ON public.clientes TO zapat_app;

CREATE TRIGGER clientes_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.clientes
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
-- A auditoria guarda a linha como esta: os bytes cifrados (em hex), nunca o texto em claro.
CREATE TRIGGER clientes_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.clientes
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- migrate:down
-- Migrações só para frente.
