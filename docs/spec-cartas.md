# Spec: sistema de cartas

Status: todas as etapas implementadas. Escrita em 28/12/2026 sobre o commit `f975f34`.

## 1. Resumo

O jogador compra packages com ouro. Cada package traz 5 cartas. Usar uma carta dá níveis a um Pokémon da mesma linha evolutiva, e o acúmulo de níveis faz ele evoluir: Charmander → Charmeleon → Charizard.

Decisões já tomadas:

- A primeira carta de uma linha desbloqueia a espécie para ser adicionada.
- Pokémon que já estão no save ficam como estão.
- As raridades são as 8 da fase Escarlate e Violeta.
- As cartas vêm de packages, com chances diferentes por tipo e raridade.
- A Rare Candy vira a carta coringa.

Fora desta versão: batalhas, LAN, troca e venda de cartas, cartas de Treinador e de Energia.

## 2. Cartas

Uma carta é a combinação de **linha evolutiva + raridade**. São 23 linhas × 8 raridades = 184 cartas. A raridade é da carta, não da espécie: existe Charmander comum e existe Charmander hiper raro.

### Raridades

| ID | Raridade | Símbolo | Níveis que dá |
|---|---|---|---|
| `C` | Comum | círculo preto | 2 |
| `U` | Incomum | losango preto | 3 |
| `R` | Rara | 1 estrela preta | 4 |
| `RR` | Rara Dupla | 2 estrelas pretas | 6 |
| `UR` | Rara Ultra | 2 estrelas prateadas | 8 |
| `IR` | Ilustração Rara | 1 estrela dourada | 10 |
| `SIR` | Ilustração Rara Especial | 2 estrelas douradas | 15 |
| `HR` | Hiper Rara | 3 estrelas douradas | 25 |

### Linhas

| Grupo | Linhas |
|---|---|
| Planta (5) | Bulbasaur, Chikorita, Treecko, Turtwig, Snivy |
| Fogo (5) | Charmander, Cyndaquil, Torchic, Chimchar, Tepig |
| Água (5) | Squirtle, Totodile, Mudkip, Piplup, Oshawott |
| Místico (8) | Pikachu, Eevee, Gastly, Togepi, Shinx, Riolu, Zorua, Zorua de Hisui |

`Pichu` e `Pikachu` são espécies separadas no código, mas usam a mesma linha, `pikachu`. Uma carta dela desbloqueia as duas. As gerações comentadas em `src/game-data.ts` ficam de fora.

### Arte

Sem sprites novos: a carta usa o sprite existente com moldura e símbolo da raridade.

- Comum mostra a primeira forma, Incomum a segunda e Rara ou melhor a última.
- Linhas com duas formas mostram a última a partir de Incomum.
- Eevee mostra sempre Eevee, porque a evolução depende da escolha do jogador.

A figura é só visual. Uma carta com o Charizard dá níveis; não transforma o Pokémon direto.

## 3. Evolução

O contador de nível continua sendo `pet.candyFed`, e os limites de cada forma continuam em `candyCost`. Assim, os saves e os Pokémon atuais não mudam.

| Linha | Níveis para evoluir | Só com comuns | Também exige |
|---|---|---|---|
| Iniciais | 10, depois 25 | 5, depois 13 | Charizard: amizade 200 |
| Shinx | 10, depois 25 | 5, depois 13 | - |
| Togepi | 10, depois 25 | 5, depois 13 | Togekiss: Shiny Stone e amizade 200 |
| Pichu | 25, depois 30 | 13, depois 15 | Pikachu: amizade 200; Raichu: Thunder Stone |
| Pikachu | 30 | 15 | Thunder Stone |
| Gastly | 25, depois 50 | 13, depois 25 | - |
| Zorua (as duas) | 25 | 13 | - |
| Riolu | 10 | 5 | Amizade 220 |
| Eevee | 5 | 3 | Pedra, ou amizade 200 e horário; Sylveon: pedra e amizade 200 |

A quantidade de cartas é o total acumulado, não o adicional de cada etapa.

Regras:

1. A carta só pode ser usada em Pokémon da mesma linha que esteja no time.
2. Usar consome uma cópia. O registro no álbum permanece.
3. Os níveis são aplicados **um por vez**. O `feedCandy()` atual avança no máximo uma forma por chamada; somar 25 de uma vez pararia em Charmeleon.
4. Se faltar pedra, amizade ou horário, os níveis são somados e a evolução espera. Charizard, Pikachu e Lucario evoluem assim que a amizade é atingida, sem outra carta. Espeon e Umbreon ainda esperam uma carta ou candy, para o jogador poder escolher a evolução do Eevee.
5. A Everstone continua bloqueando a evolução.
6. No nível 100 a carta é recusada e não é consumida. Se faltar menos do que a carta dá, a interface avisa antes.
7. Usar carta dá 5 de amizade, como a Rare Candy.

## 4. Packages

| Package | Preço | Linhas |
|---|---|---|
| Geral | 200g | Todas, com a mesma chance |
| Planta | 300g | 60% do grupo, 40% de todas |
| Fogo | 300g | 60% do grupo, 40% de todas |
| Água | 300g | 60% do grupo, 40% de todas |
| Místico | 300g | 60% do grupo, 40% de todas |

Os 40% sorteiam entre as 23 linhas, incluindo as do próprio grupo. A linha é sorteada para cada carta, separada da raridade.

### Chances por vaga (iguais em todos os packages)

| Vaga | C | U | R | RR | UR | IR | SIR | HR |
|---|---|---|---|---|---|---|---|---|
| 1, 2 e 3 | 75% | 25% | - | - | - | - | - | - |
| 4 | 40% | 60% | - | - | - | - | - | - |
| 5 | - | - | 70% | 14% | 6,5% | 7,5% | 1,5% | 0,5% |

Todo package garante uma Rara ou melhor. Cartas repetidas são permitidas. As chances aparecem na loja antes da compra.

As taxas de UR e IR ficam perto das estimadas para Temporal Forces (cerca de 1 em 15 e 1 em 13 pacotes, segundo o PokéBeach). As outras são escolhas de design, não números oficiais.

### Resultado simulado

3.000 jogadores por linha, sem contar Rare Candy:

| Objetivo | Package | Metade consegue em até | 90% conseguem em até |
|---|---|---|---|
| Desbloquear Charmander | Fogo | 1 | 4 |
| Charmeleon | Fogo | 6 | 10 |
| Charizard | Fogo | 13 (3.900g) | 20 (6.000g) |
| Charizard | Geral | 41 (8.200g) | 63 (12.600g) |
| Eevee pronto para evoluir | Místico | 4 | 9 |
| Lucario | Místico | 8 | 15 |
| Zoroark | Místico | 19 (5.700g) | 29 (8.700g) |
| Gengar | Místico | 38 (11.400g) | 51 (15.300g) |
| Ter as 23 linhas | Geral | 17 | 25 |

Hoje um Charizard custa 2.500g em Rare Candy.

### Pacotes iniciais

Todo save, novo ou antigo, ganha 3 packages Gerais uma única vez. Em média eles liberam 11 linhas.

## 5. Desbloqueio de espécies

- `Add Pokémon` mostra as espécies bloqueadas com cadeado e não permite escolhê-las.
- O desbloqueio é permanente, mesmo depois de usar todas as cartas.
- **Migração:** desbloqueia a linha de cada Pokémon no save e de cada forma já registrada em `progress.formsOwned`. A forma `zorua` é ambígua entre as duas espécies: por `formsOwned` ela libera só o Zorua comum. O de Hisui é reconhecido por `pet.specie`.
- **Gift code:** o Pokémon recebido entra no time e desbloqueia a linha dele.
- **Pokémon removido:** a linha continua desbloqueada. Ao adicionar de novo, ele volta no nível 0, como hoje.

## 6. Rare Candy (coringa)

- Continua dando 1 nível a qualquer Pokémon e aparece na interface como carta coringa.
- **Sai da loja.** A 100g por nível, seria mais barata que os packages.
- Fontes: push, calendário e uma a cada 10 packages abertos.
- As que o jogador já tem continuam valendo e podem ser vendidas.
- As badges de 100 e 500 candies ficariam lentas demais. Todas as badges de candy passam a contar cartas + candies usadas, começando do valor atual de `candyFed`.

## 7. Economia

Sem estes ajustes, os preços da seção 4 não significam nada.

| Fonte | Hoje | Proposta |
|---|---|---|
| Limite de plantas | 100 | 12 |
| Tempo de crescimento | Oran e Razz recrescem em 30 min | 4× maior em todas (Oran e Razz: 2 h) |
| Venda de berries | 70% do preço | 20% do preço |
| Pokémon selvagens | 60 a 100g a cada 30 s, sem limite | Até 300g por dia |

- Rendimento máximo de Razz: de cerca de 14.000g/h (100 pés) para cerca de 120g/h (12 pés).
- Quem tem mais de 12 plantas mantém todas, mas não planta outras. O limite de carga e importação do save continua 100, para não apagar plantas.
- O Growth Mulch passa a durar 4 h, para acompanhar o novo tempo.
- Depois do limite diário, capturar selvagens continua valendo para badges, sem ouro.
- Commits, pushes, sequência e calendário não mudam.

## 8. Implementação

### Save

Campo novo e opcional em `Save`, criado vazio quando não existe:

```ts
export type CardRarity = 'C' | 'U' | 'R' | 'RR' | 'UR' | 'IR' | 'SIR' | 'HR';

export type CardsData = {
    /** "linha:raridade" → cópias disponíveis, ex. "charmander:C": 3 */
    owned: Record<string, number>;
    /** "linha:raridade" → 1 se já foi obtida (álbum) */
    seen: Record<string, number>;
    /** Linhas liberadas para adicionar */
    unlockedLines: Record<string, number>;
    /** Total aberto; a cada 10, uma Rare Candy */
    packsOpened: number;
    /** Packages grátis ainda não abertos */
    freePacks: number;
};
```

O limite dos selvagens usa `wildGold: { date: string; amount: number }`, com data local.

`SAVE_VERSION` continua 1: os campos só acrescentam dados, como foi feito com `progress`. A migração roda quando `cards` não existe, então os 3 packages grátis não são dados de novo.

### Arquivos

| Arquivo | Mudança |
|---|---|
| `src/cards.ts` (novo) | Linhas, raridades, packages e sorteio com RNG injetável |
| `src/models.ts` | `CardsData`, `wildGold` e valores padrão |
| `src/save-manager.ts` | Validação e migração |
| `src/evolution.ts` | `addLevels(petIndex, n)`, aplicando um nível por vez |
| `src/extension.ts` | Compra, uso, bloqueio em `addPetCommand`, gift code, importação do save, limites da economia |
| `src/game-data.ts` | Candy fora da loja, tempo das plantas |
| `src/achievements.ts` | Contagem das badges de candy |
| `media/cards.js` (novo), `main.html`, `main.js`, `main.css` | Loja de packages, abertura e álbum |
| `docs/*.csv`, `DOCUMENTATION.md`, `CHANGELOG.md` | Atualização |

`handleBuyConsumable` também precisa recusar `candy`. Esconder o botão não basta. `sanitizeImportedSave` descarta campos que não conhece, então `cards` e `wildGold` precisam ser incluídos nela.

### Mensagens da webview

| Direção | Tipo | Dados |
|---|---|---|
| webview → extensão | `open_pack` | `packId`, `free` |
| webview → extensão | `use_card` | `cardId`, `index` |
| webview → extensão | `request_cards` | - |
| extensão → webview | `pack_result` | 5 cartas, quais são novas, linhas liberadas, bônus |
| extensão → webview | `pack_failed` | `packId` |
| extensão → webview | `cards` | Estado do álbum, packages grátis e time |
| extensão → webview | `card_failed` | `cardId`, `index`, `reason` |

O sorteio acontece na extensão. Ouro, cartas e desbloqueios são gravados antes da animação; fechar o painel no meio não perde nada.

### Interface

Textos em inglês, como no resto do jogo.

1. **Store → Card Packs:** os 5 packages, preço, chances e packages grátis.
2. **Abertura:** cartas viradas uma a uma, a melhor por último, com botão para pular.
3. **Card Album** no menu Actions: 23 linhas, cópias por raridade e progresso até a próxima forma.
4. **Uso:** escolher a carta no álbum e clicar em "Use on …". Só aparecem os Pokémon do time que são da mesma linha, com o nível antes e depois.

## 9. Critérios de aceite

- [ ] As chances de cada vaga somam 100%, e a vaga 5 nunca dá menos que Rara.
- [ ] Com RNG fixo, o sorteio é reproduzível; em 100 mil packages, as taxas ficam perto da tabela.
- [ ] Sem ouro suficiente, nada é debitado nem sorteado.
- [ ] Uma Hiper Rara leva um Bulbasaur de nível 0 a Venusaur.
- [ ] Um Charmander no nível 25 com amizade abaixo de 200 fica em Charmeleon e evolui depois.
- [ ] Carta de outra linha ou em Pokémon de nível 100 não é consumida.
- [ ] Um save antigo mantém todos os Pokémon, libera as linhas deles e recebe 3 packages uma única vez.
- [ ] Exportar e importar o save preserva cartas, álbum e desbloqueios.
- [ ] Um save com 100 plantas não perde nenhuma.
- [ ] `npm test` e `npm run lint` passam.

## 10. Ordem sugerida

1. Dados, sorteio, save e migração, com testes.
2. Uso de cartas e evolução por vários níveis.
3. Loja, abertura e álbum.
4. Bloqueio de espécies e pacotes iniciais.
5. Economia, badges e saída da Rare Candy da loja.

As etapas 3 a 5 devem sair na mesma versão: bloquear espécies sem loja trava o jogador, e a loja sem o ajuste da economia perde o sentido.
