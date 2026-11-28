import { createProject, clone, validateProject, setCell, strokeLine, fill, rectangle, toTiled, History, MAX_LAYERS } from './model.js';
import { TILES, tileById, makeAtlas, drawTile } from './tiles.js';
import { makeZip } from './archive.js';
const $ = (id) => document.getElementById(id), STORAGE = 'tilehaven.project.v1';
const canvas = $('map'), ctx = canvas.getContext('2d'), mini = $('minimap').getContext('2d'), mapCache = document.createElement('canvas'), cacheCtx = mapCache.getContext('2d');
let mapDirty = true, drawQueued = false, recovery = null;
let project = createProject({ name: 'Fernbrook Crossing' }), history = new History(80), tool = 'paint', selected = 4, filter = 'All', zoom = 1, grid = false, cursor = null, stroke = null, rectStart = null, opacityBefore = null, toastTimer, autosaveOk = true;
try {
    const saved = localStorage.getItem(STORAGE);
    if (saved) {
        try {
            project = validateProject(JSON.parse(saved));
        }
        catch {
            recovery = saved;
            autosaveOk = false;
        }
    }
}
catch {
    autosaveOk = false;
}
const active = () => project.layers.find(l => l.id === project.activeLayerId);
const esc = (value) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = () => project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'tilehaven-map';
function toast(message) { $('toast').textContent = message; $('toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3600); }
function storageStatus() { $('saveStatus').textContent = recovery !== null ? 'Autosave paused · recover saved data' : autosaveOk ? 'Saved in this browser' : 'Backup needed · storage unavailable'; $('recoverSaved').hidden = recovery === null; }
function saveLocal() { if (recovery !== null) {
    storageStatus();
    return;
} try {
    localStorage.setItem(STORAGE, JSON.stringify(project));
    autosaveOk = true;
}
catch {
    autosaveOk = false;
} storageStatus(); }
function commit(before) { const changed = history.commit(before, project); if (changed)
    saveLocal(); render(); return changed; }
function mutate(fn) { const before = clone(project); fn(); commit(before); }
function download(name, bytes, type) { const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type }), url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
function renderPalette() {
    const el = $('paletteGrid');
    el.replaceChildren();
    TILES.filter(t => filter === 'All' || t.category === filter).forEach(tile => { const button = document.createElement('button'); button.className = `tile-button ${selected === tile.id ? 'active' : ''}`; button.title = tile.name; button.setAttribute('aria-label', `${tile.name} tile`); button.setAttribute('aria-pressed', String(selected === tile.id)); button.dataset.number = String(tile.id).padStart(2, '0'); const preview = document.createElement('canvas'); preview.width = 32; preview.height = 32; preview.setAttribute('aria-hidden', 'true'); drawTile(preview.getContext('2d'), tile.id, 0, 0); button.append(preview); button.onclick = () => { selected = tile.id; if (tool === 'erase' || tool === 'picker')
        setTool('paint'); renderPalette(); renderSelected(); draw(); }; el.append(button); });
}
function renderSelected() { const tile = tileById(selected); $('selectedName').textContent = tile?.name || 'Empty'; $('selectedMeta').textContent = tile ? `${tile.category} · tile ${String(selected).padStart(2, '0')}` : 'Erase empty cells'; const c = $('selectedPreview').getContext('2d'); c.clearRect(0, 0, 64, 64); c.imageSmoothingEnabled = false; drawTile(c, selected, 0, 0, 64); }
function renderLayers() {
    $('layerList').innerHTML = [...project.layers].reverse().map(l => `<div class="layer ${l.id === project.activeLayerId ? 'active' : ''}"><button class="layer-select" data-layer="${esc(l.id)}" aria-pressed="${l.id === project.activeLayerId}" aria-label="Select ${esc(l.name)} layer"><span class="layer-icon" aria-hidden="true">▱</span><span><strong>${esc(l.name)}</strong><small>${l.data.filter(Boolean).length} tiles</small></span></button><button class="layer-toggle ${l.visible ? '' : 'off'}" data-visible="${esc(l.id)}" aria-label="${l.visible ? 'Hide' : 'Show'} ${esc(l.name)}" title="${l.visible ? 'Hide' : 'Show'} layer">${l.visible ? '◉' : '○'}</button><button class="layer-toggle ${l.locked ? '' : 'off'}" data-lock="${esc(l.id)}" aria-label="${l.locked ? 'Unlock' : 'Lock'} ${esc(l.name)}" title="${l.locked ? 'Unlock' : 'Lock'} painting">${l.locked ? '▣' : '◇'}</button></div>`).join('');
    const l = active(), index = project.layers.indexOf(l);
    $('opacity').value = String(Math.round(l.opacity * 100));
    $('opacityValue').textContent = `${Math.round(l.opacity * 100)}%`;
    $('layerNotice').textContent = l.locked ? `${l.name} is locked. Unlock to paint.` : !l.visible ? `${l.name} is hidden. Show it to paint.` : `Painting on ${l.name}`;
    $('addLayer').disabled = project.layers.length >= MAX_LAYERS;
    $('deleteLayer').disabled = project.layers.length === 1;
    $('layerUp').disabled = index === project.layers.length - 1;
    $('layerDown').disabled = index === 0;
}
function render() {
    $('mapName').value = project.name;
    $('mapDimensions').textContent = `${project.width} × ${project.height} tiles`;
    $('pixelDimensions').textContent = `${project.width * 32} × ${project.height * 32} px`;
    $('tileCount').textContent = `${project.layers.reduce((n, l) => n + l.data.filter(Boolean).length, 0)} placed`;
    $('undo').disabled = !history.canUndo;
    $('redo').disabled = !history.canRedo;
    storageStatus();
    renderLayers();
    mapDirty = true;
    draw();
}
function paintMap(target, scale = 32) { target.imageSmoothingEnabled = false; for (const layer of project.layers) {
    if (!layer.visible || layer.opacity === 0)
        continue;
    target.globalAlpha = layer.opacity;
    for (let y = 0; y < project.height; y++)
        for (let x = 0; x < project.width; x++) {
            const id = layer.data[y * project.width + x];
            if (id)
                drawTile(target, id, x * scale, y * scale, scale);
        }
} target.globalAlpha = 1; }
function queueDraw() { if (drawQueued)
    return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); }); }
function draw() {
    if (canvas.width !== project.width * 32)
        canvas.width = project.width * 32;
    if (canvas.height !== project.height * 32)
        canvas.height = project.height * 32;
    canvas.style.width = `${canvas.width * zoom}px`;
    canvas.style.height = `${canvas.height * zoom}px`;
    if (mapDirty) {
        mapCache.width = canvas.width;
        mapCache.height = canvas.height;
        cacheCtx.fillStyle = '#243c30';
        cacheCtx.fillRect(0, 0, canvas.width, canvas.height);
        for (let y = 0; y < project.height; y++)
            for (let x = 0; x < project.width; x++)
                if ((x + y) % 2 === 0) {
                    cacheCtx.fillStyle = '#2a4234';
                    cacheCtx.fillRect(x * 32, y * 32, 32, 32);
                }
        paintMap(cacheCtx);
        $('minimap').width = project.width * 8;
        $('minimap').height = project.height * 8;
        mini.imageSmoothingEnabled = false;
        mini.drawImage(mapCache, 0, 0, $('minimap').width, $('minimap').height);
        mapDirty = false;
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mapCache, 0, 0);
    if (grid) {
        ctx.strokeStyle = '#172e3655';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x <= project.width; x++) {
            ctx.moveTo(x * 32 + .5, 0);
            ctx.lineTo(x * 32 + .5, canvas.height);
        }
        for (let y = 0; y <= project.height; y++) {
            ctx.moveTo(0, y * 32 + .5);
            ctx.lineTo(canvas.width, y * 32 + .5);
        }
        ctx.stroke();
    }
    if (cursor) {
        const start = stroke?.tool === 'rectangle' ? stroke.start : rectStart;
        if (start && tool === 'rectangle') {
            const x = Math.min(start.x, cursor.x), y = Math.min(start.y, cursor.y), w = Math.abs(cursor.x - start.x) + 1, h = Math.abs(cursor.y - start.y) + 1;
            ctx.fillStyle = '#efe4ab44';
            ctx.fillRect(x * 32, y * 32, w * 32, h * 32);
            ctx.strokeStyle = '#ffedb2';
            ctx.lineWidth = 2;
            ctx.strokeRect(x * 32 + 1, y * 32 + 1, w * 32 - 2, h * 32 - 2);
        }
        else {
            if (tool === 'paint') {
                ctx.globalAlpha = .65;
                drawTile(ctx, selected, cursor.x * 32, cursor.y * 32);
                ctx.globalAlpha = 1;
            }
            ctx.strokeStyle = tool === 'erase' ? '#edb49c' : '#f5e4b0';
            ctx.lineWidth = 2;
            ctx.strokeRect(cursor.x * 32 + 1, cursor.y * 32 + 1, 30, 30);
        }
    }
    $('cursorReadout').textContent = cursor ? `X ${String(cursor.x).padStart(2, '0')}  Y ${String(cursor.y).padStart(2, '0')}` : 'X —   Y —';
    $('zoomValue').textContent = `${Math.round(zoom * 100)}%`;
}
function fit() { const viewport = $('viewport'); zoom = Math.max(.1, Math.min(2, (viewport.clientWidth - 64) / (project.width * 32), (viewport.clientHeight - 64) / (project.height * 32))); draw(); }
function setZoom(value) { zoom = Math.max(.1, Math.min(3, value)); draw(); }
function setTool(next) { if (stroke)
    cancelStroke(); tool = next; rectStart = null; document.querySelectorAll('[data-tool]').forEach(b => { b.classList.toggle('active', b.dataset.tool === tool); b.setAttribute('aria-pressed', String(b.dataset.tool === tool)); }); $('toolHint').textContent = ({ paint: 'Drag to paint · I to pick a tile', erase: 'Drag to erase on the active layer', fill: 'Click to fill connected matching tiles', rectangle: 'Drag a filled rectangle', picker: 'Click to pick from the active layer' })[tool]; draw(); }
function position(e) { const r = canvas.getBoundingClientRect(); const x = Math.floor((e.clientX - r.left) * canvas.width / r.width / 32), y = Math.floor((e.clientY - r.top) * canvas.height / r.height / 32); return x >= 0 && y >= 0 && x < project.width && y < project.height ? { x, y } : null; }
function canPaint() { if (active().locked || !active().visible) {
    toast(active().locked ? 'Unlock the active layer to paint.' : 'Show the active layer to paint.');
    return false;
} return true; }
function pick(p) { const id = active().data[p.y * project.width + p.x]; if (id) {
    selected = id;
    setTool('paint');
    renderPalette();
    renderSelected();
    toast(`Picked ${tileById(id).name}`);
}
else
    toast('This cell is empty on the active layer.'); }
canvas.addEventListener('pointerdown', e => { if (stroke || !e.isPrimary || e.button !== 0 || $('modal').open)
    return; const p = position(e); if (!p)
    return; e.preventDefault(); canvas.focus({ preventScroll: true }); cursor = p; if (tool === 'picker' || e.altKey) {
    pick(p);
    return;
} if (!canPaint())
    return; const before = clone(project); if (tool === 'fill') {
    fill(project, project.activeLayerId, p.x, p.y, selected);
    commit(before);
    return;
} rectStart = null; stroke = { before, start: p, last: p, tool, id: project.activeLayerId, pointerId: e.pointerId }; canvas.setPointerCapture(e.pointerId); if (tool !== 'rectangle')
    mapDirty = setCell(project, stroke.id, p.x, p.y, tool === 'erase' ? 0 : selected) || mapDirty; draw(); });
canvas.addEventListener('pointermove', e => { if ((stroke && e.pointerId !== stroke.pointerId) || (!stroke && !e.isPrimary))
    return; const p = position(e); if (!stroke && cursor?.x === p?.x && cursor?.y === p?.y)
    return; cursor = p; if (stroke && p) {
    if (stroke.tool !== 'rectangle')
        mapDirty = strokeLine(project, stroke.id, stroke.last.x, stroke.last.y, p.x, p.y, stroke.tool === 'erase' ? 0 : selected) || mapDirty;
    stroke.last = p;
} queueDraw(); });
canvas.addEventListener('pointerup', e => { if (!stroke || e.pointerId !== stroke.pointerId)
    return; const current = stroke, p = position(e) || current.last; stroke = null; if (current.tool === 'rectangle')
    rectangle(project, current.id, current.start.x, current.start.y, p.x, p.y, selected); if (canvas.hasPointerCapture(e.pointerId))
    canvas.releasePointerCapture(e.pointerId); commit(current.before); });
function cancelStroke() { if (!stroke)
    return; const old = stroke; stroke = null; project = old.before; if (canvas.hasPointerCapture(old.pointerId))
    canvas.releasePointerCapture(old.pointerId); render(); }
canvas.addEventListener('pointercancel', e => { if (stroke?.pointerId === e.pointerId)
    cancelStroke(); });
canvas.addEventListener('lostpointercapture', e => { if (stroke?.pointerId === e.pointerId)
    cancelStroke(); });
canvas.addEventListener('pointerleave', () => { if (!stroke) {
    cursor = null;
    draw();
} });
window.addEventListener('blur', cancelStroke);
canvas.addEventListener('keydown', e => { if (stroke) {
    if ([' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key))
        e.preventDefault();
    return;
} if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'Enter'].includes(e.key)) {
    e.preventDefault();
    cursor ||= { x: 0, y: 0 };
    if (e.key === 'ArrowLeft')
        cursor.x = Math.max(0, cursor.x - 1);
    if (e.key === 'ArrowRight')
        cursor.x = Math.min(project.width - 1, cursor.x + 1);
    if (e.key === 'ArrowUp')
        cursor.y = Math.max(0, cursor.y - 1);
    if (e.key === 'ArrowDown')
        cursor.y = Math.min(project.height - 1, cursor.y + 1);
    if (e.key === ' ' || e.key === 'Enter') {
        if (tool === 'picker')
            pick(cursor);
        else if (canPaint()) {
            if (tool === 'rectangle' && !rectStart) {
                rectStart = { ...cursor };
                toast('Move to the opposite corner; press Space to finish.');
            }
            else
                mutate(() => { if (tool === 'fill')
                    fill(project, project.activeLayerId, cursor.x, cursor.y, selected);
                else if (tool === 'rectangle') {
                    rectangle(project, project.activeLayerId, rectStart.x, rectStart.y, cursor.x, cursor.y, selected);
                    rectStart = null;
                }
                else
                    setCell(project, project.activeLayerId, cursor.x, cursor.y, tool === 'erase' ? 0 : selected); });
        }
    }
    draw();
} });
document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
document.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { filter = b.dataset.filter; document.querySelectorAll('[data-filter]').forEach(t => t.classList.toggle('selected', t === b)); renderPalette(); });
$('gridToggle').onclick = () => { grid = !grid; $('gridToggle').setAttribute('aria-pressed', String(grid)); draw(); };
$('zoomIn').onclick = () => setZoom(zoom + .1);
$('zoomOut').onclick = () => setZoom(zoom - .1);
$('fit').onclick = fit;
function undo() { cancelStroke(); const old = history.undo(project); if (old) {
    project = old;
    rectStart = null;
    saveLocal();
    render();
    toast('Undo');
} }
function redo() { cancelStroke(); const next = history.redo(project); if (next) {
    project = next;
    saveLocal();
    render();
    toast('Redo');
} }
$('undo').onclick = undo;
$('redo').onclick = redo;
$('mapName').onchange = () => mutate(() => { project.name = $('mapName').value.trim() || 'Untitled world'; });
$('layerList').onclick = e => { const b = e.target.closest('button'); if (!b)
    return; if (b.dataset.layer) {
    project.activeLayerId = b.dataset.layer;
    rectStart = null;
    saveLocal();
    render();
} if (b.dataset.visible)
    mutate(() => { const l = project.layers.find(l => l.id === b.dataset.visible); l.visible = !l.visible; }); if (b.dataset.lock)
    mutate(() => { const l = project.layers.find(l => l.id === b.dataset.lock); l.locked = !l.locked; }); };
$('addLayer').onclick = () => { if (project.layers.length >= MAX_LAYERS)
    return; mutate(() => { const id = `layer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`; project.layers.push({ id, name: `Layer ${project.layers.length + 1}`, visible: true, locked: false, opacity: 1, data: Array(project.width * project.height).fill(0) }); project.activeLayerId = id; }); };
function moveLayer(delta) { mutate(() => { const i = project.layers.indexOf(active()), j = i + delta; if (j < 0 || j >= project.layers.length)
    return; [project.layers[i], project.layers[j]] = [project.layers[j], project.layers[i]]; }); }
$('layerUp').onclick = () => moveLayer(1);
$('layerDown').onclick = () => moveLayer(-1);
$('opacity').oninput = () => { opacityBefore ||= clone(project); active().opacity = Number($('opacity').value) / 100; $('opacityValue').textContent = `${$('opacity').value}%`; mapDirty = true; draw(); };
$('opacity').onchange = () => { if (opacityBefore) {
    const before = opacityBefore;
    opacityBefore = null;
    commit(before);
} };
function closeModal() { $('modal').close(); }
function modal(html) { cancelStroke(); $('modalBody').innerHTML = html; $('modal').showModal(); }
$('closeModal').onclick = closeModal;
$('modal').addEventListener('click', e => { if (e.target === $('modal')) {
    const r = $('modal').getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        closeModal();
} });
function confirmAction(title, text, action, label = 'Continue') { modal(`<h2>${title}</h2><p>${text}</p><div class="dialog-actions"><button id="cancelAction">Cancel</button><button class="primary" id="confirmAction">${label}</button></div>`); $('cancelAction').onclick = closeModal; $('confirmAction').onclick = () => { closeModal(); action(); }; }
$('renameLayer').onclick = () => { modal(`<h2>Name this layer.</h2><div class="form-row"><label>Layer name<input id="layerNameInput" value="${esc(active().name)}" maxlength="80"></label></div><div class="dialog-actions"><button id="cancelAction">Cancel</button><button id="confirmAction" class="primary">Rename</button></div>`); $('layerNameInput').focus(); $('layerNameInput').select(); $('cancelAction').onclick = closeModal; const accept = () => { const value = $('layerNameInput').value.trim(); if (!value) {
    $('layerNameInput').setCustomValidity('Give the layer a name.');
    $('layerNameInput').reportValidity();
    return;
} mutate(() => active().name = value); closeModal(); }; $('confirmAction').onclick = accept; $('layerNameInput').oninput = () => $('layerNameInput').setCustomValidity(''); $('layerNameInput').onkeydown = e => { if (e.key === 'Enter')
    accept(); }; };
$('deleteLayer').onclick = () => { if (project.layers.length === 1)
    return; confirmAction('Remove this layer?', `Remove “${esc(active().name)}” and its tiles? You can undo this.`, () => mutate(() => { const i = project.layers.indexOf(active()); project.layers.splice(i, 1); project.activeLayerId = project.layers[Math.max(0, i - 1)].id; }), 'Remove layer'); };
function replace(next) { recovery = null; project = next; history.clear(); cursor = null; rectStart = null; saveLocal(); render(); fit(); }
function newDialog(template = 'blank') { modal(`<h2>A new little world.</h2><p>This replaces the current map and its undo history. Save a project backup first if you want to keep it.</p><div class="form-row"><label>Map name<input id="newName" maxlength="80" value="Untitled world"></label></div><div class="form-row"><label>Width (tiles)<input id="newWidth" type="number" min="4" max="64" value="28"></label><label>Height (tiles)<input id="newHeight" type="number" min="4" max="64" value="20"></label></div><div class="form-row"><label>Starting point<select id="newTemplate"><option value="blank">Blank canvas</option><option value="meadow">Fernbrook crossing</option><option value="ruin">Forgotten courtyard</option></select></label></div><div class="dialog-actions"><button id="cancelAction">Cancel</button><button class="primary" id="confirmAction">Create map</button></div>`); $('newTemplate').value = template; $('cancelAction').onclick = closeModal; $('confirmAction').onclick = () => { if (!$('newWidth').reportValidity() || !$('newHeight').reportValidity())
    return; try {
    const name = $('newName').value.trim() || 'Untitled world', width = Number($('newWidth').value), height = Number($('newHeight').value);
    replace(createProject({ name, width, height, template: $('newTemplate').value }));
    closeModal();
    toast('Your new world is ready.');
}
catch (error) {
    toast(error.message);
} }; }
$('newProject').onclick = () => newDialog();
$('loadMeadow').onclick = () => { newDialog('meadow'); $('newName').value = 'Fernbrook Crossing'; };
$('saveProject').onclick = () => { download(`${slug()}.tilehaven.json`, JSON.stringify(project, null, 2), 'application/json'); toast('Project download requested. Keep it as your editable backup.'); };
$('openProject').onclick = () => { $('fileInput').value = ''; $('fileInput').click(); };
$('fileInput').onchange = async () => { const file = $('fileInput').files[0]; if (!file)
    return; if (file.size > 2 * 1024 * 1024) {
    toast('This project is too large. The limit is 2 MB.');
    return;
} try {
    const next = validateProject(JSON.parse(await file.text()));
    confirmAction('Open this world?', `Open “${esc(next.name)}” (${next.width} × ${next.height})? This replaces the current map and undo history. Save your current project first if you need a backup.`, () => { replace(next); toast('Project opened.'); }, 'Open project');
}
catch (error) {
    toast(`Could not open project: ${error.message}`);
} };
function canvasBlob(c) { return new Promise((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error('Could not encode PNG.')), 'image/png')); }
$('exportProject').onclick = () => { modal(`<h2>Let your world travel.</h2><p>Your editable original stays here. Choose an export for the next step.</p><button class="export-choice" id="exportPng"><span class="export-icon">▧</span><span><strong>Map image · PNG</strong><small>Visible layers, full resolution, transparent empty cells.<br>No editor grid or cursor.</small></span></button><button class="export-choice" id="exportTiled"><span class="export-icon">▦</span><span><strong>Tiled map bundle · ZIP</strong><small>Orthogonal .tmj map + original tile atlas PNG.<br>Unzip together, then open the .tmj file in Tiled.</small></span></button><p class="dialog-note">Tilehaven opens only its own project JSON. Tiled export supports this fixed palette and finite tile layers, not objects, infinite maps, flip flags, or terrain rules. Keep a Tilehaven project backup to edit here again.</p>`); $('exportPng').onclick = async () => { try {
    const name = slug(), c = document.createElement('canvas');
    c.width = project.width * 32;
    c.height = project.height * 32;
    paintMap(c.getContext('2d'));
    download(`${name}.png`, await canvasBlob(c));
    toast('PNG download requested.');
}
catch (error) {
    toast(error.message);
} }; $('exportTiled').onclick = async () => { const button = $('exportTiled'), snapshot = clone(project), name = slug(); button.disabled = true; try {
    const png = await canvasBlob(makeAtlas()), map = toTiled(snapshot);
    const zip = makeZip({ [`${name}.tmj`]: JSON.stringify(map, null, 2), 'tilehaven-atlas.png': await png.arrayBuffer(), 'README.txt': 'Tilehaven Tiled export\n\nUnzip all files into the same folder. Open the .tmj file in Tiled.\nThe atlas contains 24 original 32x32 tiles (8 columns, 3 rows), with firstgid 1.\nFinite orthogonal tile layers only. Opacity and visibility are preserved.\nPainting locks are preserved as a custom boolean property.\nThis is not a Tilehaven project backup and cannot be imported back into Tilehaven.\nArtwork and source: MIT. An independent kata inspired by Tiled.\nhttps://intrepion.github.io/tools/\n' });
    download(`${name}-tiled.zip`, zip, 'application/zip');
    toast('Tiled bundle download requested. Unzip before opening.');
}
catch (error) {
    toast(`Export failed: ${error.message}`);
}
finally {
    button.disabled = false;
} }; };
$('help').onclick = () => modal(`<h2>Find your way.</h2><p>Pick a tile, choose a layer, then paint. Layers at the top cover layers below. Empty cells reveal the layers underneath.</p><div class="help-grid"><span><kbd>B</kbd>Brush</span><span><kbd>E</kbd>Eraser</span><span><kbd>F</kbd>Flood fill</span><span><kbd>R</kbd>Rectangle</span><span><kbd>I</kbd>Tile picker</span><span><kbd>G</kbd>Grid</span><span><kbd>Ctrl/⌘ Z</kbd>Undo</span><span><kbd>⇧ Ctrl/⌘ Z</kbd>Redo</span><span><kbd>Ctrl/⌘ S</kbd>Save project</span><span><kbd>Esc</kbd>Cancel stroke</span></div><p><strong>Keyboard painting:</strong> focus the canvas, use arrows to move and Space or Enter to apply. For a rectangle, apply once at each corner. The picker reads the active layer. Alt-click also picks.</p><p><strong>Getting around:</strong> use Fit for the whole map, +/− to zoom, and the canvas scrollbars to move around. On a phone, scroll outside the canvas to move the page.</p><p class="dialog-note">Maps: 4–64 tiles per side · up to 8 layers · 80 undo steps.<br>Browser autosave is best effort. Save project backups for important work.<br>Original art and interface, inspired by Tiled. No Tiled project import, custom tilesets, objects, or auto-tiling in this version.</p>`);
window.addEventListener('keydown', e => { if ($('modal').open)
    return; const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName); if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (document.activeElement === $('mapName'))
        $('mapName').blur();
    $('saveProject').click();
    return;
} if (typing)
    return; if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey)
        redo();
    else
        undo();
    return;
} if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redo();
    return;
} if (e.ctrlKey || e.metaKey || e.altKey)
    return; const key = e.key.toLowerCase(); if ({ b: 'paint', e: 'erase', f: 'fill', r: 'rectangle', i: 'picker' }[key])
    setTool({ b: 'paint', e: 'erase', f: 'fill', r: 'rectangle', i: 'picker' }[key]); if (key === 'g')
    $('gridToggle').click(); if (key === 'escape') {
    cancelStroke();
    rectStart = null;
    draw();
} });
function showRecovery() { modal(`<h2>Your saved data is safe.</h2><p>This browser contains a project that this version could not read. Its original data has not been overwritten. Autosave is paused while you work on the demo.</p><button id="downloadRecovery" class="export-choice"><span><strong>Download the original saved data</strong><small>Keep this file for recovery or a newer Tilehaven version.</small></span></button><p>Choose Use this map only when you are ready to replace the old saved data with the map currently shown.</p><div class="dialog-actions"><button id="pauseRecovery">Keep autosave paused</button><button id="replaceRecovery" class="primary">Use this map</button></div>`); $('downloadRecovery').onclick = () => download('tilehaven-recovery.json', recovery, 'application/json'); $('pauseRecovery').onclick = closeModal; $('replaceRecovery').onclick = () => { recovery = null; saveLocal(); closeModal(); }; }
$('recoverSaved').onclick = showRecovery;
renderPalette();
renderSelected();
setTool('paint');
render();
if (recovery === null)
    saveLocal();
else
    showRecovery();
requestAnimationFrame(fit);
