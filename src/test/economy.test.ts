import { describe, it, expect } from 'vitest';
import { MAX_ACTIVE_PLANTS, WILD_GOLD_PER_DAY, claimWildGold, getSellPrice, sanitizeWildGold } from '../economy';
import { Consumables, PlantTypes } from '../game-data';
import { CardPacks } from '../cards';
import { Save } from '../models';

function item(id: string) {
    return Consumables.find(c => c.id === id)!;
}

describe('getSellPrice', () => {
    it('pays 20% for berries and 70% for everything else', () => {
        expect(['oran_berry', 'razz_berry', 'maranga_berry'].map(id => getSellPrice(item(id)))).toEqual([6, 10, 20]);
        expect(getSellPrice(item('potion'))).toBe(70);
        expect(getSellPrice(item('candy'))).toBe(70);
        expect(getSellPrice(item('fire_stone'))).toBe(700);
    });

    it('keeps a full garden below one card pack per hour', () => {
        const cheapestPack = Math.min(...CardPacks.map(p => p.price));
        for (const plant of PlantTypes.filter(p => p.harvestType === 'repeatable')) {
            // A harvested plant regrows from phase 2 and is ripe on reaching the last one
            const regrowHours = plant.growthHours[2] + plant.growthHours[3];
            const fruits = (plant.minFruits + plant.maxFruits) / 2;
            const goldPerHour = MAX_ACTIVE_PLANTS * fruits * getSellPrice(item(plant.producesId)) / regrowHours;
            expect(goldPerHour).toBeLessThan(cheapestPack);
        }
    });
});

describe('claimWildGold', () => {
    it('pays up to the daily limit, then nothing until the next day', () => {
        const save = new Save();
        expect([100, 100, 90, 60, 60].map(gold => claimWildGold(save, gold, '2026-12-28'))).toEqual([100, 100, 90, 10, 0]);
        expect(save.wildGold).toEqual({ date: '2026-12-28', amount: WILD_GOLD_PER_DAY });
        expect(claimWildGold(save, 80, '2026-12-29')).toBe(80);
        expect(save.wildGold).toEqual({ date: '2026-12-29', amount: 80 });
    });

    it('never pays a negative amount when the stored total is above the limit', () => {
        const save = new Save();
        save.wildGold = { date: '2026-12-28', amount: 5000 };
        expect(claimWildGold(save, 80, '2026-12-28')).toBe(0);
    });
});

describe('sanitizeWildGold', () => {
    it('keeps valid data and replaces everything else', () => {
        expect(sanitizeWildGold({ date: '2026-12-28', amount: 120 })).toEqual({ date: '2026-12-28', amount: 120 });
        for (const raw of [undefined, null, 'x', [], { date: 5, amount: NaN }, { amount: -10 }]) {
            expect(sanitizeWildGold(raw)).toEqual({ date: '', amount: 0 });
        }
    });
});
