-- migrate:up

-- Fatia 1.3c (PR B): cliente_nome, observacao e motivo_cancelamento de agendamentos passam a ser
-- guardados CIFRADOS (bytea, formato de src/seguranca/cifra.ts: byte 0 = 0x01, versao da chave,
-- nonce, texto cifrado, tag; sobrecarga de 33 bytes). O texto em claro nunca chega ao banco: a
-- cifra acontece no backend (src/db/agenda.ts) e o banco so confere o FORMATO (primeiro byte e
-- tamanho). A validacao de conteudo (sem espacos nas pontas, nao vazio, sem caractere de controle,
-- comprimento) continua no backend, antes de cifrar.
--
-- Limites de tamanho: 33 bytes de sobrecarga + texto em UTF-8, no maximo 3 bytes por unidade
-- UTF-16 (o backend limita por length() do JavaScript, que conta unidades UTF-16; um par
-- substituto de 2 unidades ocupa 4 bytes, ou seja, 2 por unidade):
--   cliente_nome            200 unidades  ->  33 + 3 x 200  =  633
--   observacao             1000 unidades  ->  33 + 3 x 1000 = 3033
--   motivo_cancelamento     500 unidades  ->  33 + 3 x 500  = 1533
-- Minimo 34: texto vazio nunca e cifrado.
--
-- Nomes de coluna mantidos: os triggers (agendamento_antes_de_inserir compara cliente_nome com
-- <>, que em bytea compara os bytes; agendamento_transicao compara to_jsonb sem as colunas livres;
-- app.auditar guarda o to_jsonb, onde bytea vira a string hexadecimal) continuam corretos sem
-- mudanca. Remarcar copia os bytes cifrados, entao cliente_nome da origem e do novo sao iguais.

-- ---------------------------------------------------------------------------------------------
-- Precondicao: a migracao NAO converte dados. Converter texto em claro para bytea cifrado exige a
-- chave mestra, que nao existe no banco. Por isso exige agendamentos e a auditoria deles VAZIOS
-- (hoje so ha dados de teste); com dados, recrie o banco de desenvolvimento.
-- FORCE RLS vale ate para o dono: sem contexto de empresa o EXISTS enxergaria 0 linhas e a
-- conferencia nao serviria de nada. Por isso o FORCE sai so durante a conferencia (o dono e dono
-- das tabelas, entao nao e filtrado) e volta logo depois; tudo na mesma transacao.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.agendamentos NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.auditoria NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.agendamentos)
     OR EXISTS (SELECT 1 FROM public.auditoria WHERE tabela = 'agendamentos') THEN
    RAISE EXCEPTION 'agendamentos_com_dados: esta migracao exige agendamentos e sua auditoria vazios (dados de teste). Recrie o banco de desenvolvimento.';
  END IF;
END
$$;
ALTER TABLE public.agendamentos FORCE ROW LEVEL SECURITY;
ALTER TABLE public.auditoria FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------------
-- Colunas
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.agendamentos
  DROP CONSTRAINT agendamentos_cliente_valido,
  DROP CONSTRAINT agendamentos_observacao_valida,
  DROP CONSTRAINT agendamentos_motivo_so_cancelado;

ALTER TABLE public.agendamentos
  ALTER COLUMN cliente_nome TYPE bytea USING convert_to(cliente_nome, 'UTF8'),
  ALTER COLUMN observacao TYPE bytea USING convert_to(observacao, 'UTF8'),
  ALTER COLUMN motivo_cancelamento TYPE bytea USING convert_to(motivo_cancelamento, 'UTF8');

ALTER TABLE public.agendamentos
  ADD CONSTRAINT agendamentos_cliente_cifrado CHECK (
    octet_length(cliente_nome) BETWEEN 34 AND 633
    AND substring(cliente_nome FROM 1 FOR 1) = '\x01'::bytea),
  ADD CONSTRAINT agendamentos_observacao_cifrada CHECK (
    observacao IS NULL OR (
      octet_length(observacao) BETWEEN 34 AND 3033
      AND substring(observacao FROM 1 FOR 1) = '\x01'::bytea)),
  -- Motivo so existe em agendamento cancelado (como antes) e, agora, so em formato cifrado.
  ADD CONSTRAINT agendamentos_motivo_so_cancelado CHECK (
    motivo_cancelamento IS NULL OR (
      status = 'cancelado'
      AND octet_length(motivo_cancelamento) BETWEEN 34 AND 1533
      AND substring(motivo_cancelamento FROM 1 FOR 1) = '\x01'::bytea));

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
