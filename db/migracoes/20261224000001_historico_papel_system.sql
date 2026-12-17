-- migrate:up

-- Fatia 1.5a (PR C): o historico do modelo passa a aceitar o papel 'system'. A API da Anthropic
-- aceita `{role: "system"}` dentro de `messages` no Haiku 5.5 e no Sonnet 5.5; o aviso das guardas
-- de saida deixa de ir como mensagem `user` com prefixo e passa a ir como mensagem de sistema.
-- So AFROUXA um CHECK: nao converte dado, nao muda privilegio (a tabela segue com SELECT e INSERT,
-- so cresce) e o codigo anterior continua valendo (ele so grava 'user' e 'assistant').

ALTER TABLE public.historico_modelo DROP CONSTRAINT historico_modelo_papel_valido;
ALTER TABLE public.historico_modelo ADD CONSTRAINT historico_modelo_papel_valido
  CHECK (papel IN ('user', 'assistant', 'system'));

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Voltar o CHECK antigo exige antes
-- que nenhuma linha tenha papel 'system'; em desenvolvimento, recrie o banco.
