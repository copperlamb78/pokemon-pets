//Card packs, pack opening, and the card album.
//Loaded before main.js: only declarations here, nothing runs at load time.

//Card catalog (lines, rarities, packs, odds) - sent by the extension on init
let cardCatalog = { rarities: [], lines: [], packs: [], slots: [], freePackId: '', groupChance: 0 };

//Collection state: { owned, seen, unlockedLines, freePacks, team } - sent on every change
let cardState = { owned: {}, seen: {}, unlockedLines: {}, freePacks: 0, team: [] };

//Rarity id → symbol drawn on the card (colors live in main.css)
const CARD_SYMBOLS = { C: '●', U: '◆', R: '★', RR: '★★', UR: '★★', IR: '★', SIR: '★★', HR: '★★★' };

const CARD_GROUP_NAMES = { grass: 'Grass', fire: 'Fire', water: 'Water', mystic: 'Mystic' };

const CARD_FAIL_MESSAGES = {
    not_owned: 'None left!',
    invalid_pet: 'That Pokémon is gone!',
    wrong_line: 'Wrong Pokémon for this card!',
    max_level: 'Already at max level!',
};

/** True while the extension is opening a pack (blocks double clicks). */
let packPending = false;
/** Card selected in the album: { lineId, rarity } or null. */
let selectedCard = null;

function cardLine(lineId) { return cardCatalog.lines.find(l => l.id === lineId); }
function cardRarity(rarity) { return cardCatalog.rarities.find(r => r.id === rarity); }
function cardCount(lineId, rarity) { return cardState.owned[`${lineId}:${rarity}`] ?? 0; }

function createCardElement(tag, className, text) {
    const el = document.createElement(tag);
    if (tag === 'button') { el.type = 'button'; }
    el.className = className;
    if (text !== undefined) { el.innerText = text; }
    return el;
}

function createCardButton(text, onClick) {
    const button = createCardElement('button', 'cardButton', text);
    button.onclick = onClick;
    return button;
}

//Card & pack drawings

/** First idle frame of a line's sprite, as shown on cards of that rarity. */
function createCardSprite(line, rarity) {
    const stage = rarity === 'C' ? 0 : rarity === 'U' ? 1 : 2;
    const art = line.art[stage];
    const sprite = createCardElement('img', 'cardSprite');
    sprite.src = `${Game.mediaURI}sprites/pokemons/${art.sprite}.png`;
    sprite.alt = '';
    sprite.style.width = sprite.style.height = `${art.size}px`;
    return sprite;
}

function createCardSymbol(rarity) {
    const symbol = createCardElement('span', 'cardSymbol', CARD_SYMBOLS[rarity]);
    symbol.setAttribute('rarity', rarity);
    return symbol;
}

/** Full card front. */
function createCardFace(line, rarity) {
    const face = createCardElement('span', 'cardFace');
    face.setAttribute('rarity', rarity);
    face.append(
        createCardElement('span', 'cardName', line.name),
        createCardSprite(line, rarity),
        createCardSymbol(rarity),
    );
    return face;
}

function createPackArt(pack) {
    const art = createCardElement('span', 'packArt');
    art.setAttribute('group', pack.group ?? 'general');
    const ball = document.createElement('img');
    ball.src = `${Game.mediaURI}sprites/ui/ball.png`;
    ball.alt = '';
    art.append(ball);
    return art;
}

//Store pages

function prepareStorePage(grid, onBack) {
    const content = document.getElementById('storeContent');
    content.innerHTML = '';
    content.classList.toggle('storeGrid', grid);
    content.classList.remove('groundTilesGrid');
    const backButton = document.getElementById('storeBackBtn');
    backButton.innerText = 'Back';
    backButton.onclick = onBack;
    return content;
}

function openStorePacksMenu() {
    lastStoreView = { type: 'packs' };
    const content = prepareStorePage(true, openStoreMenu);

    for (const pack of cardCatalog.packs) {
        const free = pack.id === cardCatalog.freePackId ? cardState.freePacks : 0;
        const element = createStoreItem(pack.name, pack.price, free > 0 ? `${free} free` : undefined);
        element.prepend(createPackArt(pack));
        element.onclick = () => openStorePackPage(pack.id);
        content.appendChild(element);
    }

    resetMenuScroll(content);
    Menus.toggle('store', true);
}

/** Pack details: open buttons first, then the odds of every card slot. */
function openStorePackPage(packId) {
    const pack = cardCatalog.packs.find(p => p.id === packId);
    if (!pack) { return; }
    packPending = false;
    const content = prepareStorePage(false, openStorePacksMenu);

    const header = createCardElement('div', 'packHeader');
    const info = createCardElement('div', 'packInfo');
    const count = cardCatalog.slots.length;
    info.append(
        createCardElement('span', '', pack.name),
        createCardElement('span', 'cardNote', pack.group
            ? `${count} cards. ${Math.round(cardCatalog.groupChance * 100)}% of them are always ${CARD_GROUP_NAMES[pack.group]}.`
            : `${count} cards from any Pokémon.`),
    );
    header.append(createPackArt(pack), info);
    content.append(header, createPackButtons(pack), createPackOdds());

    resetMenuScroll(content);
    Menus.toggle('store', true);
}

/** Buttons that open a pack: free ones first, then the paid one. */
function createPackButtons(pack) {
    const row = createCardElement('div', 'cardButtonRow');
    if (pack.id === cardCatalog.freePackId && cardState.freePacks > 0) {
        row.append(createCardButton(`Open free (${cardState.freePacks})`, () => requestPack(pack, true)));
    }
    const buy = createCardButton('Open · ', () => requestPack(pack, false));
    const price = createCardElement('span', 'storeButtonMoney', `${pack.price}$`);
    price.toggleAttribute('expensive', pack.price > Game.money);
    buy.append(price);
    row.append(buy);
    return row;
}

function createPackOdds() {
    const list = createCardElement('div', 'packOdds');
    const slots = cardCatalog.slots;
    for (let first = 0; first < slots.length;) {
        //Merge consecutive slots that share the same odds
        const key = JSON.stringify(slots[first]);
        let last = first;
        while (last + 1 < slots.length && JSON.stringify(slots[last + 1]) === key) { last++; }

        const title = first === last ? `Card ${first + 1}` : `Cards ${first + 1}-${last + 1}, each`;
        list.append(createCardElement('div', 'packOddsTitle', title));
        for (const { rarity, percent } of slots[first]) {
            const row = createCardElement('div', 'packOddsRow');
            row.append(
                createCardSymbol(rarity),
                createCardElement('span', 'packOddsName', cardRarity(rarity).name),
                createCardElement('span', '', `${percent}%`),
            );
            list.append(row);
        }
        first = last + 1;
    }
    return list;
}

function requestPack(pack, free) {
    if (packPending) { return; }
    if (!free && Game.money < pack.price) {
        Game.showMessage('Not enough gold!');
        return;
    }
    packPending = true;
    vscode.postMessage({ type: 'open_pack', packId: pack.id, free });
}

//Pack opening

/** Shows the drawn cards face down, best one last. The save already has them. */
function showPackOpening(result) {
    const pack = cardCatalog.packs.find(p => p.id === result.packId);
    const content = document.getElementById('packOpeningContent');
    const buttons = document.getElementById('packOpeningButtons');
    if (!pack) { return; }

    document.getElementById('packOpeningTitle').innerText = pack.name;
    content.innerHTML = '';
    buttons.innerHTML = '';

    const rank = rarity => cardCatalog.rarities.findIndex(r => r.id === rarity);
    const cards = [...result.cards].sort((a, b) => rank(a.rarity) - rank(b.rarity));
    const grid = createCardElement('div', 'packCards');
    const unseen = new Set(result.newCardIds);

    let hidden = cards.length;
    const elements = cards.map((card, i) => {
        const line = cardLine(card.lineId);
        const rarity = cardRarity(card.rarity);
        const id = `${card.lineId}:${card.rarity}`;
        const isNew = unseen.delete(id); //only the first copy is tagged
        const element = createCardElement('button', 'packCard');
        element.setAttribute('aria-label', `Card ${i + 1}, face down`);
        element.append(createCardElement('span', 'cardBack'));

        element.reveal = () => {
            if (element.hasAttribute('revealed')) { return; }
            element.setAttribute('revealed', '');
            const label = `${line.name}, ${rarity.name}${isNew ? ', new' : ''}`;
            element.title = label;
            element.setAttribute('aria-label', label);
            element.replaceChildren(createCardFace(line, card.rarity));
            if (isNew) { element.append(createCardElement('span', 'cardNew', 'NEW')); }
            hidden--;
            if (hidden === 0) { finish(); }
        };
        element.onclick = element.reveal;
        grid.append(element);
        return element;
    });
    content.append(grid);

    function finish() {
        const free = pack.id === cardCatalog.freePackId && cardState.freePacks > 0;
        const again = createCardButton(
            free ? `Open free (${cardState.freePacks})` : `Again · ${pack.price}$`,
            () => requestPack(pack, free),
        );
        buttons.replaceChildren(again, createCardButton('Album', () => openCardAlbum()));
        if (result.unlockedLineIds.length > 0) {
            const names = result.unlockedLineIds.map(id => cardLine(id).name).join(', ');
            content.append(createCardElement('div', 'cardNote packBonus', `Unlocked: ${names}`));
        }
        if (result.bonusCandy > 0) {
            content.append(createCardElement('div', 'cardNote packBonus', `Bonus: ${result.bonusCandy}x Rare Candy!`));
        }
    }
    buttons.append(createCardButton('Reveal all', () => {
        for (const element of elements) { element.reveal(); }
    }));

    resetMenuScroll(content);
    Menus.toggle('packOpening', true);
}

//Album

function openCardAlbum() {
    selectedCard = null;
    //Levels and team change outside the album, so refresh in the background
    vscode.postMessage({ type: 'request_cards' });
    renderCardAlbum();
    document.getElementById('cardAlbumContent').scrollTop = 0;
    Menus.toggle('cardAlbum', true);
}

function renderCardAlbum() {
    const content = document.getElementById('cardAlbumContent');
    const prevScroll = content.scrollTop;
    const total = cardCatalog.lines.length * cardCatalog.rarities.length;
    document.getElementById('cardAlbumSummary').innerText = `Cards ${Object.keys(cardState.seen).length}/${total}`;
    content.innerHTML = '';

    content.append(createWildCardLine());
    let group;
    for (const line of cardCatalog.lines) {
        if (line.group !== group) {
            group = line.group;
            content.append(createCardElement('div', 'albumGroup', CARD_GROUP_NAMES[group]));
        }
        content.append(createAlbumLine(line));
    }
    renderCardDetail();
    content.scrollTop = prevScroll;
}

/** Rare Candy: the wild card that works on every Pokémon. */
function createWildCardLine() {
    const count = Game.getItemCount('candy');
    const row = createCardElement('div', 'albumLine');
    const icon = createCardElement('img', 'wildCardIcon');
    icon.src = `${Game.mediaURI}sprites/ui/candy.png`;
    icon.alt = '';
    const info = createCardElement('div', 'albumInfo');
    info.append(
        createCardElement('span', '', `Rare Candy x${count}`),
        createCardElement('span', 'cardNote', 'Wild card: +1 level on any Pokémon'),
    );
    const use = createCardButton('Use', () => selectConsumable('candy'));
    use.disabled = count <= 0;
    row.append(icon, info, use);
    return row;
}

function createAlbumLine(line) {
    const row = createCardElement('div', 'albumLine');
    const locked = !cardState.unlockedLines[line.id];
    row.toggleAttribute('locked', locked);

    const chips = createCardElement('div', 'albumChips');
    for (const rarity of cardCatalog.rarities) {
        const count = cardCount(line.id, rarity.id);
        const seen = Boolean(cardState.seen[`${line.id}:${rarity.id}`]);
        const chip = createCardElement('button', 'albumChip');
        chip.disabled = !seen;
        chip.toggleAttribute('empty', count === 0);
        chip.toggleAttribute('selected', selectedCard?.lineId === line.id && selectedCard.rarity === rarity.id);
        chip.title = `${line.name}, ${rarity.name}: ${seen ? count : 'not found yet'}`;
        chip.setAttribute('aria-label', chip.title);
        chip.append(createCardSymbol(rarity.id), createCardElement('span', '', seen ? `${count}` : '-'));
        chip.onclick = () => {
            const isSelected = selectedCard?.lineId === line.id && selectedCard.rarity === rarity.id;
            selectedCard = isSelected ? null : { lineId: line.id, rarity: rarity.id };
            renderCardAlbum();
            //The detail dock shrinks the list - keep the clicked line visible
            document.querySelector('.albumChip[selected]')?.closest('.albumLine').scrollIntoView({ block: 'nearest' });
        };
        chips.append(chip);
    }

    const info = createCardElement('div', 'albumInfo');
    const title = createCardElement('span', '', line.name);
    if (locked) { title.append(createCardElement('span', 'cardNote', ' locked')); }
    info.append(title, chips);
    row.append(createCardSprite(line, 'C'), info);
    return row;
}

/** Selected card: what it does, plus one button per team member it fits. */
function renderCardDetail() {
    const dock = document.getElementById('cardDetailDock');
    dock.innerHTML = '';
    dock.hidden = !selectedCard;
    if (!selectedCard) { return; }

    const line = cardLine(selectedCard.lineId);
    const rarity = cardRarity(selectedCard.rarity);
    const count = cardCount(line.id, rarity.id);

    const info = createCardElement('div', 'cardDetailInfo');
    info.append(createCardElement('span', '', `${rarity.name} x${count}`));
    info.append(createCardElement('span', 'cardNote', `+${rarity.levels} levels`));

    const targets = cardState.team.filter(pet => pet.lineId === line.id);
    if (targets.length === 0) {
        info.append(createCardElement('span', 'cardNote', `No ${line.name} family on your team.`));
    }
    for (const pet of targets) { info.append(createCardTarget(pet, rarity, count)); }

    dock.append(createCardFace(line, rarity.id), info);
}

function createCardTarget(pet, rarity, count) {
    const target = createCardElement('div', 'cardTarget');
    const maxed = pet.level >= 100;
    const newLevel = Math.min(100, pet.level + rarity.levels);
    const lost = pet.level + rarity.levels - newLevel;

    const button = createCardButton(
        `Use on ${pet.name}`,
        () => {
            //Re-enabled by the re-render that follows the extension's reply
            button.disabled = true;
            vscode.postMessage({ type: 'use_card', cardId: `${selectedCard.lineId}:${rarity.id}`, index: pet.index });
        },
    );
    button.disabled = maxed || count === 0;
    target.append(button, createCardElement('span', 'cardNote', maxed ? 'Lv. 100, the maximum' : `Lv. ${pet.level} to ${newLevel}`));

    if (!maxed && lost > 0) {
        target.append(createCardElement('span', 'cardNote cardWarning', `${lost} level${lost === 1 ? '' : 's'} would be lost`));
    }
    if (typeof pet.nextFormLevel === 'number') {
        target.append(createCardElement('span', 'cardNote', pet.level >= pet.nextFormLevel
            ? 'Evolution needs friendship or an item'
            : `Next form at Lv. ${pet.nextFormLevel}`));
    }
    return target;
}

//Messages from VSCode
function handleCardMessage(message) {
    switch (message.type.toLowerCase()) {
        case 'cards':
            cardState = message.value;
            if (Menus.current === 'cardAlbum') { renderCardAlbum(); }
            break;
        case 'open_packs':
            openStorePacksMenu();
            break;
        case 'pack_result':
            packPending = false;
            //The player may have closed the shop meanwhile - the cards are safe
            //in the album, so don't pop a menu over the game
            if (Menus.current === 'store' || Menus.current === 'packOpening') { showPackOpening(message); }
            break;
        case 'pack_failed':
            packPending = false;
            Game.showMessage('Could not open the pack!');
            break;
        case 'card_failed':
            Game.showMessage(CARD_FAIL_MESSAGES[message.reason] ?? 'It had no effect!');
            if (Menus.current === 'cardAlbum') { renderCardAlbum(); }
            break;
        case 'session_state':
            packPending = false;
            break;
        default:
            break;
    }
}
