import type { CardRarity, CardsData, Save } from './models';
import { MAX_LEVEL, defaultCards } from './models';
import { Pokemons } from './game-data';

/**
 * Card system: catalog, pack odds, and the draw itself.
 *
 * A card is an evolution line plus a rarity (id "charmander:RR"). Rarity
 * belongs to the card, not to the species. Everything here is pure apart from
 * openPack(), which mutates the given save - callers schedule the disk write.
 */

/** Returns a number in [0, 1), like Math.random. */
export type Rng = () => number;

export type CardGroup = 'grass' | 'fire' | 'water' | 'mystic';

export type CardLine = {
    id: string;
    name: string;
    group: CardGroup;
    /** Species names (as in game-data) that use this line's cards. */
    species: string[];
};

export type CardPack = {
    id: string;
    name: string;
    price: number;
    /** Group favored by the pack (undefined = every line is equally likely). */
    group?: CardGroup;
};

export type Card = { id: string; lineId: string; rarity: CardRarity };

export type PackResult = {
    cards: Card[];
    /** Card ids obtained for the first time. */
    newCardIds: string[];
    /** Lines unlocked by this pack. */
    unlockedLineIds: string[];
    /** Rare Candies granted by the packs-opened milestone. */
    bonusCandy: number;
};

/** Every rarity, lowest to highest, with the levels one copy grants. */
export const CardRarities: readonly { id: CardRarity; name: string; levels: number }[] = [
    { id: 'C', name: 'Common', levels: 2 },
    { id: 'U', name: 'Uncommon', levels: 3 },
    { id: 'R', name: 'Rare', levels: 4 },
    { id: 'RR', name: 'Double Rare', levels: 6 },
    { id: 'UR', name: 'Ultra Rare', levels: 8 },
    { id: 'IR', name: 'Illustration Rare', levels: 10 },
    { id: 'SIR', name: 'Special Illustration Rare', levels: 15 },
    { id: 'HR', name: 'Hyper Rare', levels: 25 },
];

export const CardLines: readonly CardLine[] = [
    { id: 'bulbasaur', name: 'Bulbasaur', group: 'grass', species: ['Bulbasaur'] },
    { id: 'chikorita', name: 'Chikorita', group: 'grass', species: ['Chikorita'] },
    { id: 'treecko', name: 'Treecko', group: 'grass', species: ['Treecko'] },
    { id: 'turtwig', name: 'Turtwig', group: 'grass', species: ['Turtwig'] },
    { id: 'snivy', name: 'Snivy', group: 'grass', species: ['Snivy'] },

    { id: 'charmander', name: 'Charmander', group: 'fire', species: ['Charmander'] },
    { id: 'cyndaquil', name: 'Cyndaquil', group: 'fire', species: ['Cyndaquil'] },
    { id: 'torchic', name: 'Torchic', group: 'fire', species: ['Torchic'] },
    { id: 'chimchar', name: 'Chimchar', group: 'fire', species: ['Chimchar'] },
    { id: 'tepig', name: 'Tepig', group: 'fire', species: ['Tepig'] },

    { id: 'squirtle', name: 'Squirtle', group: 'water', species: ['Squirtle'] },
    { id: 'totodile', name: 'Totodile', group: 'water', species: ['Totodile'] },
    { id: 'mudkip', name: 'Mudkip', group: 'water', species: ['Mudkip'] },
    { id: 'piplup', name: 'Piplup', group: 'water', species: ['Piplup'] },
    { id: 'oshawott', name: 'Oshawott', group: 'water', species: ['Oshawott'] },

    { id: 'pikachu', name: 'Pikachu', group: 'mystic', species: ['Pichu', 'Pikachu'] },
    { id: 'eevee', name: 'Eevee', group: 'mystic', species: ['Eevee'] },
    { id: 'gastly', name: 'Gastly', group: 'mystic', species: ['Gastly'] },
    { id: 'togepi', name: 'Togepi', group: 'mystic', species: ['Togepi'] },
    { id: 'shinx', name: 'Shinx', group: 'mystic', species: ['Shinx'] },
    { id: 'riolu', name: 'Riolu', group: 'mystic', species: ['Riolu'] },
    // Must precede zorua_hisui: both share form names, and the first line wins
    { id: 'zorua', name: 'Zorua', group: 'mystic', species: ['Zorua'] },
    { id: 'zorua_hisui', name: 'Hisuian Zorua', group: 'mystic', species: ['Zorua Hisuian'] },
];

/** Pack that starter (free) packs open. */
export const FREE_PACK_ID = 'general';

export const CardPacks: readonly CardPack[] = [
    { id: FREE_PACK_ID, name: 'General Pack', price: 200 },
    { id: 'grass', name: 'Grass Pack', price: 300, group: 'grass' },
    { id: 'fire', name: 'Fire Pack', price: 300, group: 'fire' },
    { id: 'water', name: 'Water Pack', price: 300, group: 'water' },
    { id: 'mystic', name: 'Mystic Pack', price: 300, group: 'mystic' },
];

/** Chance that a themed pack restricts a card to its own group. */
export const GROUP_CHANCE = 0.6;

/** One Rare Candy is granted every N packs opened. */
export const PACKS_PER_CANDY = 10;

/** Weight total of every slot (per mille, so 0.5% stays an integer). */
export const SLOT_WEIGHT_TOTAL = 1000;

type SlotOdds = Partial<Record<CardRarity, number>>;

const BASIC_SLOT: SlotOdds = { C: 750, U: 250 };

/** Rarity odds of each card in a pack, in per mille. Same for every pack. */
export const PackSlots: readonly SlotOdds[] = [
    BASIC_SLOT,
    BASIC_SLOT,
    BASIC_SLOT,
    { C: 400, U: 600 },
    { R: 700, RR: 140, UR: 65, IR: 75, SIR: 15, HR: 5 },
];

/** Upper bound for stored card/pack counts (matches imported inventory). */
const MAX_COUNT = 999_999;

const LineIds: ReadonlySet<string> = new Set(CardLines.map(l => l.id));
const PacksMap: ReadonlyMap<string, CardPack> = new Map(CardPacks.map(p => [p.id, p]));

const LineBySpecies: ReadonlyMap<string, CardLine> = new Map(
    CardLines.flatMap(line => line.species.map(s => [s.toLowerCase(), line] as const)),
);

const LineByForm: ReadonlyMap<string, CardLine> = (() => {
    const formsBySpecies = new Map(
        Object.values(Pokemons).flat().map(s => [s.name, s.forms.map(f => f.name.toLowerCase())] as const),
    );
    const map = new Map<string, CardLine>();
    for (const line of CardLines) {
        for (const form of line.species.flatMap(s => formsBySpecies.get(s) ?? [])) {
            if (!map.has(form)) { map.set(form, line); }
        }
    }
    return map;
})();

export function cardId(lineId: string, rarity: CardRarity): string {
    return `${lineId}:${rarity}`;
}

const CardsMap: ReadonlyMap<string, Card> = new Map(
    CardLines.flatMap(line => CardRarities.map(({ id: rarity }) => {
        const id = cardId(line.id, rarity);
        return [id, { id, lineId: line.id, rarity }] as const;
    })),
);

/** Looks up a card by id; undefined for ids outside the catalog. */
export function getCard(id: string): Card | undefined {
    return CardsMap.get(id);
}

/** Returns the card line a species uses (case-insensitive). */
export function getLineForSpecies(specie: string): CardLine | undefined {
    return LineBySpecies.get(specie.toLowerCase());
}

/**
 * Sprites shown on a line's cards: Common, Uncommon, then Rare and better.
 * Lines with two forms repeat the last one. Eevee always shows Eevee, since
 * which evolution it takes is up to the player.
 */
export function getLineArt(line: CardLine): { sprite: string; size: 32 | 48 }[] {
    const species = Object.values(Pokemons).flat().find(s => s.name === line.species[0])!;
    const forms = line.id === 'eevee' ? species.forms.slice(0, 1) : species.forms;
    return [0, 1, 2].map(stage => {
        const form = forms[Math.min(stage, forms.length - 1)];
        return { sprite: form.sprite, size: form.spriteSize };
    });
}

/** Everything the webview needs to draw packs, odds, and cards. */
export function buildCardCatalog() {
    return {
        rarities: CardRarities,
        lines: CardLines.map(line => ({ id: line.id, name: line.name, group: line.group, art: getLineArt(line) })),
        packs: CardPacks,
        freePackId: FREE_PACK_ID,
        groupChance: GROUP_CHANCE,
        slots: PackSlots.map(odds => CardRarities
            .filter(r => odds[r.id] !== undefined)
            .map(r => ({ rarity: r.id, percent: odds[r.id]! * 100 / SLOT_WEIGHT_TOTAL }))),
    };
}

// ── Draw ────────────────────────────────────────────────────────────────

function pickRandom<T>(items: readonly T[], rng: Rng): T {
    return items[Math.floor(rng() * items.length)];
}

function drawRarity(odds: SlotOdds, rng: Rng): CardRarity {
    let roll = rng() * SLOT_WEIGHT_TOTAL;
    for (const { id } of CardRarities) {
        roll -= odds[id] ?? 0;
        if (roll < 0) { return id; }
    }
    throw new Error('Pack slot odds do not add up');
}

function drawLine(pack: CardPack, rng: Rng): CardLine {
    if (pack.group !== undefined && rng() < GROUP_CHANCE) {
        return pickRandom(CardLines.filter(l => l.group === pack.group), rng);
    }
    return pickRandom(CardLines, rng);
}

/** Draws the cards of one pack without touching any save. */
export function drawPack(pack: CardPack, rng: Rng = Math.random): Card[] {
    return PackSlots.map(odds => {
        const lineId = drawLine(pack, rng).id;
        const rarity = drawRarity(odds, rng);
        return { id: cardId(lineId, rarity), lineId, rarity };
    });
}

/**
 * Pays for and opens one pack, storing its cards in the save. Returns
 * undefined, changing nothing, when the pack is unknown or unaffordable.
 */
export function openPack(
    save: Save,
    packId: string,
    options: { free?: boolean; rng?: Rng } = {},
): PackResult | undefined {
    const pack = PacksMap.get(packId);
    if (!pack) { return undefined; }
    const { cards: data } = save;
    const free = options.free === true;
    if (free ? (pack.id !== FREE_PACK_ID || data.freePacks <= 0) : save.money < pack.price) { return undefined; }

    // Draw before paying, so a failing draw can never cost the player anything
    const cards = drawPack(pack, options.rng);
    if (free) { data.freePacks--; } else { save.money -= pack.price; }

    const newCardIds: string[] = [];
    const unlockedLineIds: string[] = [];
    for (const card of cards) {
        data.owned[card.id] = Math.min(MAX_COUNT, (data.owned[card.id] ?? 0) + 1);
        if (!data.seen[card.id]) {
            data.seen[card.id] = 1;
            newCardIds.push(card.id);
        }
        if (unlockLine(data, card.lineId)) { unlockedLineIds.push(card.lineId); }
    }

    data.packsOpened++;
    const bonusCandy = data.packsOpened % PACKS_PER_CANDY === 0 ? 1 : 0;
    if (bonusCandy > 0) { save.inventory.candy = (save.inventory.candy ?? 0) + bonusCandy; }

    return { cards, newCardIds, unlockedLineIds, bonusCandy };
}

// ── Using cards ─────────────────────────────────────────────────────────

/** Friendship gained when a card is used (same as a Rare Candy). */
export const CARD_FRIENDSHIP = 5;

const LevelsByRarity: ReadonlyMap<CardRarity, number> = new Map(CardRarities.map(r => [r.id, r.levels]));

export type CardUseError = 'not_owned' | 'invalid_pet' | 'wrong_line' | 'max_level';

/**
 * Takes one copy of a card to use on a pet of the same line. Returns the
 * levels it grants, or the reason it was refused (nothing is consumed then).
 */
export function spendCard(save: Save, id: string, petIndex: number): { levels: number } | { error: CardUseError } {
    const card = getCard(id);
    const copies = card ? save.cards.owned[card.id] ?? 0 : 0;
    if (!card || copies <= 0) { return { error: 'not_owned' }; }
    const pet = save.pets[petIndex];
    if (!pet) { return { error: 'invalid_pet' }; }
    if (getLineForSpecies(pet.specie)?.id !== card.lineId) { return { error: 'wrong_line' }; }
    if ((pet.candyFed ?? 0) >= MAX_LEVEL) { return { error: 'max_level' }; }

    if (copies === 1) { delete save.cards.owned[card.id]; } else { save.cards.owned[card.id] = copies - 1; }
    return { levels: LevelsByRarity.get(card.rarity)! };
}

// ── Species unlocks ─────────────────────────────────────────────────────

/** Unlocks a line. Returns true when it was still locked. */
function unlockLine(data: CardsData, lineId: string): boolean {
    if (data.unlockedLines[lineId]) { return false; }
    data.unlockedLines[lineId] = 1;
    return true;
}

/** Unlocks the line a species belongs to (no-op for unknown species). */
export function unlockSpecies(data: CardsData, specie: string): void {
    const line = getLineForSpecies(specie);
    if (line) { unlockLine(data, line.id); }
}

/** True when the player may add this species. */
export function isSpeciesUnlocked(data: CardsData, specie: string): boolean {
    const line = getLineForSpecies(specie);
    return line !== undefined && data.unlockedLines[line.id] === 1;
}

// ── Save migration & repair ─────────────────────────────────────────────

/**
 * Builds card data for a save from before the card system: starter packs plus
 * the lines of every Pokémon the player has or is recorded as having owned.
 */
export function migrateCards(save: Pick<Save, 'pets' | 'progress'>): CardsData {
    const data = defaultCards();
    for (const pet of save.pets) { unlockSpecies(data, pet.specie); }
    for (const form of Object.keys(save.progress.formsOwned)) {
        const line = LineByForm.get(form.toLowerCase());
        if (line) { unlockLine(data, line.id); }
    }
    return data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toCount(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.min(MAX_COUNT, Math.floor(value))
        : 0;
}

/**
 * Rebuilds card data from an untrusted object: unknown cards/lines and bad
 * counts are dropped, and every held card counts as seen and unlocked.
 */
export function sanitizeCards(raw: Record<string, unknown>): CardsData {
    const data: CardsData = {
        owned: {}, seen: {}, unlockedLines: {},
        packsOpened: toCount(raw.packsOpened),
        freePacks: toCount(raw.freePacks),
    };
    for (const [id, value] of Object.entries(isRecord(raw.owned) ? raw.owned : {})) {
        const count = toCount(value);
        if (CardsMap.has(id) && count > 0) { data.owned[id] = count; }
    }
    for (const [id, value] of Object.entries(isRecord(raw.seen) ? raw.seen : {})) {
        if (CardsMap.has(id) && toCount(value) > 0) { data.seen[id] = 1; }
    }
    for (const [id, value] of Object.entries(isRecord(raw.unlockedLines) ? raw.unlockedLines : {})) {
        if (LineIds.has(id) && toCount(value) > 0) { data.unlockedLines[id] = 1; }
    }
    for (const id of Object.keys(data.owned)) { data.seen[id] = 1; }
    for (const id of Object.keys(data.seen)) { unlockLine(data, CardsMap.get(id)!.lineId); }
    return data;
}
