import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Save } from '../models';
import { SaveManager } from '../save-manager';
import { WindowSession } from '../window-session';

vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof import('node:fs')>() }));

const ui = vi.hoisted(() => ({
    commands: new Map<string, (...args: any[]) => any>(),
    settings: {} as Record<string, unknown>,
    sync: vi.fn(),
    error: vi.fn(),
    output: vi.fn(),
    info: vi.fn(),
    post: vi.fn(),
    clipboardRead: vi.fn(),
    clipboardWrite: vi.fn(),
    quickPick: vi.fn(),
    inputBox: vi.fn(),
    onFileSave: undefined as ((doc: any) => void) | undefined,
    onConfig: undefined as ((event: any) => void) | undefined,
    state: { focused: true },
    onWindowState: undefined as ((state: { focused: boolean }) => void) | undefined,
    onMessage: undefined as ((message: unknown) => Promise<void>) | undefined,
}));

vi.mock('vscode', () => ({
    workspace: {
        getConfiguration: () => ({ get: (key: string, fallback: unknown) => ui.settings[key] ?? fallback }),
        onDidChangeConfiguration: (handler: any) => { ui.onConfig = handler; return { dispose() {} }; },
        onDidSaveTextDocument: (handler: any) => { ui.onFileSave = handler; return { dispose() {} }; },
    },
    window: {
        state: ui.state,
        onDidChangeWindowState: (handler: any) => { ui.onWindowState = handler; return { dispose() {} }; },
        createOutputChannel: () => ({ appendLine: ui.output, dispose() {} }),
        showErrorMessage: (...args: unknown[]) => { ui.error(...args); return Promise.resolve(undefined); },
        showInformationMessage: (...args: unknown[]) => { ui.info(...args); return Promise.resolve(undefined); },
        showWarningMessage: () => Promise.resolve('Import'),
        showQuickPick: ui.quickPick,
        showInputBox: ui.inputBox,
        registerWebviewViewProvider: () => ({ dispose() {} }),
    },
    commands: {
        registerCommand: (name: string, handler: any) => { ui.commands.set(name, handler); return { dispose() {} }; },
        executeCommand: () => Promise.resolve(),
    },
    extensions: { getExtension: () => undefined },
    env: { clipboard: { readText: ui.clipboardRead, writeText: ui.clipboardWrite } },
    Uri: { file: (file: string) => ({ fsPath: file, scheme: 'file', toString: () => file }) },
}));

vi.mock('../webview-provider', () => ({
    WebViewProvider: class {
        static viewType = 'pokemon-pets';
        setMessageHandler(handler: any) { ui.onMessage = handler; }
        setVisibilityHandler() {}
        postMessage(message: unknown) { ui.post(message); }
        dispose() {}
    },
}));

describe('extension save lifecycle', () => {
    let folder: string;
    let file: string;
    let extension: typeof import('../extension');
    let context: any;
    let otherSession: WindowSession | undefined;
    let otherManager: SaveManager | undefined;

    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.useFakeTimers();
        ui.commands.clear();
        ui.settings = { dayNightCycle: false, maxPokemon: 2 };
        ui.onConfig = undefined;
        ui.onFileSave = undefined;
        ui.state.focused = true;
        otherSession = undefined;
        otherManager = undefined;
        ui.sync.mockResolvedValue(undefined);
        ui.clipboardWrite.mockResolvedValue(undefined);
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-pets-lifecycle-test-'));
        file = path.join(folder, 'save.json');
        context = {
            globalStorageUri: { fsPath: folder },
            subscriptions: [],
            globalState: { get: () => undefined, update: ui.sync, setKeysForSync() {} },
        };
        extension = await import('../extension');
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await extension.deactivate();
        otherSession?.dispose();
        otherManager?.cancelPendingSave();
        for (const subscription of context.subscriptions) { subscription.dispose(); }
        vi.useRealTimers();
        if (path.dirname(folder) !== path.resolve(os.tmpdir()) || !path.basename(folder).startsWith('pokemon-pets-lifecycle-test-')) {
            throw new Error('Unsafe test cleanup path');
        }
        fs.rmSync(folder, { recursive: true, force: true });
    });

    function writeGame(count = 1): void {
        const save = new Save();
        save.pets = Array.from({ length: count }, (_, i) => ({
            name: `Pet ${i}`, specie: 'Pikachu', color: 'gen1', hp: 50, stamina: 50, friendship: 70,
        }));
        fs.writeFileSync(file, JSON.stringify(save));
    }

    function openOtherWindow(): void {
        otherManager = new SaveManager(folder);
        otherSession = new WindowSession(folder, {
            acquired() { otherManager!.readOnly = false; otherManager!.loadGame(); },
            releasing() {
                if (!otherManager!.flushSave()) { return false; }
                otherManager!.readOnly = true;
                return true;
            },
            following() {},
            error: ui.error,
        });
        expect(otherSession.initialize(true)).toBe(true);
        otherManager.loadGame();
    }

    it('opens as a follower without duplicate rewards, timers, writes, or conflict notifications', async () => {
        writeGame();
        openOtherWindow();
        const before = fs.readFileSync(file, 'utf8');
        extension.activate(context);
        await ui.onMessage!({ type: 'init' });
        expect(ui.post).toHaveBeenCalledWith({ type: 'session_state', readOnly: true });
        await ui.onMessage!({ type: 'money_delta', value: 500 });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
        expect(ui.sync).not.toHaveBeenCalled();
        expect(ui.error).not.toHaveBeenCalled();
    });

    it('takes control after the other window flushes and refreshes the scene', async () => {
        writeGame();
        openOtherWindow();
        otherManager!.save.inventory.candy = 12;
        otherManager!.scheduleSave();
        extension.activate(context);
        otherSession!.setFocused(false);
        await vi.advanceTimersByTimeAsync(300);
        expect(ui.post).toHaveBeenCalledWith({ type: 'session_state', readOnly: false });
        expect(ui.post).toHaveBeenCalledWith(expect.objectContaining({ type: 'inventory', value: expect.objectContaining({ candy: 12 }) }));
        ui.commands.get('pokemon-pets.toggleAutoFeed')!();
        await extension.deactivate();
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).autoFeed).toBe(true);
        expect(ui.error).not.toHaveBeenCalled();
    });

    it('starts and saves normally when the focus helper is blocked, without error popups or log spam', async () => {
        writeGame();
        const rename = fs.renameSync;
        vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
            if (target === path.join(folder, 'save.focus.json')) {
                throw Object.assign(new Error('focus file busy'), { code: 'EPERM' });
            }
            rename(source, target);
        });
        extension.activate(context);
        expect(ui.commands.has('pokemon-pets.toggleAutoFeed')).toBe(true);
        await vi.advanceTimersByTimeAsync(30_000);
        ui.commands.get('pokemon-pets.toggleAutoFeed')!();
        await extension.deactivate();
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).autoFeed).toBe(true);
        expect(ui.error).not.toHaveBeenCalled();
        expect(ui.output.mock.calls.filter(([line]) => line.includes('focus file busy'))).toHaveLength(1);
    });

    it('does not suppress a real save-file permission failure', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        const before = fs.readFileSync(file, 'utf8');
        const rename = fs.renameSync;
        vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
            if (target === file) { throw Object.assign(new Error('save file denied'), { code: 'EPERM' }); }
            rename(source, target);
        });
        ui.commands.get('pokemon-pets.toggleAutoFeed')!();
        await vi.advanceTimersByTimeAsync(500);
        expect(ui.error).toHaveBeenCalledWith(expect.stringContaining('could not save your progress'));
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
    });

    it('does not show a synchronization error when a focus-event rename is blocked', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        const rename = fs.renameSync;
        vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
            if (target === path.join(folder, 'save.focus.json')) {
                throw Object.assign(new Error('focus file busy'), { code: 'EPERM' });
            }
            rename(source, target);
        });
        ui.state.focused = false;
        ui.onWindowState!(ui.state);
        ui.state.focused = true;
        ui.onWindowState!(ui.state);
        await vi.advanceTimersByTimeAsync(900);
        ui.commands.get('pokemon-pets.toggleAutoFeed')!();
        await extension.deactivate();
        expect(ui.error).not.toHaveBeenCalled();
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).autoFeed).toBe(true);
    });

    it('ignores an old rename dialog after another window takes control', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        ui.quickPick.mockResolvedValue({ index: 0, label: 'Pet 0' });
        let finishInput!: (value: string) => void;
        ui.inputBox.mockImplementation(() => new Promise<string>(resolve => { finishInput = resolve; }));
        const rename = ui.commands.get('pokemon-pets.renamePet')!();
        await Promise.resolve();
        expect(ui.inputBox).toHaveBeenCalled();
        otherManager = new SaveManager(folder);
        otherSession = new WindowSession(folder, {
            acquired() { otherManager!.readOnly = false; otherManager!.loadGame(); },
            releasing: () => true, following() {}, error: ui.error,
        });
        expect(otherSession.initialize(true)).toBe(false);
        ui.state.focused = false;
        ui.onWindowState!({ focused: false });
        otherSession.poll();
        expect(otherSession.isOwner).toBe(true);
        otherManager.save.pets[0].name = 'New owner';
        expect(otherManager.saveGame()).toBe(true);
        ui.post.mockClear();
        finishInput('Old dialog');
        await rename;
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).pets[0].name).toBe('New owner');
        expect(ui.post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'rename_pet' }));
    });

    it('halts on an unrecoverable save without replacing disk or synced progress', async () => {
        fs.writeFileSync(file, '{broken');
        extension.activate(context);
        await extension.deactivate();
        expect(ui.error).toHaveBeenCalledWith(expect.stringContaining('No new game was created'), 'Open save');
        expect(ui.commands.size).toBe(0);
        expect(ui.sync).not.toHaveBeenCalled();
        expect(fs.readFileSync(file, 'utf8')).toBe('{broken');
    });

    it.each([1, 2])('does not rename another pet or crash if the selected pet is removed (%i pets)', async count => {
        writeGame(count);
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        ui.quickPick.mockResolvedValue({ index: 0, label: 'Pet 0' });
        let finishInput!: (value: string) => void;
        ui.inputBox.mockImplementation(() => new Promise<string>(resolve => { finishInput = resolve; }));
        const rename = ui.commands.get('pokemon-pets.renamePet')!();
        await Promise.resolve();
        await ui.commands.get('pokemon-pets.removePet')!();
        ui.post.mockClear();
        finishInput('Wrong pet');
        await rename;
        await extension.deactivate();
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        expect(saved.pets.map((pet: { name: string }) => pet.name)).toEqual(count === 2 ? ['Pet 1'] : []);
        expect(ui.post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'rename_pet' }));
    });

    it('still renames the selected pet when the team has not changed', async () => {
        writeGame(2);
        extension.activate(context);
        ui.quickPick.mockResolvedValue({ index: 1, label: 'Pet 1' });
        ui.inputBox.mockResolvedValue('Sparky');
        await ui.commands.get('pokemon-pets.renamePet')!();
        await extension.deactivate();
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        expect(saved.pets.map((pet: { name: string }) => pet.name)).toEqual(['Pet 0', 'Sparky']);
        expect(ui.post).toHaveBeenCalledWith({ type: 'rename_pet', index: 1, name: 'Sparky' });
    });

    it('keeps the current scene on reload failure and never resets the synced backup', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        // Remove automatic backups to exercise the unrecoverable error branch.
        for (const suffix of ['.bak', '.session.bak']) {
            if (fs.existsSync(file + suffix)) { fs.unlinkSync(file + suffix); }
        }
        fs.writeFileSync(file, '{bad edit');
        ui.post.mockClear();
        ui.sync.mockClear();
        ui.commands.get('pokemon-pets.reloadSaveFile')!();
        expect(ui.post).not.toHaveBeenCalledWith({ type: 'reset' });
        await extension.deactivate();
        expect(ui.sync).not.toHaveBeenCalled();
        expect(fs.readFileSync(file, 'utf8')).toBe('{bad edit');
    });

    it('shows every existing pet even when the configured limit is smaller', () => {
        writeGame(8);
        extension.activate(context);
        ui.commands.get('pokemon-pets.reloadSaveFile')!();
        expect(ui.post.mock.calls.filter(([message]) => message.type === 'spawn_pet')).toHaveLength(8);
        ui.settings.maxPokemon = 1;
        ui.onConfig!({ affectsConfiguration: (key: string) => ['pokemon-pets', 'pokemon-pets.maxPokemon'].includes(key) });
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).pets).toHaveLength(8);
    });

    it('does not issue coding rewards when the player edits the save itself', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        ui.post.mockClear();
        ui.onFileSave!({ uri: { scheme: 'file', fsPath: file, toString: () => file } });
        expect(ui.post).not.toHaveBeenCalled();
    });

    it('never claims import success or resets the scene when persistence fails', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        const before = fs.readFileSync(file, 'utf8');
        ui.post.mockClear();
        ui.info.mockClear();
        ui.clipboardRead.mockResolvedValue(JSON.stringify(new Save()));
        const rename = fs.renameSync;
        vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
            if (target === file) { throw new Error('disk error'); }
            rename(source, target);
        });
        await ui.commands.get('pokemon-pets.importSave')!();
        expect(ui.error).toHaveBeenCalledWith(expect.stringContaining('Import failed'));
        expect(ui.info).not.toHaveBeenCalledWith(expect.stringContaining('successfully'));
        expect(ui.post).not.toHaveBeenCalledWith({ type: 'reset' });
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
        await ui.commands.get('pokemon-pets.exportSave')!();
        expect(JSON.parse(ui.clipboardWrite.mock.calls.at(-1)![0]).pets).toHaveLength(1);
    });

    it('uses a card: consumes it, evolves twice, and persists the result', async () => {
        const save = new Save();
        save.pets = [{ name: 'Bulby', specie: 'Bulbasaur', color: 'generation 1', form: 'Bulbasaur', hp: 40, stamina: 50, friendship: 60 }];
        save.cards.owned = { 'bulbasaur:HR': 1, 'eevee:C': 1 };
        save.cards.seen = { 'bulbasaur:HR': 1, 'eevee:C': 1 };
        save.cards.unlockedLines = { bulbasaur: 1, eevee: 1 };
        fs.writeFileSync(file, JSON.stringify(save));
        extension.activate(context);
        await ui.onMessage!({ type: 'init' });
        ui.post.mockClear();

        await ui.onMessage!({ type: 'use_card', cardId: 'eevee:C', index: 0 });
        expect(ui.post).toHaveBeenCalledExactlyOnceWith({ type: 'card_failed', cardId: 'eevee:C', index: 0, reason: 'wrong_line' });

        ui.post.mockClear();
        await ui.onMessage!({ type: 'use_card', cardId: 'bulbasaur:HR', index: 0 });
        const evolutions = ui.post.mock.calls.map(([m]) => m).filter(m => m.type === 'evolution');
        expect(evolutions).toHaveLength(1);
        expect(evolutions[0]).toMatchObject({ index: 0, form: 'Venusaur', newForm: 'Venusaur' });

        await vi.advanceTimersByTimeAsync(500);
        const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
        expect(disk.pets[0]).toMatchObject({ form: 'Venusaur', candyFed: 25, friendship: 65, hp: 90, stamina: 100 });
        expect(disk.cards.owned).toEqual({ 'eevee:C': 1 });
        expect(disk.progress.counters).toMatchObject({ cardsUsed: 1, evolutions: 2 });
        expect(disk.progress.formsOwned).toMatchObject({ ivysaur: 1, venusaur: 1 });
    });

    it('opens a pack: saves it before the reveal and reports the draw', async () => {
        const save = new Save();
        save.money = 450; // +50 from the daily streak on activation
        save.cards.packsOpened = 9;
        fs.writeFileSync(file, JSON.stringify(save));
        extension.activate(context);
        await ui.onMessage!({ type: 'init' });
        ui.post.mockClear();

        let diskAtReveal: any;
        ui.post.mockImplementation((message: any) => {
            if (message.type === 'pack_result') { diskAtReveal = JSON.parse(fs.readFileSync(file, 'utf8')); }
        });
        await ui.onMessage!({ type: 'open_pack', packId: 'fire', free: false });
        ui.post.mockReset();

        expect(diskAtReveal.money).toBe(200);
        expect(diskAtReveal.inventory.candy).toBe(1);
        expect(diskAtReveal.cards).toMatchObject({ packsOpened: 10, freePacks: 3 });
        expect(Object.values<number>(diskAtReveal.cards.owned).reduce((a, b) => a + b, 0)).toBe(5);
        expect(diskAtReveal.progress.counters.goldSpentTotal).toBe(300);

        await ui.onMessage!({ type: 'open_pack', packId: 'fire' });
        expect(ui.post).toHaveBeenCalledExactlyOnceWith({ type: 'pack_failed', packId: 'fire' });

        ui.post.mockClear();
        await ui.onMessage!({ type: 'open_pack', packId: 'general', free: true });
        expect(ui.post).toHaveBeenCalledWith(expect.objectContaining({ type: 'pack_result', packId: 'general', bonusCandy: 0 }));
        expect(ui.post).toHaveBeenCalledWith({ type: 'money', value: 200 });
        expect(ui.post).toHaveBeenCalledWith({ type: 'cards', value: expect.objectContaining({ freePacks: 2 }) });
    });

    it('sends the team with levels, and opens the Pokédex only on request', async () => {
        const save = new Save();
        save.pets = [{ name: 'Bulby', specie: 'Bulbasaur', color: 'generation 1', form: 'Bulbasaur', candyFed: 9, hp: 50, stamina: 50, friendship: 60 }];
        save.cards.owned = { 'bulbasaur:C': 1 };
        fs.writeFileSync(file, JSON.stringify(save));
        extension.activate(context);
        await ui.onMessage!({ type: 'init' });
        ui.post.mockClear();

        await ui.onMessage!({ type: 'request_cards' });
        expect(ui.post).toHaveBeenCalledExactlyOnceWith({ type: 'cards', value: expect.objectContaining({
            team: [{ index: 0, name: 'Bulby', lineId: 'bulbasaur', level: 9, nextFormLevel: 10 }],
        }) });

        await ui.onMessage!({ type: 'use_card', cardId: 'bulbasaur:C', index: 0 });
        expect(ui.post).toHaveBeenCalledWith(expect.objectContaining({ type: 'pokedex', open: false }));
        expect(ui.post).toHaveBeenLastCalledWith({ type: 'cards', value: expect.objectContaining({
            team: [{ index: 0, name: 'Bulby', lineId: 'bulbasaur', level: 11, nextFormLevel: 25 }],
        }) });

        await ui.onMessage!({ type: 'request_pokedex' });
        expect(ui.post).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'pokedex', open: true }));
    });

    it('only adds unlocked species', async () => {
        const save = new Save();
        fs.writeFileSync(file, JSON.stringify(save));
        extension.activate(context);
        await ui.onMessage!({ type: 'init' });
        const addPet = ui.commands.get('pokemon-pets.addPet')!;

        // Nothing unlocked: points to the packs without asking anything
        ui.info.mockClear();
        await addPet();
        expect(ui.quickPick).not.toHaveBeenCalled();
        expect(ui.info).toHaveBeenCalledWith(expect.stringContaining('card pack'), 'Open Card Packs');

        // A gift unlocks its line only; Bulbasaur (index 0) stays locked
        const { encodeGiftCode } = await import('../gift-code');
        ui.clipboardRead.mockResolvedValue(encodeGiftCode({ name: 'Gift', specie: 'Charmander', color: 'generation 1', form: 'Charmander' }));
        await ui.commands.get('pokemon-pets.importPokemon')!();
        ui.quickPick.mockResolvedValueOnce('generation 1').mockImplementationOnce(async (items: any[]) => items[0]);
        ui.inputBox.mockResolvedValue('Buddy');
        await addPet();
        const offered = ui.quickPick.mock.calls[1][0] as { label: string }[];
        expect(offered.slice(0, 2).map(i => i.label)).toEqual(['$(lock) Bulbasaur', 'Charmander']);
        expect(ui.inputBox).not.toHaveBeenCalled();

        ui.quickPick.mockResolvedValueOnce('generation 1').mockImplementationOnce(async (items: any[]) => items[1]);
        await addPet();
        await vi.advanceTimersByTimeAsync(500);
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).pets.map((p: any) => p.name)).toEqual(['Gift', 'Buddy']);
    });

    it('keeps Rare Candy out of the shop, limits plants, and caps wild gold', async () => {
        const save = new Save();
        save.money = 5000;
        const plant = { x: 0, y: 0, plantId: 'oran_berry_plant', phase: 0, phaseStartTime: new Date().toISOString() };
        save.plants = Array.from({ length: 100 }, () => ({ ...plant }));
        fs.writeFileSync(file, JSON.stringify(save));
        extension.activate(context);
        await ui.onMessage!({ type: 'init' });
        ui.post.mockClear();

        await ui.onMessage!({ type: 'buy_consumable', consumableId: 'candy', quantity: 1 });
        expect(ui.post).not.toHaveBeenCalled();

        // An older garden keeps all of its plants but cannot grow further
        await ui.onMessage!({ type: 'add_plant', plantId: 'oran_berry_plant', x: 0, y: 0 });
        expect(ui.post).toHaveBeenCalledWith({ type: 'show_message', text: 'You can only grow 12 plants!' });

        for (let i = 0; i < 10; i++) { await ui.onMessage!({ type: 'wild_pokemon_caught' }); }
        expect(ui.post).toHaveBeenCalledWith({ type: 'show_message', text: expect.stringContaining('daily limit') });

        await vi.advanceTimersByTimeAsync(500);
        const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
        expect(disk.plants).toHaveLength(100);
        expect(disk.wildGold.amount).toBe(300);
        expect(disk.progress.counters.wildCaught).toBe(10);
        expect(disk.inventory.candy).toBeUndefined();
    });

    it('preserves cards across export and import, and migrates imports without them', async () => {
        const save = new Save();
        save.cards = {
            owned: { 'eevee:HR': 2 }, seen: { 'eevee:HR': 1, 'riolu:C': 1 },
            unlockedLines: { eevee: 1, riolu: 1 }, packsOpened: 7, freePacks: 1,
        };
        fs.writeFileSync(file, JSON.stringify(save));
        extension.activate(context);
        await ui.commands.get('pokemon-pets.exportSave')!();
        const exported = ui.clipboardWrite.mock.calls[0][0] as string;

        const old = JSON.parse(exported);
        delete old.cards;
        old.pets = [{ name: 'Old', specie: 'Shinx', color: 'generation 4' }];
        ui.clipboardRead.mockResolvedValue(JSON.stringify(old));
        await ui.commands.get('pokemon-pets.importSave')!();
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).cards).toEqual({
            owned: {}, seen: {}, unlockedLines: { shinx: 1 }, packsOpened: 0, freePacks: 3,
        });

        ui.clipboardRead.mockResolvedValue(exported);
        await ui.commands.get('pokemon-pets.importSave')!();
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).cards).toEqual(save.cards);
    });

    it('rejects unrelated JSON imports instead of clearing the game', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        const before = fs.readFileSync(file, 'utf8');
        ui.clipboardRead.mockResolvedValue('{}');
        await ui.commands.get('pokemon-pets.importSave')!();
        expect(ui.error).toHaveBeenCalledWith(expect.stringContaining('invalid JSON or format'));
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
    });

    it('flushes the latest game and awaits the final Settings Sync backup on shutdown', async () => {
        writeGame();
        extension.activate(context);
        ui.commands.get('pokemon-pets.toggleAutoFeed')!();
        await extension.deactivate();
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        expect(saved.autoFeed).toBe(true);
        expect(JSON.parse(ui.sync.mock.calls.at(-1)![1])).toEqual(saved);
    });

    it('waits for an in-flight sync before writing the shutdown snapshot', async () => {
        writeGame();
        let finishFirst!: () => void;
        ui.sync.mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve; }));
        extension.activate(context);
        await Promise.resolve();
        expect(ui.sync).toHaveBeenCalledTimes(1);
        ui.commands.get('pokemon-pets.toggleAutoFeed')!();
        let shutdownDone = false;
        const stopping = extension.deactivate().then(() => { shutdownDone = true; });
        await Promise.resolve();
        expect(shutdownDone).toBe(false);
        expect(ui.sync).toHaveBeenCalledTimes(1);
        finishFirst();
        await stopping;
        expect(ui.sync).toHaveBeenCalledTimes(2);
        expect(JSON.parse(ui.sync.mock.calls.at(-1)![1]).autoFeed).toBe(true);
    });

    it('rejects late commands, rewards, messages and dialog results during shutdown', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        ui.quickPick.mockResolvedValue({ index: 0, label: 'Pet 0' });
        let finishInput!: (value: string) => void;
        ui.inputBox.mockImplementation(() => new Promise<string>(resolve => { finishInput = resolve; }));
        const rename = ui.commands.get('pokemon-pets.renamePet')!();
        await Promise.resolve();
        ui.commands.get('pokemon-pets.toggleAutoFeed')!();
        let finishSync!: () => void;
        ui.sync.mockImplementationOnce(() => new Promise<void>(resolve => { finishSync = resolve; }));
        const stopping = extension.deactivate();
        await Promise.resolve();
        try {
            const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
            ui.commands.get('pokemon-pets.toggleAutoFeed')!();
            const source = path.join(folder, '..', 'example.ts');
            ui.onFileSave!({ uri: { scheme: 'file', fsPath: source, toString: () => source } });
            await ui.onMessage!({ type: 'money_delta', value: 100 });
            finishInput('Too late');
            await rename;
            await ui.commands.get('pokemon-pets.exportSave')!();
            expect(JSON.parse(ui.clipboardWrite.mock.calls.at(-1)![0])).toEqual(snapshot);
        } finally {
            finishSync();
            await stopping;
        }
    });

    it('keeps ownership until shutdown sync completes despite focus events and polling', async () => {
        writeGame();
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(500);
        ui.commands.get('pokemon-pets.toggleAutoFeed')!();
        let finishSync!: () => void;
        ui.sync.mockImplementationOnce(() => new Promise<void>(resolve => { finishSync = resolve; }));
        const stopping = extension.deactivate();
        await Promise.resolve();
        try {
            otherSession = new WindowSession(folder, {
                acquired() {}, releasing: () => true, following() {}, error: ui.error,
            });
            expect(otherSession.initialize(true)).toBe(false);
            ui.state.focused = false;
            ui.onWindowState!({ focused: false });
            await vi.advanceTimersByTimeAsync(600);
            otherSession.poll();
            expect(otherSession.isOwner).toBe(false);
        } finally {
            finishSync();
            await stopping;
        }
        otherSession!.poll();
        expect(otherSession!.isOwner).toBe(true);
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).autoFeed).toBe(true);
    });

    it('retries a failed Settings Sync update instead of treating it as backed up', async () => {
        writeGame();
        ui.sync.mockRejectedValueOnce(new Error('Sync failed'));
        extension.activate(context);
        await vi.advanceTimersByTimeAsync(0);
        expect(ui.sync).toHaveBeenCalledTimes(1);
        await extension.deactivate();
        expect(ui.sync).toHaveBeenCalledTimes(2);
        expect(JSON.parse(ui.sync.mock.calls.at(-1)![1])).toEqual(JSON.parse(fs.readFileSync(file, 'utf8')));
    });
});
