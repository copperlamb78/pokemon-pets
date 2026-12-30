import { describe, it, expect } from 'vitest';
import {
    MAX_BATTLE_ROUNDS,
    MAX_BATTLE_TEAM_SIZE,
    MIN_ENEMY_TEAM_SIZE,
    buildFighterFromPet,
    buildPlayerRoster,
    generateEnemyTeam,
    getStreakGoldBonus,
    getTypeEffectiveness,
    isBattleDifficulty,
    selectPlayerTeam,
    simulateBattle,
} from '../battle';
import type { Pet } from '../models';

function seeded(seed: number): () => number {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function makePet(specie: string, candyFed = 0, name = specie, friendship = 50): Pet {
    return { name, specie, form: specie, color: 'generation 1', candyFed, friendship };
}

describe('type effectiveness', () => {
    it('follows the grass/fire/water triangle and keeps mystic neutral', () => {
        expect(getTypeEffectiveness('fire', 'grass')).toBe(1.25);
        expect(getTypeEffectiveness('grass', 'water')).toBe(1.25);
        expect(getTypeEffectiveness('water', 'fire')).toBe(1.25);

        expect(getTypeEffectiveness('grass', 'fire')).toBe(0.8);
        expect(getTypeEffectiveness('water', 'grass')).toBe(0.8);
        expect(getTypeEffectiveness('fire', 'water')).toBe(0.8);

        expect(getTypeEffectiveness('fire', 'fire')).toBe(1);
        expect(getTypeEffectiveness('mystic', 'fire')).toBe(1);
        expect(getTypeEffectiveness('water', 'mystic')).toBe(1);
    });
});

describe('getStreakGoldBonus', () => {
    it('grants +10g per consecutive win starting at streak 2, capped at +50g', () => {
        expect(getStreakGoldBonus(0)).toBe(0);
        expect(getStreakGoldBonus(1)).toBe(0);
        expect(getStreakGoldBonus(2)).toBe(10);
        expect(getStreakGoldBonus(3)).toBe(20);
        expect(getStreakGoldBonus(6)).toBe(50);
        expect(getStreakGoldBonus(20)).toBe(50);
    });
});

describe('isBattleDifficulty', () => {
    it('accepts only valid difficulties', () => {
        expect(isBattleDifficulty('easy')).toBe(true);
        expect(isBattleDifficulty('normal')).toBe(true);
        expect(isBattleDifficulty('hard')).toBe(true);
        expect(isBattleDifficulty('extreme')).toBe(false);
        expect(isBattleDifficulty(null)).toBe(false);
    });
});

describe('buildFighterFromPet & selectPlayerTeam', () => {
    it('scales stats with level and clamps level at 100', () => {
        const low = buildFighterFromPet(makePet('Charmander', 0));
        const high = buildFighterFromPet(makePet('Charmander', 120));

        expect(low.group).toBe('fire');
        expect(low.level).toBe(0);
        expect(low.maxHp).toBe(50);

        expect(high.level).toBe(100);
        expect(high.maxHp).toBe(250);
        expect(high.attack).toBeGreaterThan(low.attack);
        expect(high.defense).toBeGreaterThan(low.defense);
        expect(high.speed).toBeGreaterThan(low.speed);
    });

    it('caps the battle team at MAX_BATTLE_TEAM_SIZE (6)', () => {
        const pets = [
            makePet('Bulbasaur'),
            makePet('Charmander'),
            makePet('Squirtle'),
            makePet('Pikachu'),
            makePet('Eevee'),
            makePet('Gastly'),
            makePet('Riolu'),
        ];
        const team = selectPlayerTeam(pets);
        expect(team).toHaveLength(MAX_BATTLE_TEAM_SIZE);
        expect(team.map(f => f.name)).toEqual(['Bulbasaur', 'Charmander', 'Squirtle', 'Pikachu', 'Eevee', 'Gastly']);
    });

    it('honors custom selected indices, deduplicates, and ignores invalid indices', () => {
        const pets = [
            makePet('Bulbasaur'),
            makePet('Charmander'),
            makePet('Squirtle'),
            makePet('Pikachu'),
        ];
        const roster = buildPlayerRoster(pets);
        expect(roster.map(f => f.petIndex)).toEqual([0, 1, 2, 3]);

        const team = selectPlayerTeam(pets, [3, 1, 3, -1, 99, 'bad']);
        expect(team.map(f => f.petIndex)).toEqual([3, 1]);
        expect(team.map(f => f.name)).toEqual(['Pikachu', 'Charmander']);
    });
});

describe('generateEnemyTeam', () => {
    it('always creates 3 to 6 enemies and scales with difficulty', () => {
        const playerTeam = selectPlayerTeam([makePet('Charmander', 20)]);
        for (let seed = 1; seed <= 20; seed++) {
            const team = generateEnemyTeam(playerTeam, 'normal', seeded(seed));
            expect(team.length).toBeGreaterThanOrEqual(MIN_ENEMY_TEAM_SIZE);
            expect(team.length).toBeLessThanOrEqual(MAX_BATTLE_TEAM_SIZE);
        }
        const easy = generateEnemyTeam(playerTeam, 'easy', seeded(10));
        const hard = generateEnemyTeam(playerTeam, 'hard', seeded(10));
        expect(hard[0].level).toBeGreaterThan(easy[0].level);
    });
});

describe('simulateBattle', () => {
    it('is deterministic with the same RNG', () => {
        const player = selectPlayerTeam([makePet('Charmander', 15)]);
        const enemy = generateEnemyTeam(player, 'normal', seeded(1));
        const a = simulateBattle(player, enemy, 'normal', seeded(99));
        const b = simulateBattle(player, enemy, 'normal', seeded(99));
        expect(a).toEqual(b);
    });

    it('produces a clear winner, valid HP progression, and rewards on victory', () => {
        const strongPlayer = selectPlayerTeam([makePet('Charizard', 80, 'Blaze', 200)]);
        const weakEnemy = [buildFighterFromPet(makePet('Bulbasaur', 1, 'Sprout', 10))];
        const result = simulateBattle(strongPlayer, weakEnemy, 'normal', seeded(42));

        expect(result.winner).toBe('player');
        expect(result.rounds).toBeGreaterThan(0);
        expect(result.rounds).toBeLessThanOrEqual(MAX_BATTLE_ROUNDS);
        expect(result.turns.at(-1)?.fainted).toBe(true);
        expect(result.turns.at(-1)?.defenderHpAfter).toBe(0);
        expect(result.rewards.gold).toBeGreaterThan(0);
        expect(result.rewards.friendship).toBeGreaterThan(0);
    });

    it('gives zero gold, no drops, and consolation friendship on defeat', () => {
        const weakPlayer = selectPlayerTeam([makePet('Bulbasaur', 1)]);
        const strongEnemy = [buildFighterFromPet(makePet('Charmander', 90, 'Boss', 200))];
        const result = simulateBattle(weakPlayer, strongEnemy, 'hard', seeded(7));

        expect(result.winner).toBe('enemy');
        expect(result.rewards.gold).toBe(0);
        expect(result.rewards.friendship).toBe(1);
        expect(result.rewards.bonusPack).toBe(0);
        expect(result.rewards.bonusCandy).toBe(0);
    });

    it('can trigger elemental passives and Hard victory bonus drops', () => {
        // Low RNG values guarantee passive procs & Hard drops on victory
        const alwaysLow = () => 0.01;
        const player = selectPlayerTeam([
            makePet('Bulbasaur', 80, 'Leafy', 200),
            makePet('Charmander', 80, 'Blaze', 200),
        ]);
        const weakEnemy = [buildFighterFromPet(makePet('Squirtle', 1, 'Tiny', 10))];
        const result = simulateBattle(player, weakEnemy, 'hard', alwaysLow);

        expect(result.winner).toBe('player');
        expect(result.turns.some(t => t.effect === 'drain')).toBe(true);
        expect(result.rewards.bonusPack).toBe(1);
        expect(result.rewards.bonusCandy).toBe(1);
    });

    it('triggers fire burn bonus damage and water self-heal passives', () => {
        const fire = selectPlayerTeam([makePet('Charmander', 20, 'Ember', 50)]);
        const water = selectPlayerTeam([makePet('Squirtle', 20, 'Splash', 50)]);
        const fireRes = simulateBattle(fire, water, 'normal', () => 0.05);
        expect(fireRes.turns.some(t => t.effect === 'burn')).toBe(true);
        expect(fireRes.turns.some(t => t.effect === 'heal')).toBe(true);
    });

    it('supports multi-pokemon relay battles', () => {
        const player = selectPlayerTeam([
            makePet('Squirtle', 10),
            makePet('Charmander', 10),
        ]);
        const enemy = generateEnemyTeam(player, 'normal', seeded(21));
        const result = simulateBattle(player, enemy, 'normal', seeded(21));

        expect(['player', 'enemy']).toContain(result.winner);
        expect(result.turns.filter(t => t.fainted).length).toBeGreaterThanOrEqual(2);
    });
});
