/**
 * Lista embutida de senhas comuns (internacionais e brasileiras). A política exige 8 caracteres ou mais,
 * então só interessam entradas com 8 ou mais; as menores nem precisam estar aqui.
 *
 * A lista é montada em memória: um bloco fixo de senhas muito usadas, mais combinações de palavras
 * comuns (nomes, times, cidades, palavras de teclado) com sufixos comuns (123, 1234, @123, anos).
 * Tudo em minúsculas: a comparação não diferencia maiúsculas (ver ehSenhaComum).
 */

const FIXAS = `
password passw0rd password1 password12 password123 password1234 password12345 p@ssw0rd p@ssword p@ssw0rd1
qwertyui qwerty12 qwerty123 qwerty1234 qwertyuiop qwertyuio asdfghjk asdfghjkl asdf1234 asdfasdf zxcvbnm1
zxcvbnm123 zxcvbnmq 1qaz2wsx 1q2w3e4r 1q2w3e4r5t 1q2w3e4r5t6y q1w2e3r4 q1w2e3r4t5 qazwsxedc qazwsx12 1qazxsw2
12345678 123456789 1234567890 12345678910 123123123 12312312 123456123456 1234512345 12341234 11111111
111111111 1111111111 22222222 33333333 44444444 55555555 66666666 77777777 88888888 99999999 00000000
000000000 0000000000 12121212 11223344 1122334455 11112222 12344321 123454321 87654321 987654321 9876543210
98765432 135792468 1357924680 147258369 159357852 741852963 789456123 987654123 123654789 321654987 123321123
abcd1234 abcdefgh abcdefg1 abc12345 abc123456 abcd12345 abcdefghi abcdefghij a1b2c3d4 a1b2c3d4e5 aaaaaaaa
iloveyou iloveyou1 iloveyou2 iloveyou123 iloveyou! ilovecats ilovedogs loveyou1 lovelove love1234 love12345
letmein1 letmein123 welcome1 welcome12 welcome123 welcome01 monkey12 monkey123 dragon12 dragon123 master12
master123 sunshine sunshine1 princess princess1 princess123 football football1 baseball baseball1 basketball
superman superman1 batman12 batman123 trustno1 whatever whatever1 starwars starwars1 shadow12 shadow123
michael1 jordan23 jennifer jessica1 charlie1 hunter12 hunter123 freedom1 freedom123 computer computer1
internet internet1 mustang1 access14 passwort passwort1 secret12 secret123 secret1234 changeme changeme1
changeme123 administrador administrator admin123 admin1234 admin12345 admin@123 administrador123 root1234
root12345 test1234 test12345 teste123 teste1234 teste12345 testando testando123 usuario1 usuario123 usuario1234
login123 login1234 senha123 senha1234 senha12345 senha@123 senha#123 senha2020 senha2021 senha2022 senha2023
senha2024 senha2025 senha2026 senhasenha senha1234567 minhasenha minhasenha1 minhasenha123 minhasenha1234
suasenha suasenha123 novasenha novasenha123 senhaforte senhaforte123 senhafraca senhasecreta senhasegura
mudar123 mudar1234 mude123 trocar123 trocarsenha trocar@123 brasil123 brasil1234 brasil12345 brasil2020
brasil2022 brasil2024 brasil2026 brasileiro brasileira brasilbrasil meubrasil gobrasil123 viva123
123mudar 123senha senha0000 senha0123 senha1111 senha1212 senha4321 123456abc 123456ab 12345abc abc1234567
amor1234 amor12345 amor123456 euteamo123 euteamo1 teamo123 teamo1234 teamo12345 teamoamor amorzinho amorzinho1
meuamor1 meuamor123 meuamor12 minhavida minhavida1 minhavida123 meudeus1 meudeus123 deusefiel deusefiel1
deusdomundo deus1234 deus12345 jesus123 jesus1234 jesuscristo jesuscristo1 jesusteama jesusefiel gloria123
fediv123 aleluia1 aleluia123 pai1234 mae12345 familia123 familia1234 minhafamilia felicidade felicidade1
saudade123 saudades1 liberdade liberdade1 vitoria123 vencedor1 vencedor123 guerreiro guerreiro1 guerreira
campeao123 campeao1 campeao10 gatinho123 gatinha123 gatinho1 cachorro cachorro1 cachorro123 cachorrinho
passarinho borboleta borboleta1 princesa1 princesa123 princesinha menina123 menino123 moleque1 moleque123
gatinha1 lindinha lindinha1 linda123 lindo1234 gostosa1 gostoso1 safadinha safadinho bebezinho bebezinha
mulher123 homem1234 felipe123 felipe1234 felipe12345 joao1234 joao12345 maria123 maria1234 maria12345
mariana1 mariana123 ana12345 ana123456 lucas123 lucas1234 lucas12345 pedro123 pedro1234 gabriel1 gabriel123
gabriel1234 rafael123 rafael1234 daniel123 daniel1234 bruno123 bruno1234 carlos123 carlos1234 paulo123
paulo1234 marcos123 marcos1234 jose1234 jose12345 julia123 julia1234 amanda123 amanda1234 camila123
camila1234 fernanda1 fernanda123 juliana1 juliana123 patricia1 patricia123 aline123 aline1234 bruna123
bruna1234 leticia1 leticia123 larissa1 larissa123 beatriz1 beatriz123 thiago123 thiago1234 diego123
diego1234 rodrigo1 rodrigo123 fabio123 fabio1234 marcelo1 marcelo123 ricardo1 ricardo123 eduardo1
eduardo123 gustavo1 gustavo123 andre1234 andre12345 renato123 renata123 vinicius1 vinicius123 mateus123
matheus1 matheus123 henrique1 henrique123 leonardo1 leonardo123 guilherme guilherme1 guilherme123
flamengo flamengo1 flamengo123 flamengo1234 corinthians corinthians1 corinthians123 palmeiras palmeiras1
palmeiras123 saopaulo saopaulo1 saopaulo123 santos123 santosfc1 vasco1898 vasco123 vascodagama botafogo
botafogo1 botafogo123 fluminense fluminense1 fluminense123 gremio123 gremio1903 internacional inter1234
cruzeiro1 cruzeiro123 atletico1 atletico123 galoforte bahia1234 vitoria1899 sport1905 fortaleza fortaleza1
coritiba1 parana123 timaoforte timao1910 mengao123 mengao1895 mengaoforte tricolor tricolor1 tricolor123
verdao123 verdao1914 neymar123 neymar1010 neymarjr1 ronaldo9 ronaldo123 ronaldinho
pele1010 pele12345 romario11 messi1010 messi12345 cristiano7 cr7cr7cr7 futebol1 futebol123 futebol1234
futebolclube torcedor1 torcedor123 campeonato libertadores mundial123 copadomundo penta2002 hexa2026
rio123456 riodejaneiro saopaulo10 bahia12345 minasgerais curitiba1 curitiba123 florianopolis brasilia1
brasilia123 salvador1 salvador123 recife123 fortaleza10 manaus123 belem1234 goiania123 campinas123
santoandre guarulhos1 porto123 portoalegre belohorizonte beloh123 uberlandia
chocolate chocolate1 chocolate123 brigadeiro bolodechoc cerveja123 cerveja1 cervejinha feijoada pizza1234
hamburguer cafezinho cafecafe1 cafe12345 pastel123 coxinha123 sorvete123 morango123 morango1 laranja123
abacaxi1 banana123 bananinha melancia melancia1 guarana123 guaranaantarctica caipirinha
sol12345 lua12345 estrela1 estrela123 estrelinha estrelas1 coracao1 coracao123 coracaozinho florzinha flor1234
rosa1234 rosa12345 azul1234 azul12345 verde123 amarelo1 amarelo123 vermelho vermelho1 preto123 branco123
dinheiro dinheiro1 dinheiro123 riqueza123 sucesso123 sucesso1 trabalho1 trabalho123 empresa123 empresa1234
empresa12345 negocio123 negocio1234 meunegocio meunegocio1 loja12345 loja1234 salao1234 salao12345 oficina123
oficina1234 clinica123 padaria123 mercado123 barbearia barbearia1 cabeleireiro axiordos axiordos1 axiordos123
axiordos1234 axiordos@123 zapat123 zapat1234 zapat12345 zapat@123 zapatzapat secretaria secretaria1
secretaria123 atendente atendente1 atendente123 whatsapp whatsapp1 whatsapp123 whatsapp1234 zapzap123
zapzap1234 zapzap12345 zapzapzap facebook facebook1 facebook123 instagram instagram1 instagram123 google123
google1234 gmail1234 gmail12345 hotmail123 hotmail1234 outlook123 yahoo123 yahoo1234 uol12345 bol12345
mudar@123 mudar@2026 admin@2026 teste@123 teste@2026 senha@2026 senha@2025 senha@2024 senha@1234 senha@12345
senha#1234 senha!123 senha!1234 senha*123 senha*1234 qwerty@123 qwerty#123 qwerty!23 qwe123qwe qwe12345
qwe123456 qweqweqwe qweasdzxc qweasd123 asd12345 asd123456 asdasdasd asdqwe123 asdfg123 asdfg1234 asdfg12345
zxc12345 zxczxczxc zaq12wsx zaq1xsw2 1234qwer 1234asdf 1234abcd 123qweasd 123qwe123 123qweasdzxc 12qwaszx
qwer1234 qwer12345 qwerasdf qwertyasdfgh asdfgh123 poiuytrewq lkjhgfdsa mnbvcxzas
`;

const BASES = `
senha brasil amor amor123 deus jesus teste admin usuario login master mestre segredo secret segura
flamengo corinthians palmeiras santos saopaulo gremio vasco botafogo cruzeiro fluminense inter atletico
felipe joao maria ana pedro lucas gabriel rafael daniel bruno carlos paulo marcos jose julia amanda camila
mariana fernanda juliana patricia aline bruna leticia larissa beatriz thiago diego rodrigo fabio marcelo
ricardo eduardo gustavo andre renato vinicius mateus matheus henrique leonardo guilherme
salao oficina clinica padaria mercado loja empresa negocio zapat axiordos whatsapp zapzap secretaria
futebol familia princesa guerreiro campeao mengao timao tricolor verdao
password qwerty welcome sunshine princess football monkey dragon master shadow freedom computer internet
`;

const SUFIXOS = [
  "123",
  "1234",
  "12345",
  "123456",
  "1",
  "12",
  "01",
  "10",
  "007",
  "321",
  "000",
  "111",
  "@123",
  "@1234",
  "#123",
  "!123",
  "@2024",
  "@2025",
  "@2026",
  "2020",
  "2021",
  "2022",
  "2023",
  "2024",
  "2025",
  "2026",
  "1990",
  "1995",
  "2000",
  "2001",
  "2010",
];

function palavras(texto: string): string[] {
  return texto.split(/\s+/).filter((p) => p.length > 0);
}

function montar(): ReadonlySet<string> {
  const todas = new Set<string>();
  for (const p of palavras(FIXAS)) {
    todas.add(p.normalize("NFKC").toLowerCase());
  }
  for (const base of palavras(BASES)) {
    for (const sufixo of SUFIXOS) {
      todas.add(`${base}${sufixo}`);
    }
  }
  // Só o que a política deixaria passar pelo tamanho mínimo interessa.
  for (const s of todas) {
    if (s.length < 8) {
      todas.delete(s);
    }
  }
  return todas;
}

/** Senhas comuns (minúsculas, com 8 ou mais caracteres). */
export const SENHAS_COMUNS: ReadonlySet<string> = montar();

/**
 * Verdadeiro se a senha está na lista, ignorando maiúsculas, ou se é um único caractere repetido
 * (por exemplo "aaaaaaaa" ou "99999999"). A senha deve vir normalizada (NFKC) como em normalizarSenha.
 */
export function ehSenhaComum(senha: string): boolean {
  const minuscula = senha.toLowerCase();
  if (SENHAS_COMUNS.has(minuscula)) {
    return true;
  }
  const caracteres = Array.from(minuscula);
  return caracteres.length > 0 && caracteres.every((c) => c === caracteres[0]);
}
