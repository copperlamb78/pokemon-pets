//Auto Battle UI and playback.
//Loaded before main.js: only declarations here, nothing runs at load time.

const BATTLE_TURN_MS = 550;
const BATTLE_DIFFICULTIES = [
    { id: 'easy', label: 'Easy' },
    { id: 'normal', label: 'Normal' },
    { id: 'hard', label: 'Hard' },
];

let battleTeam = [];
let battleMaxTeamSize = 6;
let battleStaminaCost = 5;
let battleRecord = { fought: 0, won: 0 };
let battleStreak = { current: 0, best: 0 };
let selectedBattleIndices = [];
let battleSelectionInitialized = false;
let battleDifficulty = 'normal';
let battlePending = false;
let battleTimer = null;
let battleSpeed = 1;
let currentBattle = null;
let battleTurnIndex = 0;
let battleHpState = { player: [], enemy: [] };
let battleLogEntries = [];

function createBattleEl(tag, className, text) {
    const el = document.createElement(tag);
    if (tag === 'button') { el.type = 'button'; }
    if (className) { el.className = className; }
    if (text !== undefined) { el.innerText = text; }
    return el;
}

function stopBattlePlayback() {
    if (battleTimer) {
        clearTimeout(battleTimer);
        battleTimer = null;
    }
}

function resetBattleView() {
    stopBattlePlayback();
    battlePending = false;
    currentBattle = null;
    battleTurnIndex = 0;
    battleLogEntries = [];
}

function openBattleMenu() {
    resetBattleView();
    renderBattleLobby();
    Menus.toggle('battleMenu', true);
    vscode.postMessage({ type: 'request_battle_team' });
}

function createFighterSprite(fighter) {
    const img = createBattleEl('img', 'battleSprite');
    img.src = `${Game.mediaURI}sprites/pokemons/${fighter.sprite}.png`;
    img.alt = fighter.name;
    img.style.width = img.style.height = `${fighter.spriteSize}px`;
    return img;
}

function createGroupBadge(group) {
    const dot = createBattleEl('span', 'battleGroupDot');
    dot.setAttribute('group', group);
    dot.title = group;
    return dot;
}

function renderBattleLobby(errorMessage) {
    const content = document.getElementById('battleContent');
    const buttons = document.getElementById('battleButtons');
    const status = document.getElementById('battleStatus');
    content.innerHTML = '';
    buttons.innerHTML = '';
    status.innerText = 'Auto Battle';

    if (battleTeam.length === 0) {
        content.appendChild(createBattleEl('p', 'battleEmpty', 'Add at least one Pokémon to start a battle!'));
        return;
    }

    // Record + streak + stamina note
    const losses = Math.max(0, battleRecord.fought - battleRecord.won);
    const metaRow = createBattleEl('div', 'battleLobbyMeta');
    metaRow.append(
        createBattleEl('span', 'battleRecordBadge', `Wins: ${battleRecord.won}  Losses: ${losses}`),
        createBattleEl('span', battleStreak.current > 0 ? 'battleStreakBadge active' : 'battleStreakBadge', `Streak: ${battleStreak.current} (Best ${battleStreak.best})`),
        createBattleEl('span', 'battleStaminaNote', `-${battleStaminaCost} STA`),
    );
    content.appendChild(metaRow);

    // Difficulty selector
    const diffRow = createBattleEl('div', 'battleDiffRow');
    for (const diff of BATTLE_DIFFICULTIES) {
        const btn = createBattleEl('button', 'cardButton battleDiffBtn', diff.label);
        if (diff.id === battleDifficulty) { btn.setAttribute('active', ''); }
        btn.onclick = () => {
            battleDifficulty = diff.id;
            renderBattleLobby();
        };
        diffRow.appendChild(btn);
    }
    content.appendChild(diffRow);

    // Team picker (choose up to battleMaxTeamSize Pokémon)
    content.appendChild(createBattleEl('div', 'battleSectionLabel', `Select Team (${selectedBattleIndices.length}/${battleMaxTeamSize})`));
    const teamList = createBattleEl('div', 'battleTeamList');
    for (const f of battleTeam) {
        const idx = typeof f.petIndex === 'number' ? f.petIndex : battleTeam.indexOf(f);
        const selectedPos = selectedBattleIndices.indexOf(idx);
        const isSelected = selectedPos >= 0;
        const atCap = !isSelected && selectedBattleIndices.length >= battleMaxTeamSize;

        const row = createBattleEl('button', `battleTeamCard battleTeamPick${isSelected ? ' selected' : ''}`);
        row.disabled = atCap;
        row.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        row.onclick = () => {
            const pos = selectedBattleIndices.indexOf(idx);
            if (pos >= 0) {
                selectedBattleIndices.splice(pos, 1);
            } else if (selectedBattleIndices.length < battleMaxTeamSize) {
                selectedBattleIndices.push(idx);
            }
            renderBattleLobby();
        };

        const orderBadge = createBattleEl('span', 'battleOrderBadge', isSelected ? String(selectedPos + 1) : '+');
        row.append(orderBadge, createFighterSprite(f));
        const info = createBattleEl('div', 'battleTeamInfo');
        const nameRow = createBattleEl('div', 'battleTeamName');
        nameRow.append(createGroupBadge(f.group), createBattleEl('span', '', f.name));
        info.append(
            nameRow,
            createBattleEl('div', 'battleTeamMeta', `Lv.${f.level}  HP ${f.maxHp}  ATK ${f.attack}`),
        );
        row.appendChild(info);
        teamList.appendChild(row);
    }
    content.appendChild(teamList);

    if (errorMessage) {
        content.appendChild(createBattleEl('div', 'battleError', errorMessage));
    }

    const startBtn = createBattleEl('button', 'cardButton battleStartBtn', battlePending ? 'Searching...' : 'Start Battle');
    startBtn.disabled = battlePending || selectedBattleIndices.length === 0;
    startBtn.onclick = () => {
        if (battlePending || selectedBattleIndices.length === 0) { return; }
        battlePending = true;
        startBtn.disabled = true;
        startBtn.innerText = 'Searching...';
        vscode.postMessage({
            type: 'start_battle',
            difficulty: battleDifficulty,
            teamIndices: [...selectedBattleIndices],
        });
    };
    buttons.appendChild(startBtn);
}

function getActiveIndicesAtTurn(result, turnCount) {
    let pIdx = 0;
    let eIdx = 0;
    const pHp = result.playerTeam.map(f => f.maxHp);
    const eHp = result.enemyTeam.map(f => f.maxHp);
    for (let i = 0; i < turnCount && i < result.turns.length; i++) {
        const t = result.turns[i];
        if (t.attackerSide === 'player') {
            if (typeof t.attackerHpAfter === 'number') { pHp[t.attackerIndex] = t.attackerHpAfter; }
            eHp[t.defenderIndex] = t.defenderHpAfter;
            if (t.fainted && eIdx < result.enemyTeam.length - 1) { eIdx++; }
        } else {
            if (typeof t.attackerHpAfter === 'number') { eHp[t.attackerIndex] = t.attackerHpAfter; }
            pHp[t.defenderIndex] = t.defenderHpAfter;
            if (t.fainted && pIdx < result.playerTeam.length - 1) { pIdx++; }
        }
    }
    return { pIdx, eIdx, pHp, eHp };
}

function createTeamDots(hpList, activeIdx) {
    const row = createBattleEl('div', 'battleTeamDots');
    for (let i = 0; i < hpList.length; i++) {
        const state = hpList[i] <= 0 ? 'fainted' : i === activeIdx ? 'active' : 'alive';
        const dot = createBattleEl('span', `battleBallDot ${state}`);
        row.appendChild(dot);
    }
    return row;
}

function createArenaSlot(fighter, hp, label, hitText, animClass, hpList, activeIdx) {
    const slot = createBattleEl('div', 'battleFighterSlot');
    const ratio = Math.max(0, Math.min(1, hp / (fighter.maxHp || 1)));

    slot.appendChild(createBattleEl('div', 'battleSideLabel', label));
    const spriteWrap = createBattleEl('div', 'battleSpriteWrap');
    const sprite = createFighterSprite(fighter);
    if (hp <= 0) { sprite.classList.add('fainted'); }
    if (animClass) { sprite.classList.add(animClass); }
    spriteWrap.appendChild(sprite);
    if (hitText) {
        const popup = createBattleEl('span', hitText.startsWith('+') ? 'battleHitText heal' : 'battleHitText', hitText);
        spriteWrap.appendChild(popup);
    }
    slot.appendChild(spriteWrap);

    const nameRow = createBattleEl('div', 'battleFighterName');
    nameRow.append(createGroupBadge(fighter.group), createBattleEl('span', '', `${fighter.name} Lv.${fighter.level}`));
    slot.appendChild(nameRow);

    const bar = createBattleEl('div', 'battleHpBar');
    const fill = createBattleEl('div', 'battleHpFill');
    fill.style.width = `${Math.round(ratio * 100)}%`;
    fill.setAttribute('hp-state', ratio <= 0.25 ? 'low' : ratio <= 0.55 ? 'mid' : 'high');
    bar.appendChild(fill);
    slot.appendChild(bar);
    slot.appendChild(createBattleEl('div', 'battleHpText', `${hp}/${fighter.maxHp} HP`));
    if (Array.isArray(hpList)) {
        slot.appendChild(createTeamDots(hpList, activeIdx));
    }

    return slot;
}

function renderBattleFrame(lastTurn) {
    if (!currentBattle) { return; }
    const result = currentBattle;
    const content = document.getElementById('battleContent');
    const buttons = document.getElementById('battleButtons');
    const status = document.getElementById('battleStatus');
    content.innerHTML = '';
    buttons.innerHTML = '';

    const { pIdx, eIdx, pHp, eHp } = getActiveIndicesAtTurn(result, battleTurnIndex);
    const pFighter = result.playerTeam[pIdx];
    const eFighter = result.enemyTeam[eIdx];

    status.innerText = `Round ${lastTurn ? lastTurn.round : 1}`;

    const pRemaining = pHp.filter(h => h > 0).length;
    const eRemaining = eHp.filter(h => h > 0).length;

    const arena = createBattleEl('div', 'battleArena');
    const pHit = lastTurn
        ? (lastTurn.attackerSide === 'enemy' ? `-${lastTurn.damage}${lastTurn.crit ? '!' : ''}` : lastTurn.selfHeal > 0 ? `+${lastTurn.selfHeal}` : '')
        : '';
    const eHit = lastTurn
        ? (lastTurn.attackerSide === 'player' ? `-${lastTurn.damage}${lastTurn.crit ? '!' : ''}` : lastTurn.selfHeal > 0 ? `+${lastTurn.selfHeal}` : '')
        : '';
    const pAnim = lastTurn ? (lastTurn.attackerSide === 'player' ? 'lunge-right' : 'hit-shake') : '';
    const eAnim = lastTurn ? (lastTurn.attackerSide === 'enemy' ? 'lunge-left' : 'hit-shake') : '';

    arena.append(
        createArenaSlot(pFighter, pHp[pIdx], `You (${pRemaining}/${result.playerTeam.length})`, pHit, pAnim, pHp, pIdx),
        createBattleEl('span', 'battleVs', 'VS'),
        createArenaSlot(eFighter, eHp[eIdx], `Rival (${eRemaining}/${result.enemyTeam.length})`, eHit, eAnim, eHp, eIdx),
    );
    content.appendChild(arena);

    const logBox = createBattleEl('div', 'battleLog');
    for (const line of battleLogEntries.slice(-4)) {
        logBox.appendChild(createBattleEl('div', 'battleLogLine', line));
    }
    content.appendChild(logBox);

    const speedBtn = createBattleEl('button', 'cardButton', `Speed ${battleSpeed}x`);
    speedBtn.onclick = () => {
        battleSpeed = battleSpeed === 1 ? 2 : 1;
        speedBtn.innerText = `Speed ${battleSpeed}x`;
    };
    const skipBtn = createBattleEl('button', 'cardButton', 'Skip');
    skipBtn.onclick = () => {
        stopBattlePlayback();
        battleTurnIndex = result.turns.length;
        renderBattleResult();
    };
    buttons.append(speedBtn, skipBtn);
}

function renderBattleResult() {
    if (!currentBattle) { return; }
    const result = currentBattle;
    const content = document.getElementById('battleContent');
    const buttons = document.getElementById('battleButtons');
    const status = document.getElementById('battleStatus');
    content.innerHTML = '';
    buttons.innerHTML = '';

    const won = result.winner === 'player';
    status.innerText = won ? 'Victory!' : 'Defeat';

    const banner = createBattleEl('div', won ? 'battleBanner win' : 'battleBanner lose', won ? 'You Won!' : 'You Lost...');
    content.appendChild(banner);

    const summary = createBattleEl('div', 'battleResultSummary');
    summary.appendChild(createBattleEl('div', 'battleResultRow', `Rounds: ${result.rounds}`));
    summary.appendChild(createBattleEl('div', 'battleResultRow', `Difficulty: ${result.difficulty}`));
    if (result.rewards.gold > 0) {
        summary.appendChild(createBattleEl('div', 'battleResultRow reward', `+${result.rewards.gold} Gold`));
    }
    if (result.rewards.friendship > 0) {
        summary.appendChild(createBattleEl('div', 'battleResultRow reward', `+${result.rewards.friendship} Friendship`));
    }
    if (result.streak) {
        if (won && result.streak.current > 0) {
            summary.appendChild(createBattleEl('div', 'battleResultRow bonus', `Win Streak: ${result.streak.current} (Best ${result.streak.best})`));
            if (result.streak.bonusGold > 0) {
                summary.appendChild(createBattleEl('div', 'battleResultRow bonus', `+${result.streak.bonusGold} Streak Gold`));
            }
        } else if (!won && result.streak.previous > 0) {
            summary.appendChild(createBattleEl('div', 'battleResultRow muted', `Streak ended (${result.streak.previous} wins)`));
        }
    }
    if (result.rewards.bonusPack > 0) {
        summary.appendChild(createBattleEl('div', 'battleResultRow bonus', `+${result.rewards.bonusPack} Free Card Pack!`));
    }
    if (result.rewards.bonusCandy > 0) {
        summary.appendChild(createBattleEl('div', 'battleResultRow bonus', `+${result.rewards.bonusCandy} Rare Candy!`));
    }
    summary.appendChild(createBattleEl('div', 'battleResultRow muted', `-${battleStaminaCost} Stamina per pet`));
    content.appendChild(summary);

    const againBtn = createBattleEl('button', 'cardButton', 'Fight Again');
    againBtn.onclick = () => {
        resetBattleView();
        renderBattleLobby();
        vscode.postMessage({ type: 'request_battle_team' });
    };
    const closeBtn = createBattleEl('button', 'cardButton', 'Close');
    closeBtn.onclick = () => Menus.close();
    buttons.append(againBtn, closeBtn);
}

function advanceBattleTurn() {
    if (!currentBattle) { return; }
    if (battleTurnIndex >= currentBattle.turns.length) {
        renderBattleResult();
        return;
    }

    const turn = currentBattle.turns[battleTurnIndex];
    battleTurnIndex++;

    const tags = [];
    if (turn.crit) { tags.push('CRIT!'); }
    if (turn.effectiveness > 1) { tags.push('Super!'); }
    else if (turn.effectiveness < 1) { tags.push('Weak'); }
    if (turn.effect === 'burn') { tags.push('Burn!'); }
    else if (turn.effect === 'heal' && turn.selfHeal > 0) { tags.push(`Heal +${turn.selfHeal}`); }
    else if (turn.effect === 'drain' && turn.selfHeal > 0) { tags.push(`Drain +${turn.selfHeal}`); }
    const tag = tags.length > 0 ? ` [${tags.join(' ')}]` : '';
    const ko = turn.fainted ? ' (KO!)' : '';
    battleLogEntries.push(`${turn.attackerName} -> ${turn.defenderName}: -${turn.damage}${tag}${ko}`);

    renderBattleFrame(turn);

    if (battleTurnIndex < currentBattle.turns.length) {
        battleTimer = setTimeout(advanceBattleTurn, Math.round(BATTLE_TURN_MS / battleSpeed));
    } else {
        battleTimer = setTimeout(renderBattleResult, Math.round(800 / battleSpeed));
    }
}

function startBattlePlayback(result) {
    stopBattlePlayback();
    battlePending = false;
    currentBattle = result;
    battleTurnIndex = 0;
    battleLogEntries = [];
    battleHpState = {
        player: result.playerTeam.map(f => f.maxHp),
        enemy: result.enemyTeam.map(f => f.maxHp),
    };
    Menus.toggle('battleMenu', true);
    renderBattleFrame(null);
    battleTimer = setTimeout(advanceBattleTurn, Math.round(BATTLE_TURN_MS / battleSpeed));
}

function handleBattleMessage(message) {
    switch (message.type) {
        case 'battle_team': {
            battleTeam = Array.isArray(message.value?.team) ? message.value.team : [];
            if (typeof message.value?.maxTeamSize === 'number') {
                battleMaxTeamSize = message.value.maxTeamSize;
            }
            if (typeof message.value?.staminaCost === 'number') {
                battleStaminaCost = message.value.staminaCost;
            }
            if (message.value?.record && typeof message.value.record.fought === 'number') {
                battleRecord = {
                    fought: message.value.record.fought,
                    won: message.value.record.won ?? 0,
                };
            }
            if (message.value?.streak && typeof message.value.streak.current === 'number') {
                battleStreak = {
                    current: message.value.streak.current,
                    best: message.value.streak.best ?? 0,
                };
            }
            const validIndices = new Set(battleTeam.map((f, i) => typeof f.petIndex === 'number' ? f.petIndex : i));
            selectedBattleIndices = selectedBattleIndices.filter(i => validIndices.has(i));
            if (!battleSelectionInitialized || selectedBattleIndices.length === 0) {
                selectedBattleIndices = battleTeam
                    .slice(0, battleMaxTeamSize)
                    .map((f, i) => typeof f.petIndex === 'number' ? f.petIndex : i);
                battleSelectionInitialized = battleTeam.length > 0;
            }
            if (Menus.current === 'battleMenu' && !currentBattle) {
                renderBattleLobby();
            }
            break;
        }
        case 'battle_result': {
            if (message.value) {
                startBattlePlayback(message.value);
            }
            break;
        }
        case 'battle_failed': {
            battlePending = false;
            const secs = message.retryInMs ? Math.ceil(message.retryInMs / 1000) : 0;
            const text = message.reason === 'no_pets'
                ? 'Add at least one Pokémon first!'
                : message.reason === 'no_pets_selected'
                    ? 'Select at least one Pokémon!'
                    : message.reason === 'cooldown'
                        ? `Wait ${secs}s before battling again.`
                        : 'Could not start battle.';
            if (Menus.current === 'battleMenu' && !currentBattle) {
                renderBattleLobby(text);
            } else {
                showMessage(text);
            }
            break;
        }
    }
}
