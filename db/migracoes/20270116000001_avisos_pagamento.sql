-- migrate:up

-- Fatia B2a (PR C, etapa 1): o e-mail aos donos quando a conta do Mercado Pago e ligada, trocada,
-- desligada ou tem problema. Entra na mesma transacao da mudanca (fila avisos_email). Quem envia e a
-- etapa 2.
-- So ACRESCENTA: a chave do aviso e nova (NULL nas linhas antigas) e o tipo 'pagamento' e novo.

-- ---------------------------------------------------------------------------------------------
-- 1. avisos_email: chave do aviso de pagamento, tipo 'pagamento' e a forma de cada tipo
-- ---------------------------------------------------------------------------------------------

-- A chave diz qual evento gerou o aviso ("ligada:<conexao>:<pedido>", "problema:<conexao>:<versao>-r").
-- Ela e a trava de uma vez so: um aviso por dono e por chave (indice abaixo). Sem UPDATE para o app.
ALTER TABLE public.avisos_email
  DROP CONSTRAINT avisos_email_tipo_valido,
  DROP CONSTRAINT avisos_email_tipo_coerente,
  ADD COLUMN chave text,
  ADD CONSTRAINT avisos_email_tipo_valido CHECK (tipo IN ('mudanca', 'ligada', 'pagamento')),
  ADD CONSTRAINT avisos_email_tipo_coerente CHECK (
    (tipo = 'mudanca' AND mudanca_id IS NOT NULL AND conteudo IS NULL AND chave IS NULL)
    OR (tipo = 'ligada' AND mudanca_id IS NULL AND conteudo IS NOT NULL AND chave IS NULL)
    OR (tipo = 'pagamento' AND mudanca_id IS NULL AND conteudo IS NOT NULL AND chave IS NOT NULL)),
  ADD CONSTRAINT avisos_email_chave_valida CHECK (
    chave ~ '^[a-z_]+:[0-9a-f-]{36}:[0-9a-z-]{1,40}$');

-- Um aviso de pagamento por dono e por chave: o mesmo evento nao manda duas vezes.
CREATE UNIQUE INDEX avisos_email_pagamento_key ON public.avisos_email (empresa_id, conta_id, chave)
  WHERE tipo = 'pagamento';

-- Nenhum GRANT novo: o INSERT e da tabela inteira, e `chave` fica sem UPDATE para o app, de proposito.

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
