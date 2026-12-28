import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    CardLines, CardPacks, CardRarities, GROUP_CHANCE, PACKS_PER_CANDY, PackSlots, SLOT_WEIGHT_TOTAL,
    buildCardCatalog, drawPack, getCard, getLineForSpecies, isSpeciesUnlocked, migrateCards, openPack, sanitizeCards, spendCard, unlockSpecies,
} from '../cards';
import { Pokemons } from '../game-data';
import { STARTER_PACKS, Save, defaultCards } from '../models';
import type { Pet } from '../models';

/** Small deterministic generator (mulberry32). */
function seeded(seed: number): () => number {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function pack(id: string) {
    return CardPacks.find(p => p.id === id)!;
}

function pet(specie: string, form = specie): Pet {
    return { name: specie, specie, form, color: 'generation 1' };
}

describe('card catalog', () => {
    it('has 23 lines and 8 rarities, i.e. 184 cards', () => {
        expect(new Set(CardLines.map(l => l.id)).size).toBe(23);
        expect(new Set(CardRarities.map(r => r.id)).size).toBe(8);
        for (const line of CardLines) {
            for (const rarity of CardRarities) {
                expect(getCard(`${line.id}:${rarity.id}`)).toMatchObject({ lineId: line.id, rarity: rarity.id });
            }
        }
        expect(getCard('missingno:C')).toBeUndefined();
        expect(getCard('constructor')).toBeUndefined();
    });

    it('covers every playable species exactly once', () => {
        const playable = Object.values(Pokemons).flat().map(s => s.name).sort();
        expect(CardLines.flatMap(l => l.species).sort()).toEqual(playable);
    });

    it('shares one line between Pichu and Pikachu, but not between the two Zorua', () => {
        expect(getLineForSpecies('Pichu')).toBe(getLineForSpecies('pikachu'));
        expect(getLineForSpecies('Zorua')).not.toBe(getLineForSpecies('Zorua Hisuian'));
    });

    it('grants more levels for higher rarities', () => {
        const levels = CardRarities.map(r => r.levels);
        expect(levels).toEqual([...levels].sort((a, b) => a - b));
        expect(new Set(levels).size).toBe(levels.length);
    });
});

describe('buildCardCatalog', () => {
    const catalog = buildCardCatalog();

    it('survives the trip to the webview unchanged', () => {
        expect(JSON.parse(JSON.stringify(catalog))).toEqual(catalog);
    });

    it('publishes odds that add up to 100% per slot', () => {
        for (const slot of catalog.slots) {
            expect(slot.reduce((sum, odds) => sum + odds.percent, 0)).toBeCloseTo(100, 10);
        }
        expect(catalog.slots[4]).toContainEqual({ rarity: 'HR', percent: 0.5 });
    });

    it('gives every line three card pictures that exist on disk', () => {
        for (const line of catalog.lines) {
            expect(line.art).toHaveLength(3);
            for (const { sprite } of line.art) {
                expect(fs.existsSync(path.join('media', 'sprites', 'pokemons', `${sprite}.png`)), sprite).toBe(true);
            }
        }
    });

    it('shows the forms in order, repeats the last of short lines, and keeps Eevee', () => {
        const sprites = (id: string) => catalog.lines.find(l => l.id === id)!.art.map(a => a.sprite);
        expect(sprites('charmander')).toEqual(['charmander', 'charmeleon', 'charizard']);
        expect(sprites('pikachu')).toEqual(['pichu', 'pikachu', 'raichu']);
        expect(sprites('riolu')).toEqual(['riolu', 'lucario', 'lucario']);
        expect(sprites('eevee')).toEqual(['eevee', 'eevee', 'eevee']);
    });
});

describe('pack odds', () => {
    it('adds up to 100% in every slot', () => {
        for (const slot of PackSlots) {
            expect(Object.values(slot).reduce((a, b) => a + b, 0)).toBe(SLOT_WEIGHT_TOTAL);
        }
    });

    it('draws a valid pack at both ends of the random range', () => {
        for (const value of [0, 1 - Number.EPSILON]) {
            for (const p of CardPacks) {
                const cards = drawPack(p, () => value);
                expect(cards).toHaveLength(5);
                for (const card of cards) { expect(getCard(card.id)).toEqual(card); }
            }
        }
        expect(drawPack(pack('general'), () => 0)[4].rarity).toBe('R');
        expect(drawPack(pack('general'), () => 1 - Number.EPSILON)[4].rarity).toBe('HR');
    });

    it('is reproducible with the same generator', () => {
        expect(drawPack(pack('fire'), seeded(1))).toEqual(drawPack(pack('fire'), seeded(1)));
    });

    it('matches the published rarity odds over 100k packs', () => {
        const rng = seeded(42);
        const packs = 100_000;
        const counts = PackSlots.map(() => new Map<string, number>());
        for (let i = 0; i < packs; i++) {
            drawPack(pack('general'), rng).forEach((card, slot) => {
                counts[slot].set(card.rarity, (counts[slot].get(card.rarity) ?? 0) + 1);
            });
        }
        PackSlots.forEach((odds, slot) => {
            // No rarity outside the table (so the last slot is always Rare or better)
            expect([...counts[slot].keys()].sort()).toEqual(Object.keys(odds).sort());
            for (const [rarity, weight] of Object.entries(odds)) {
                const p = weight / SLOT_WEIGHT_TOTAL;
                const tolerance = 5 * Math.sqrt(p * (1 - p) / packs);
                expect(Math.abs(counts[slot].get(rarity)! / packs - p)).toBeLessThan(tolerance);
            }
        });
    });

    it('favors the group of a themed pack and spreads the general pack evenly', () => {
        const rng = seeded(7);
        const packs = 20_000;
        const share = (packId: string, group: string): number => {
            const lines = new Set(CardLines.filter(l => l.group === group).map(l => l.id));
            let hits = 0;
            for (let i = 0; i < packs; i++) {
                hits += drawPack(pack(packId), rng).filter(c => lines.has(c.lineId)).length;
            }
            return hits / (packs * PackSlots.length);
        };
        for (const group of ['grass', 'fire', 'water', 'mystic']) {
            const base = CardLines.filter(l => l.group === group).length / CardLines.length;
            expect(share('general', group)).toBeCloseTo(base, 1);
            expect(share(group, group)).toBeCloseTo(GROUP_CHANCE + (1 - GROUP_CHANCE) * base, 1);
        }
    });
});

describe('openPack', () => {
    function saveWith(money: number): Save {
        const save = new Save();
        save.money = money;
        return save;
    }

    it('charges the price and stores all five cards', () => {
        const save = saveWith(350);
        const result = openPack(save, 'fire', { rng: seeded(3) })!;
        expect(save.money).toBe(50);
        expect(Object.values(save.cards.owned).reduce((a, b) => a + b, 0)).toBe(5);
        expect(save.cards.packsOpened).toBe(1);
        expect(save.cards.freePacks).toBe(STARTER_PACKS);
        expect(new Set(result.newCardIds)).toEqual(new Set(Object.keys(save.cards.seen)));
        expect(new Set(result.unlockedLineIds)).toEqual(new Set(result.cards.map(c => c.lineId)));
        for (const id of result.unlockedLineIds) {
            expect(isSpeciesUnlocked(save.cards, CardLines.find(l => l.id === id)!.species[0])).toBe(true);
        }
    });

    it('counts repeated cards and only reports them as new once', () => {
        const save = saveWith(400);
        const first = openPack(save, 'general', { rng: () => 0 })!;
        // Slots 1-4 are all the first line's Common, slot 5 its Rare
        expect(first.newCardIds).toEqual(['bulbasaur:C', 'bulbasaur:R']);
        expect(first.unlockedLineIds).toEqual(['bulbasaur']);
        const second = openPack(save, 'general', { rng: () => 0 })!;
        expect(second.newCardIds).toEqual([]);
        expect(second.unlockedLineIds).toEqual([]);
        expect(save.cards.owned).toEqual({ 'bulbasaur:C': 8, 'bulbasaur:R': 2 });
    });

    it('changes nothing and draws nothing when the player cannot pay', () => {
        const save = saveWith(199);
        const before = JSON.stringify(save);
        const rng = vi.fn(() => 0);
        expect(openPack(save, 'general', { rng })).toBeUndefined();
        expect(openPack(save, 'unknown', { rng })).toBeUndefined();
        expect(rng).not.toHaveBeenCalled();
        expect(JSON.stringify(save)).toBe(before);
    });

    it('spends free packs only on the general pack, never gold', () => {
        const save = saveWith(1000);
        expect(openPack(save, 'fire', { free: true })).toBeUndefined();
        for (let i = 0; i < STARTER_PACKS; i++) {
            expect(openPack(save, 'general', { free: true })).toBeDefined();
        }
        expect(openPack(save, 'general', { free: true })).toBeUndefined();
        expect(save.money).toBe(1000);
        expect(save.cards.freePacks).toBe(0);
    });

    it('grants a Rare Candy on every tenth pack', () => {
        const save = saveWith(200 * PACKS_PER_CANDY * 2);
        const bonuses = Array.from({ length: PACKS_PER_CANDY * 2 }, () => openPack(save, 'general')!.bonusCandy);
        expect(bonuses.flatMap((n, i) => (n > 0 ? [i + 1] : []))).toEqual([10, 20]);
        expect(save.inventory.candy).toBe(2);
    });
});

describe('spendCard', () => {
    function saveWithPet(specie: string, candyFed = 0): Save {
        const save = new Save();
        save.pets = [{ ...pet(specie), candyFed }];
        save.cards.owned = { 'pikachu:C': 2, 'charmander:HR': 1 };
        save.cards.seen = { 'pikachu:C': 1, 'charmander:HR': 1 };
        return save;
    }

    it('takes one copy and returns the levels of its rarity', () => {
        const save = saveWithPet('Charmander');
        expect(spendCard(save, 'charmander:HR', 0)).toEqual({ levels: 25 });
        expect(save.cards.owned).toEqual({ 'pikachu:C': 2 });
        expect(save.cards.seen['charmander:HR']).toBe(1);
        expect(spendCard(save, 'charmander:HR', 0)).toEqual({ error: 'not_owned' });
    });

    it('works on every species of a shared line', () => {
        for (const specie of ['Pichu', 'Pikachu']) {
            const save = saveWithPet(specie);
            expect(spendCard(save, 'pikachu:C', 0)).toEqual({ levels: 2 });
            expect(save.cards.owned['pikachu:C']).toBe(1);
        }
    });

    it.each([
        ['another line', 'Eevee', 0, 'pikachu:C', 0, 'wrong_line'],
        ['an unknown species', 'MissingNo', 0, 'pikachu:C', 0, 'wrong_line'],
        ['a pet at level 100', 'Pikachu', 100, 'pikachu:C', 0, 'max_level'],
        ['a missing pet', 'Pikachu', 0, 'pikachu:C', 1, 'invalid_pet'],
        ['a card not owned', 'Pikachu', 0, 'pikachu:R', 0, 'not_owned'],
        ['an unknown card', 'Pikachu', 0, 'constructor', 0, 'not_owned'],
    ])('refuses %s without consuming the card', (_, specie, level, id, index, error) => {
        const save = saveWithPet(specie, level);
        const before = JSON.stringify(save);
        expect(spendCard(save, id, index)).toEqual({ error });
        expect(JSON.stringify(save)).toBe(before);
    });
});

describe('unlocks and migration', () => {
    it('starts with everything locked', () => {
        for (const line of CardLines) {
            for (const specie of line.species) { expect(isSpeciesUnlocked(defaultCards(), specie)).toBe(false); }
        }
    });

    it('unlocks both species of a shared line and ignores unknown species', () => {
        const data = defaultCards();
        unlockSpecies(data, 'Pichu');
        unlockSpecies(data, 'MissingNo');
        expect(data.unlockedLines).toEqual({ pikachu: 1 });
        expect(isSpeciesUnlocked(data, 'Pikachu')).toBe(true);
        expect(isSpeciesUnlocked(data, 'MissingNo')).toBe(false);
    });

    it('unlocks current pets and previously owned forms, with starter packs', () => {
        const save = new Save();
        save.pets = [pet('Charmander', 'Charizard'), pet('Zorua Hisuian', 'Zorua')];
        save.progress.formsOwned = { umbreon: 1, raichu: 1 };
        expect(migrateCards(save)).toEqual({
            ...defaultCards(),
            unlockedLines: { charmander: 1, zorua_hisui: 1, eevee: 1, pikachu: 1 },
        });
    });

    it('credits the ambiguous zorua form to the regular Zorua', () => {
        const save = new Save();
        save.progress.formsOwned = { zorua: 1 };
        expect(migrateCards(save).unlockedLines).toEqual({ zorua: 1 });
    });
});

describe('sanitizeCards', () => {
    it('keeps valid data unchanged', () => {
        const save = new Save();
        save.money = 10_000;
        for (let i = 0; i < 12; i++) { openPack(save, 'mystic', { rng: seeded(i) }); }
        expect(JSON.stringify(sanitizeCards(save.cards as any))).toBe(JSON.stringify(save.cards));
    });

    it('drops unknown ids and bad counts, and restores implied entries', () => {
        expect(sanitizeCards({
            owned: { 'eevee:HR': 2.9, 'eevee:C': -1, 'eevee:U': 'x', 'missingno:C': 5, 'riolu:C': Infinity },
            seen: { 'shinx:R': 7 },
            unlockedLines: { togepi: 1, missingno: 1, gastly: 0 },
            packsOpened: -3,
            freePacks: 1e12,
            extra: true,
        })).toEqual({
            owned: { 'eevee:HR': 2 },
            seen: { 'shinx:R': 1, 'eevee:HR': 1 },
            unlockedLines: { togepi: 1, shinx: 1, eevee: 1 },
            packsOpened: 0,
            freePacks: 999_999,
        });
    });

    it('does not hand out free packs when fields are missing', () => {
        expect(sanitizeCards({ owned: [], seen: null })).toEqual({ ...defaultCards(), freePacks: 0 });
    });
});
