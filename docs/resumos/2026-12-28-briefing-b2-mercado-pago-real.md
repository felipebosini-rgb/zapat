# Resumo: briefing da fatia B2, Mercado Pago de verdade e telas do dono (28/12/2026)

Abre a thread do **plano técnico da B2a**. Briefing: `/mnt/project-files/secretaria-virtual/briefings/mercado-pago-real-briefing.md`, aprovado pelo Felipe em 28/12/2026, 5:34 de Brasília, por cartão, com as 6 recomendações. Nada foi programado.

## Decidido
1. Duas entregas: **B2a** (telas, com o Mercado Pago simulado) e **B2b** (prova com o real).
2. A prova roda num ambiente de teste separado, no servidor Oracle, em subdomínio próprio.
3. Um Pix real de R$ 5, do Felipe, devolvido pelo sistema; e um segundo, para o caso do pagamento atrasado.
4. Ligar ou trocar a conta pede a senha de novo, mostra qual conta foi autorizada e avisa os donos por e-mail.
5. Mesma conta do Mercado Pago em duas empresas: permitir só se a medição mostrar que uma ligação não derruba a outra.
6. Fica a API *Preferences*; não se experimenta a *Orders* agora.

**Ainda pedem ok próprio do Felipe:** instalar no servidor Oracle e cada pagamento real. Nenhuma empresa cobra antes do fim da B3.

## Próximo
- **Plano da B2a:** Fable escreve, Opus revisa, Felipe aprova. Não depende do aplicativo. Ler "Para o plano técnico" no briefing. Pontos em aberto para o plano: onde guardar a conta "autorizada, à espera de confirmação"; como mostrar o nome da conta.
- **B2b, depende do Felipe:** aplicativo da Axiordos no painel do Mercado Pago (de preferência na conta da empresa) e um domínio para o ambiente de teste. Chaves nunca por mensagem.
- **Primeira medição da B2b:** o que `live_mode` diz com conta de teste. Se disser "produção", o código atual recusa todos os pagamentos de teste.

## Não verificado
Nenhuma chamada ao Mercado Pago foi feita. Os achados sobre ele vêm da documentação, lida em 25/12/2026 (parte em cópia de outubro). O sumiço do Pix sem chave cadastrada é relato de outro programador. As duas páginas do GitHub que tratariam do `live_mode` em conta de teste não abriram.

Cópia no repositório (`docs/resumos/`): entra na primeira PR da B2a.
