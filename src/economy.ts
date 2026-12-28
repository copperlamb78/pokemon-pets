import type { Consumable } from './game-data';
import type { Save } from './models';

/** Economy limits. Pack prices only mean something while these hold. */

/** Plants a player may have before planting more is refused. */
export const MAX_ACTIVE_PLANTS = 12;

/** Most gold wild Pokémon pay per local day. */
export const WILD_GOLD_PER_DAY = 300;

/** Sell-back ratios. Food grows for free, so it sells for much less. */
const SELL_RATIO = 0.7;
const FOOD_SELL_RATIO = 0.2;

/** Gold paid for selling one consumable. */
export function getSellPrice(item: Consumable): number {
    return Math.floor(item.price * (item.category === 'food' ? FOOD_SELL_RATIO : SELL_RATIO));
}

/**
 * Counts a wild-catch reward against the daily limit and returns the part that
 * may still be paid (0 once the limit is reached).
 */
export function claimWildGold(save: Save, reward: number, today: string): number {
    if (save.wildGold.date !== today) { save.wildGold = { date: today, amount: 0 }; }
    const paid = Math.max(0, Math.min(reward, WILD_GOLD_PER_DAY - save.wildGold.amount));
    save.wildGold.amount += paid;
    return paid;
}

/** Rebuilds the daily counter from untrusted data. */
export function sanitizeWildGold(raw: unknown): Save['wildGold'] {
    const { date, amount } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    return {
        date: typeof date === 'string' ? date.slice(0, 10) : '',
        amount: typeof amount === 'number' && Number.isFinite(amount) ? Math.max(0, Math.floor(amount)) : 0,
    };
}
