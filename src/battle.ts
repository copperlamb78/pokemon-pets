import type { CardGroup, Rng } from './cards';
import { getLineForSpecies } from './cards';
import { Pokemons, type PokemonForm } from './game-data';
import { MAX_LEVEL, getMaxHp, normalizePet, type Pet } from './models';

/**
 * Pure auto-battle engine.
 *
 * Derives combat stats from the existing Pet model (no save-schema changes)
 * and uses the card system's elemental groups (grass/fire/water/mystic) for
 * type effectiveness. Everything here is pure and deterministic when an RNG
 * is supplied.
 */

export type BattleDifficulty = 'easy' | 'normal' | 'hard';
export type BattleSide = 'player' | 'enemy';

export type BattleFighter = {
    /** Index in save.pets for player-owned fighters (undefined for AI enemies). */
    petIndex?: number;
    name: string;
    specie: string;
    form: string;
    sprite: string;
    spriteSize: 32 | 48;
    group: CardGroup;
    level: number;
    maxHp: number;
    attack: number;
    defense: number;
    speed: number;
};

export type BattleEffect = 'burn' | 'heal' | 'drain';

export type BattleTurn = {
    round: number;
    attackerSide: BattleSide;
    attackerIndex: number;
    attackerName: string;
    defenderIndex: number;
    defenderName: string;
    damage: number;
    crit: boolean;
    /** Type multiplier applied to this hit (0.8, 1.0, or 1.25). */
    effectiveness: number;
    /** Optional elemental passive triggered on this turn. */
    effect?: BattleEffect;
    /** HP restored to the attacker by water/grass passives. */
    selfHeal: number;
    attackerHpAfter: number;
    defenderHpAfter: number;
    fainted: boolean;
};

export type BattleRewards = {
    gold: number;
    friendship: number;
    bonusPack: number;
    bonusCandy: number;
};

export type BattleResult = {
    difficulty: BattleDifficulty;
    winner: BattleSide;
    playerTeam: BattleFighter[];
    enemyTeam: BattleFighter[];
    turns: BattleTurn[];
    rounds: number;
    rewards: BattleRewards;
};

/** Max fighters taken from each team into a battle. */
export const MAX_BATTLE_TEAM_SIZE = 6;

/** Minimum fighters in an AI rival team. */
export const MIN_ENEMY_TEAM_SIZE = 3;

/** Safety cap on rounds so a battle can never loop forever. */
export const MAX_BATTLE_ROUNDS = 100;

/** Cooldown between battles in milliseconds. */
export const BATTLE_COOLDOWN_MS = 10_000;

/** Bonus gold per consecutive battle win (starting at 2nd win), capped at +50g. */
export const STREAK_GOLD_PER_WIN = 10;
export const MAX_STREAK_GOLD_BONUS = 50;

export function getStreakGoldBonus(streak: number): number {
    if (!Number.isFinite(streak) || streak <= 1) { return 0; }
    return Math.min(MAX_STREAK_GOLD_BONUS, (Math.floor(streak) - 1) * STREAK_GOLD_PER_WIN);
}

/** Stamina spent by each participating Pokémon per battle (clamped to 0). */
export const BATTLE_STAMINA_COST = 5;

/** Bonus drop chances on Hard victory. */
export const HARD_BONUS_PACK_CHANCE = 0.2;
export const HARD_BONUS_CANDY_CHANCE = 0.15;

/** Critical hit chance and multiplier (mystic fighters crit more often). */
const CRIT_CHANCE = 0.1;
const MYSTIC_CRIT_CHANCE = 0.2;
const CRIT_MULTIPLIER = 1.5;

/** Elemental passive trigger chance (fire/water/grass). */
const PASSIVE_CHANCE = 0.25;

/** Type effectiveness triangle (mystic is neutral against all groups). */
const SUPER_EFFECTIVE = 1.25;
const NOT_VERY_EFFECTIVE = 0.8;

const DIFFICULTY_LEVEL_OFFSET: Record<BattleDifficulty, number> = {
    easy: -4,
    normal: 0,
    hard: 6,
};

const DIFFICULTY_GOLD_BASE: Record<BattleDifficulty, number> = {
    easy: 30,
    normal: 60,
    hard: 110,
};

const DIFFICULTY_FRIENDSHIP: Record<BattleDifficulty, number> = {
    easy: 1,
    normal: 2,
    hard: 4,
};

export function isBattleDifficulty(value: unknown): value is BattleDifficulty {
    return value === 'easy' || value === 'normal' || value === 'hard';
}

export function getTypeEffectiveness(attacker: CardGroup, defender: CardGroup): number {
    if (attacker === 'mystic' || defender === 'mystic' || attacker === defender) {
        return 1;
    }
    if (
        (attacker === 'fire' && defender === 'grass')
        || (attacker === 'grass' && defender === 'water')
        || (attacker === 'water' && defender === 'fire')
    ) {
        return SUPER_EFFECTIVE;
    }
    return NOT_VERY_EFFECTIVE;
}

function getGroupForSpecies(specie: string): CardGroup {
    return getLineForSpecies(specie)?.group ?? 'mystic';
}

function getEvolutionStage(specie: string, formName: string): number {
    const species = Object.values(Pokemons).flat().find(s => s.name.toLowerCase() === specie.toLowerCase());
    if (!species) { return 0; }
    const idx = species.forms.findIndex(f => f.name.toLowerCase() === formName.toLowerCase());
    return idx >= 0 ? idx : 0;
}

/** Builds a combat-ready fighter snapshot from a Pet. */
export function buildFighterFromPet(pet: Pet, petIndex?: number): BattleFighter {
    const { form, sprite, spriteSize } = normalizePet(pet);
    const level = Math.min(Math.max(0, Math.floor(pet.candyFed ?? 0)), MAX_LEVEL);
    const friendship = Math.min(Math.max(0, Math.floor(pet.friendship ?? 0)), 255);
    const stage = getEvolutionStage(pet.specie, form);
    const maxHp = getMaxHp(pet);

    return {
        ...(petIndex !== undefined ? { petIndex } : {}),
        name: pet.name,
        specie: pet.specie,
        form,
        sprite,
        spriteSize,
        group: getGroupForSpecies(pet.specie),
        level,
        maxHp,
        attack: 10 + Math.floor(level * 1.2) + stage * 5 + Math.floor(friendship / 50),
        defense: 6 + Math.floor(level * 0.7) + stage * 3,
        speed: 8 + Math.floor(level * 0.8) + stage * 2,
    };
}

/** Builds fighter snapshots for the entire player roster, tagged with save indices. */
export function buildPlayerRoster(pets: readonly Pet[]): BattleFighter[] {
    return pets.map((pet, idx) => buildFighterFromPet(pet, idx));
}

/**
 * Picks up to MAX_BATTLE_TEAM_SIZE pets for battle.
 * When selectedIndices is provided, uses those unique in-bounds indices in order;
 * otherwise takes the first up to MAX_BATTLE_TEAM_SIZE pets.
 */
export function selectPlayerTeam(pets: readonly Pet[], selectedIndices?: readonly unknown[]): BattleFighter[] {
    if (!Array.isArray(selectedIndices)) {
        return pets.slice(0, MAX_BATTLE_TEAM_SIZE).map((pet, idx) => buildFighterFromPet(pet, idx));
    }

    const seen = new Set<number>();
    const team: BattleFighter[] = [];
    for (const raw of selectedIndices) {
        if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw >= pets.length) {
            continue;
        }
        if (seen.has(raw)) { continue; }
        seen.add(raw);
        team.push(buildFighterFromPet(pets[raw], raw));
        if (team.length >= MAX_BATTLE_TEAM_SIZE) { break; }
    }
    return team;
}

function pickFormForLevel(forms: readonly PokemonForm[], level: number): PokemonForm {
    let chosen = forms[0];
    for (const form of forms) {
        if (level >= form.candyCost) {
            chosen = form;
        }
    }
    return chosen;
}

/**
 * Generates an AI rival team of 3–6 Pokémon scaled around the player team's average level.
 * Uses only playable species from game-data.
 */
export function generateEnemyTeam(
    playerTeam: readonly BattleFighter[],
    difficulty: BattleDifficulty = 'normal',
    rng: Rng = Math.random,
): BattleFighter[] {
    const allSpecies = Object.values(Pokemons).flat();
    const span = MAX_BATTLE_TEAM_SIZE - MIN_ENEMY_TEAM_SIZE + 1;
    const teamSize = MIN_ENEMY_TEAM_SIZE + Math.floor(rng() * span);
    const avgLevel = playerTeam.length > 0
        ? Math.round(playerTeam.reduce((sum, f) => sum + f.level, 0) / playerTeam.length)
        : 1;
    const offset = DIFFICULTY_LEVEL_OFFSET[difficulty];

    const team: BattleFighter[] = [];
    for (let i = 0; i < teamSize; i++) {
        const species = allSpecies[Math.floor(rng() * allSpecies.length)];
        const jitter = Math.floor(rng() * 5) - 2; // -2..+2
        const level = Math.min(MAX_LEVEL, Math.max(1, avgLevel + offset + jitter));
        const form = pickFormForLevel(species.forms, level);

        const syntheticPet: Pet = {
            name: form.name,
            specie: species.name,
            color: 'wild',
            form: form.name,
            sprite: form.sprite,
            spriteSize: form.spriteSize,
            candyFed: level,
            friendship: difficulty === 'hard' ? 150 : difficulty === 'normal' ? 75 : 25,
        };
        team.push(buildFighterFromPet(syntheticPet));
    }
    return team;
}

function computeDamage(
    attacker: BattleFighter,
    defender: BattleFighter,
    rng: Rng,
): { damage: number; crit: boolean; effectiveness: number; effect?: BattleEffect; selfHeal: number } {
    const effectiveness = getTypeEffectiveness(attacker.group, defender.group);
    const critChance = attacker.group === 'mystic' ? MYSTIC_CRIT_CHANCE : CRIT_CHANCE;
    const crit = rng() < critChance;
    const variance = 0.88 + rng() * 0.24; // [0.88, 1.12)
    const raw = (attacker.attack * 1.4 - defender.defense * 0.6) * effectiveness * variance * (crit ? CRIT_MULTIPLIER : 1);
    let damage = Math.max(1, Math.round(raw));
    let effect: BattleEffect | undefined;
    let selfHeal = 0;

    if (attacker.group === 'fire' && rng() < PASSIVE_CHANCE) {
        effect = 'burn';
        damage += Math.max(2, Math.round(damage * 0.2));
    } else if (attacker.group === 'water' && rng() < PASSIVE_CHANCE) {
        effect = 'heal';
        selfHeal = Math.max(1, Math.round(damage * 0.2));
    } else if (attacker.group === 'grass' && rng() < PASSIVE_CHANCE) {
        effect = 'drain';
        selfHeal = Math.max(1, Math.round(damage * 0.25));
    }

    return { damage, crit, effectiveness, effect, selfHeal };
}

function computeRewards(
    difficulty: BattleDifficulty,
    winner: BattleSide,
    enemyTeam: readonly BattleFighter[],
    rng: Rng,
): BattleRewards {
    if (winner !== 'player') {
        return { gold: 0, friendship: 1, bonusPack: 0, bonusCandy: 0 };
    }
    const avgEnemyLevel = enemyTeam.length > 0
        ? Math.round(enemyTeam.reduce((sum, f) => sum + f.level, 0) / enemyTeam.length)
        : 1;
    const gold = DIFFICULTY_GOLD_BASE[difficulty] + Math.min(90, avgEnemyLevel * 2);
    const bonusPack = difficulty === 'hard' && rng() < HARD_BONUS_PACK_CHANCE ? 1 : 0;
    const bonusCandy = difficulty === 'hard' && rng() < HARD_BONUS_CANDY_CHANCE ? 1 : 0;
    return { gold, friendship: DIFFICULTY_FRIENDSHIP[difficulty], bonusPack, bonusCandy };
}

/**
 * Simulates a full 1v1-relay auto-battle between two teams.
 * Returns every turn so the webview can animate the fight smoothly.
 */
export function simulateBattle(
    playerTeam: readonly BattleFighter[],
    enemyTeam: readonly BattleFighter[],
    difficulty: BattleDifficulty = 'normal',
    rng: Rng = Math.random,
): BattleResult {
    const playerHp = playerTeam.map(f => f.maxHp);
    const enemyHp = enemyTeam.map(f => f.maxHp);

    let pIdx = 0;
    let eIdx = 0;
    let round = 0;
    const turns: BattleTurn[] = [];

    const executeHit = (side: BattleSide): boolean => {
        const isPlayer = side === 'player';
        const attackerIdx = isPlayer ? pIdx : eIdx;
        const defenderIdx = isPlayer ? eIdx : pIdx;
        const attacker = isPlayer ? playerTeam[attackerIdx] : enemyTeam[attackerIdx];
        const defender = isPlayer ? enemyTeam[defenderIdx] : playerTeam[defenderIdx];
        const attackerHpArr = isPlayer ? playerHp : enemyHp;
        const defenderHpArr = isPlayer ? enemyHp : playerHp;

        const { damage, crit, effectiveness, effect, selfHeal } = computeDamage(attacker, defender, rng);
        const remaining = Math.max(0, defenderHpArr[defenderIdx] - damage);
        defenderHpArr[defenderIdx] = remaining;
        const actualHeal = selfHeal > 0
            ? Math.min(attacker.maxHp - attackerHpArr[attackerIdx], selfHeal)
            : 0;
        attackerHpArr[attackerIdx] += actualHeal;
        const fainted = remaining === 0;

        turns.push({
            round,
            attackerSide: side,
            attackerIndex: attackerIdx,
            attackerName: attacker.name,
            defenderIndex: defenderIdx,
            defenderName: defender.name,
            damage,
            crit,
            effectiveness,
            ...(effect ? { effect } : {}),
            selfHeal: actualHeal,
            attackerHpAfter: attackerHpArr[attackerIdx],
            defenderHpAfter: remaining,
            fainted,
        });

        if (fainted) {
            if (isPlayer) { eIdx++; } else { pIdx++; }
        }
        return fainted;
    };

    while (pIdx < playerTeam.length && eIdx < enemyTeam.length && round < MAX_BATTLE_ROUNDS) {
        round++;
        const pFighter = playerTeam[pIdx];
        const eFighter = enemyTeam[eIdx];
        const playerFirst = pFighter.speed > eFighter.speed
            ? true
            : pFighter.speed < eFighter.speed
                ? false
                : rng() < 0.5;

        const firstSide: BattleSide = playerFirst ? 'player' : 'enemy';
        const secondSide: BattleSide = playerFirst ? 'enemy' : 'player';

        const fainted = executeHit(firstSide);
        if (!fainted && pIdx < playerTeam.length && eIdx < enemyTeam.length) {
            executeHit(secondSide);
        }
    }

    let winner: BattleSide;
    if (eIdx >= enemyTeam.length) {
        winner = 'player';
    } else if (pIdx >= playerTeam.length) {
        winner = 'enemy';
    } else {
        // Tie-breaker after MAX_BATTLE_ROUNDS: higher remaining HP fraction wins
        const pTotal = playerTeam.reduce((sum, f) => sum + f.maxHp, 0) || 1;
        const eTotal = enemyTeam.reduce((sum, f) => sum + f.maxHp, 0) || 1;
        const pRatio = playerHp.reduce((sum, h) => sum + h, 0) / pTotal;
        const eRatio = enemyHp.reduce((sum, h) => sum + h, 0) / eTotal;
        winner = pRatio >= eRatio ? 'player' : 'enemy';
    }

    return {
        difficulty,
        winner,
        playerTeam: [...playerTeam],
        enemyTeam: [...enemyTeam],
        turns,
        rounds: round,
        rewards: computeRewards(difficulty, winner, enemyTeam, rng),
    };
}
