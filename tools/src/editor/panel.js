/**
 * The right panel: the selection (object or cells), then tabs - Level (name with the game-font
 * preview, tribe, map size, time, release rate, gold, start view, scroll limits, skills),
 * Objects (every placed object, hover to find it) and Check (problems, the game's own setup and
 * its first frame). Every edit is one History step.
 */
import { h, icon, popover, confirmDialog, toast } from '../ui/kit.js'
import { TRIBES, TRIBE_COLORS, SKILL_NAMES, skillName } from '../ui/names.js'
import { MAP_SIZES, NAME_SIZE } from '../lib/level.js'
import { resizeLevel, fullScrollMax, NAME_CHARS, OBJECT_TYPES, isEmptyObject, CELL_W, CELL_H } from '../lib/levelmodel.js'
import { objectFrames } from '../ui/levelview.js'
import { loadFont, renderGameText, loadSkillIcons } from './assets.js'
import { repeatAxes, moveSelection } from './tools.js'
import { extractPattern, clearRectCells, fillRectCells, objectsInRect } from './ops.js'
import { saveStamp } from './stamps.js'
import { copySelection, cutSelection, deleteSelection } from './commands.js'

const TAB_KEY = 'l2-editor-panel-tab'
const fmtTime = (m, s) => `${m}:${String(s).padStart(2, '0')}`

/** a labelled form row */
const row = (label, ...control) => h('div.prow', h('label.prow-label', label), h('div.prow-ctl', ...control))

/** a numeric field with -/+ steppers; onCommit(value) */
function stepper({ min, max, step = 1, btnStep = step, value, onCommit, width = 54, title }) {
  const input = h('input.input.num', { type: 'number', min, max, step, value, title, style: { width: `${width}px` } })
  const clampV = (v) => Math.max(min, Math.min(max, Math.round(v / step) * step))
  const commit = (v, live) => { const c = clampV(Number.isFinite(v) ? v : min); input.value = c; onCommit(c, live) }
  input.addEventListener('change', () => commit(Number(input.value)))
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur() })
  const btn = (d, ic, t) => h('button.btn.ghost.sm.icon', { type: 'button', title: t, tabindex: -1, on: { click: () => commit(Number(input.value) + d * btnStep, true) } }, icon(ic))
  const el = h('div.stepper', btn(-1, 'minus', 'Less'), input, btn(1, 'plus', 'More'))
  el.set = (v) => { if (document.activeElement !== input) input.value = v }
  el.input = input
  return el
}

export function mountPanel(root, ed) {
  let tab = localStorage.getItem(TAB_KEY) ?? 'level'
  const selBox = h('div.psel')
  const tabsEl = h('div.seg.ptabs', { role: 'tablist' })
  const body = h('div.pbody')
  root.replaceChildren(selBox, h('div.ptabs-wrap', tabsEl), body)
  const L = () => ed.level
  const set = (label, key, value, coalesce) => ed.run(label, () => ed.hist.setField(key, value), coalesce ? { coalesce } : undefined)

  // ------------------------------------------------------------------------------ level tab
  const nameInput = h('input.input', { type: 'text', maxlength: NAME_SIZE, spellcheck: false, autocomplete: 'off', 'aria-label': 'Level name' })
  const nameCount = h('span.pcount')
  const namePreview = h('div.name-preview', { title: 'How the game’s font draws the name' })
  const nameMsg = h('div.pmsg')
  nameInput.addEventListener('input', () => set('Rename level', 'name', nameInput.value, 'name'))
  nameInput.addEventListener('blur', () => ed.hist.seal())
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') nameInput.blur() })
  let font = null
  loadFont().then((f) => { font = f; updateName() }).catch(() => { namePreview.hidden = true })
  function updateName() {
    const name = L().name ?? ''
    if (document.activeElement !== nameInput) nameInput.value = name
    nameCount.textContent = `${name.length}/${NAME_SIZE}`
    nameCount.classList.toggle('bad', name.length > NAME_SIZE)
    const bad = [...new Set([...name].filter((ch) => !NAME_CHARS.test(ch)))]
    nameMsg.textContent = bad.length ? `The game's font has no ${bad.map((c) => `"${c}"`).join(' ')}` : ''
    nameMsg.hidden = !bad.length
    if (font) {
      const c = renderGameText(font, name || ' ')
      c.style.width = `${c.width * 2}px`
      c.style.height = `${c.height * 2}px`
      namePreview.replaceChildren(c)
    }
  }

  const tribeBtn = h('button.btn.pick', { type: 'button', title: 'The tribe whose graphics the level uses' })
  tribeBtn.onclick = () => popover(tribeBtn, h('div.tribe-menu', TRIBES.map((t, i) => h('button.menu-item', { 'aria-pressed': String(i === L().style), on: { click: async () => {
    if (i === L().style) return
    document.querySelector('.popover')?.remove()
    const ok = await confirmDialog(`Use the ${t} tribe?`, 'Tiles and objects are numbers into the tribe’s graphics, so the same map will look different - nothing is remapped. Objects the new tribe lacks are reported as problems. You can undo this.', { ok: `Switch to ${t}` })
    if (ok) ed.run(`Tribe: ${t}`, () => { ed.hist.setField('style', i); ed.hist.setField('styleHint', i) })
  } } }, h('span.dot', { style: { color: TRIBE_COLORS[i] } }), t, i === L().style ? h('span.hint', icon('check')) : null))), { align: 'start' })

  const sizeBtn = h('button.btn.pick', { type: 'button', title: 'Map size' })
  sizeBtn.onclick = () => openSizePicker(sizeBtn, ed)

  const minutes = stepper({ min: 0, max: 9, value: 0, width: 40, onCommit: (v) => set('Time limit', 'timeMinutes', v, 'time') })
  const seconds = stepper({ min: 0, max: 59, value: 0, width: 46, onCommit: (v) => set('Time limit', 'timeSeconds', v, 'time') })
  const rateRange = h('input', { type: 'range', min: 0, max: 20, step: 1, 'aria-label': 'Release rate' })
  const rate = stepper({ min: 0, max: 20, value: 0, width: 44, onCommit: (v) => set('Release rate', 'releaseRate', v, 'rate') })
  rateRange.addEventListener('input', () => set('Release rate', 'releaseRate', Number(rateRange.value), 'rate'))
  const gold = stepper({ min: 0, max: 60, value: 0, width: 46, onCommit: (v) => set('Lemmings to lose for gold', 'killableForGold', v, 'gold') })

  const levelCard = h('section.pcard',
    h('h3', 'Level'),
    h('div.pfield', h('div.prow-label', 'Name', nameCount), nameInput, namePreview, nameMsg),
    row('Tribe', tribeBtn),
    row('Map size', sizeBtn),
    row('Time', h('div.time-ctl', minutes, h('span.colon', ':'), seconds)),
    row('Release rate', h('div.rate-ctl', rateRange, rate)),
    row(h('span', { title: 'How many lemmings may be lost and the tribe still earns gold' }, 'Lose for gold'), gold))

  // start view & scroll limits
  const sx = stepper({ min: 0, max: 9999, step: 16, value: 0, width: 58, onCommit: (v) => setView({ xScreenStart: v }) })
  const sy = stepper({ min: 0, max: 9999, step: 8, value: 0, width: 58, onCommit: (v) => setView({ yScreenStart: v }) })
  const lim = {}
  for (const [k, step] of [['xScreenCutoff', 16], ['yScreenCutoff', 8], ['xScreenExtension', 16], ['yScreenExtension', 8]]) lim[k] = stepper({ min: 0, max: 9999, step, value: 0, width: 58, onCommit: (v) => setView({ [k]: v }) })
  function setView(patch) {
    const max = fullScrollMax(L().tileArrangementCode)
    ed.run('Start view / scroll', () => {
      for (const [k, v] of Object.entries(patch)) ed.hist.setField(k, Math.max(0, Math.min(k.startsWith('x') ? max.x : max.y, v)))
    })
  }
  const viewCard = h('section.pcard',
    h('h3', 'Start view', h('span.actions', h('button.btn.ghost.sm', { title: 'Centre the start view on what the canvas shows', on: { click: () => { const v = ed.viewAtCanvasCentre(); setView({ xScreenStart: v.x, yScreenStart: v.y }); toast('Start view set from the current view') } } }, icon('crosshair'), 'From view'))),
    h('p.phint', 'The 320×160 view the level opens on (blue frame; drag its label with Select). Scroll limits bound where the player can scroll (amber).'),
    row('Start x, y', h('div.pair', sx, sy)),
    row('Scroll from', h('div.pair', lim.xScreenCutoff, lim.yScreenCutoff)),
    row('Scroll to', h('div.pair', lim.xScreenExtension, lim.yScreenExtension)),
    h('div.pactions', h('button.btn.sm', { on: { click: () => { const m = fullScrollMax(L().tileArrangementCode); setView({ xScreenCutoff: 0, yScreenCutoff: 0, xScreenExtension: m.x, yScreenExtension: m.y }) } } }, 'Whole map scrollable'),
      h('button.btn.sm', { on: { click: () => { ed.reveal([L().xScreenStart + 16, L().yScreenStart + 16, 320, 160]) } } }, icon('eye'), 'Show')))

  // skills
  const skillsList = h('div.skills')
  const skillsCard = h('section.pcard', h('h3', 'Skills', h('span.pcount2')), h('p.phint', 'Eight panel slots, in panel order. Drag to reorder.'), skillsList)
  let icons = null
  loadSkillIcons().then((i) => { icons = i; renderSkills() })
  function setSkills(skills, label, coalesce) { ed.run(label, () => ed.hist.setField('skills', skills), coalesce ? { coalesce } : undefined) }
  function skillIcon(id) {
    const c = icons?.[id]
    if (!c) return h('span.skill-ic.none')
    const copy = document.createElement('canvas')
    copy.width = c.width; copy.height = c.height
    copy.getContext('2d').drawImage(c, 0, 0)
    return h('span.skill-ic', copy)
  }
  function pickSkill(anchor, slot) {
    const q = h('input.input', { type: 'search', placeholder: 'Find a skill', spellcheck: false })
    const list = h('div.skill-pick')
    const used = new Set(L().skills.map((s) => s.skillId).filter(Boolean))
    const render = () => {
      const v = q.value.trim().toLowerCase()
      list.replaceChildren(...SKILL_NAMES.map((n, id) => ({ n, id })).filter(({ id, n }) => id > 0 && (!v || n.toLowerCase().includes(v))).map(({ n, id }) => h('button.menu-item', { class: used.has(id) ? 'used' : '', on: { click: () => {
        const skills = L().skills.map((s) => ({ ...s }))
        skills[slot] = { skillId: id, amount: skills[slot].skillId ? skills[slot].amount : 10 }
        setSkills(skills, `Skill: ${n}`)
        pop?.close()
      } } }, skillIcon(id), n, used.has(id) ? h('span.hint', 'in use') : null)))
    }
    q.addEventListener('input', render)
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') list.querySelector('button')?.click() })
    render()
    const pop = popover(anchor, h('div', { style: { width: '240px' } }, h('div', { style: { padding: '4px 4px 6px' } }, q), list), { align: 'start' })
    q.focus()
  }
  let dragFrom = -1
  function renderSkills() {
    const skills = L().skills
    skillsCard.querySelector('.pcount2').textContent = `${skills.filter((s) => s.skillId).length}/8`
    skillsList.replaceChildren(...skills.map((s, i) => {
      const empty = !s.skillId
      const amount = stepper({ min: 0, max: 99, value: s.amount, width: 42, onCommit: (v) => { const k = L().skills.map((x) => ({ ...x })); k[i].amount = v; setSkills(k, `${skillName(k[i].skillId)}: ${v}`, `amount${i}`) } })
      const name = h('button.skill-name', { type: 'button', title: empty ? 'Choose a skill' : `${skillName(s.skillId)} (skill ${s.skillId}) - click to change` }, empty ? [icon('plus'), 'Add skill'] : [skillIcon(s.skillId), h('span', skillName(s.skillId))])
      name.onclick = () => pickSkill(name, i)
      const r = h('div.skill-row', { class: empty ? 'empty' : '', draggable: !empty, 'data-i': i },
        h('span.grip', { title: 'Drag to reorder (or Alt+↑/↓)' }, empty ? h('span.slotno', i + 1) : icon('grip')), name,
        empty ? null : amount,
        empty ? null : h('button.btn.ghost.sm.icon', { title: 'Remove', on: { click: () => { const k = L().skills.map((x) => ({ ...x })); k.splice(i, 1); k.push({ skillId: 0, amount: 0 }); setSkills(k, 'Remove skill') } } }, icon('close')))
      r.addEventListener('dragstart', (e) => { dragFrom = i; r.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)) })
      r.addEventListener('dragend', () => { r.classList.remove('dragging'); dragFrom = -1; for (const x of skillsList.children) x.classList.remove('drop-above', 'drop-below') })
      r.addEventListener('dragover', (e) => { if (dragFrom < 0) return; e.preventDefault(); for (const x of skillsList.children) x.classList.remove('drop-above', 'drop-below'); r.classList.add(i < dragFrom ? 'drop-above' : 'drop-below') })
      r.addEventListener('drop', (e) => { e.preventDefault(); if (dragFrom >= 0 && dragFrom !== i) moveSkill(dragFrom, i) })
      r.addEventListener('keydown', (e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
        e.preventDefault()
        const to = i + (e.key === 'ArrowUp' ? -1 : 1)
        if (to >= 0 && to < 8) { moveSkill(i, to); requestAnimationFrame(() => skillsList.children[to]?.querySelector('.skill-name')?.focus()) }
      })
      return r
    }))
  }
  function moveSkill(from, to) {
    const k = L().skills.map((x) => ({ ...x }))
    const [m] = k.splice(from, 1)
    k.splice(to, 0, m)
    // keep the used skills first, like the shipped levels
    const used = k.filter((s) => s.skillId)
    setSkills([...used, ...k.filter((s) => !s.skillId)], 'Reorder skills')
  }

  // ---------------------------------------------------------------------------- objects tab
  const objList = h('div.objlist')
  const thumbCache = new Map()
  function objThumb(id) {
    const key = `${ed.style.styleIndex}:${id}`
    let c = thumbCache.get(key)
    if (!c) {
      const def = ed.style.objects[id]
      const of = def ? objectFrames(ed.style, def, 1, { visibleOnly: true }) : { frames: [] }
      c = document.createElement('canvas')
      const f = of.frames[0]
      c.width = f?.width ?? 1; c.height = f?.height ?? 1
      if (f) {
        const g = c.getContext('2d'); const img = g.createImageData(f.width, f.height)
        for (let i = 0; i < f.width * f.height; i++) { const v = f.pixels[i]; if (!v) continue; const col = ed.style.palette[v] ?? [255, 0, 255]; img.data.set([col[0], col[1], col[2], 255], i * 4) }
        g.putImageData(img, 0, 0)
      }
      thumbCache.set(key, c)
    }
    const copy = document.createElement('canvas')
    copy.width = c.width; copy.height = c.height
    copy.getContext('2d').drawImage(c, 0, 0)
    const s = Math.min(2, 34 / c.width, 22 / c.height)
    copy.style.width = `${c.width * s}px`; copy.style.height = `${c.height * s}px`
    return copy
  }
  function renderObjects() {
    const used = L().objects.map((o, i) => ({ o, i })).filter(({ o }) => !isEmptyObject(o))
    objList.replaceChildren(
      h('div.objlist-head', h('span', `${used.length} of 64 slots used`), h('button.btn.sm', { on: { click: () => { ed.setTool('object'); ed.emit('need-object') } } }, icon('plus'), 'Add')),
      ...(used.length ? used.map(({ o, i }) => {
        const def = ed.style.objects[o.objectId]
        const r = h('button.objrow', { class: i === ed.objSel ? 'on' : '', type: 'button' },
          h('span.objrow-art', def ? objThumb(o.objectId) : icon('alert')),
          h('span.objrow-name', def ? OBJECT_TYPES[def.type] ?? `Type ${def.type}` : `Missing object ${o.objectId}`, h('small', `slot ${i} · #${o.objectId}${o.extendHorizontal || o.extendVertical ? ` · ×${o.extendHorizontal}/${o.extendVertical}` : ''}`)),
          h('span.objrow-pos', `${o.x}, ${o.y}`))
        r.onmouseenter = () => { ed.highlightObj = i; ed.vp.redraw() }
        r.onmouseleave = () => { ed.highlightObj = -1; ed.vp.redraw() }
        r.onclick = () => { ed.selectObject(i); ed.reveal(ed.renderer.objectBox(o)) }
        return r
      }) : [h('div.pal-empty', 'No objects yet. Every level needs an entrance; an exit lets lemmings be saved.')]))
  }

  // ------------------------------------------------------------------------------ check tab
  const checkBox = h('div.check')
  function renderCheck() {
    const probs = ed.allProblems()
    const errs = probs.filter((p) => p.severity === 'error').length
    const warns = probs.length - errs
    const d = ed.deep
    const preview = h('div.game-preview')
    if (d.status === 'ok' && d.image) {
      const c = document.createElement('canvas')
      c.width = d.image.width; c.height = d.image.height
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(d.image.data), d.image.width, d.image.height), 0, 0)
      preview.append(c)
    }
    checkBox.replaceChildren(
      h('div.check-sum', { class: errs ? 'bad' : warns ? 'warn' : 'ok' }, icon(errs ? 'error' : warns ? 'alert' : 'check'),
        h('div', h('b', errs ? `${errs} error${errs > 1 ? 's' : ''}` : warns ? 'Ready, with warnings' : 'Ready to play'), h('span', errs ? 'Fix errors before testing or exporting.' : warns ? `${warns} warning${warns > 1 ? 's' : ''} - the level still loads.` : 'The original game sets this level up without trouble.'))),
      probs.length ? h('div.problems', probs.map((p) => {
        const r = h('button.problem', { class: p.severity, type: 'button', title: p.cell || p.object != null ? 'Show on the map' : '' }, icon(p.severity === 'error' ? 'error' : 'alert'), h('span', p.message))
        r.onclick = () => revealProblem(ed, p)
        return r
      })) : null,
      h('section.pcard', h('h3', 'In the game', h('span.actions', h('span.chip', { class: d.status === 'ok' ? 'ok' : d.status === 'error' ? 'bad' : '' }, d.status === 'ok' ? `set up in ${d.ms} ms` : d.status === 'running' ? 'checking…' : d.status === 'error' ? 'fails' : 'waiting'))),
        h('p.phint', 'The game’s own level setup (L2.RKO, transcribed and verified against the original) runs on every change; this is its first frame, as the player sees it.'),
        d.status === 'ok' ? preview : d.status === 'error' ? h('div.error-box', d.message) : h('div.game-preview.loading', h('div.spinner'))))
  }

  // ---------------------------------------------------------------------------- selection
  function renderSelection() {
    if (ed.objSel >= 0 && !isEmptyObject(L().objects[ed.objSel])) { selBox.replaceChildren(objectCard(ed.objSel)); selBox.hidden = false; return }
    if (ed.selection) { selBox.replaceChildren(cellsCard(ed.selection)); selBox.hidden = false; return }
    selBox.hidden = true
    selBox.replaceChildren()
  }

  function objectCard(slot) {
    const o = L().objects[slot]
    const def = ed.style.objects[o.objectId]
    const ax = repeatAxes(def)
    const setObj = (patch, label, coalesce) => ed.run(label, () => ed.hist.setObject(slot, { ...L().objects[slot], ...patch }), coalesce ? { coalesce } : undefined)
    const x = stepper({ min: -64, max: L().width, step: 1, btnStep: CELL_W, value: o.x, width: 58, title: 'x in map pixels (the buttons move by one cell)', onCommit: (v) => setObj({ x: v }, 'Move object', `ox${slot}`) })
    const y = stepper({ min: -64, max: L().height, step: 1, btnStep: CELL_H, value: o.y, width: 58, title: 'y in map pixels (the buttons move by one cell)', onCommit: (v) => setObj({ y: v }, 'Move object', `oy${slot}`) })
    const labelH = def?.type === 1 ? 'Chain length' : ax.x ? 'Repeat across' : 'Extra count H'
    const labelV = def?.type === 0 ? 'Chain links' : ax.y ? 'Repeat down' : 'Extra count V'
    const eh = stepper({ min: 0, max: 99, value: o.extendHorizontal, width: 44, onCommit: (v) => setObj({ extendHorizontal: v }, labelH, `eh${slot}`) })
    const ev = stepper({ min: 0, max: 99, value: o.extendVertical, width: 44, onCommit: (v) => setObj({ extendVertical: v }, labelV, `ev${slot}`) })
    const of = def ? objectFrames(ed.style, def, 32, { visibleOnly: true }) : { frames: [] }
    const art = h('div.psel-art')
    if (of.frames.length) {
      const c = document.createElement('canvas')
      const draw = (n) => {
        const f = of.frames[n % of.frames.length]
        if (c.width !== f.width) { c.width = f.width; c.height = f.height }
        const g = c.getContext('2d'); const img = g.createImageData(f.width, f.height)
        for (let i = 0; i < f.width * f.height; i++) { const v = f.pixels[i]; if (!v) continue; const col = ed.style.palette[v] ?? [255, 0, 255]; img.data.set([col[0], col[1], col[2], 255], i * 4) }
        g.putImageData(img, 0, 0)
      }
      draw(0)
      const s = Math.max(1, Math.min(3, Math.floor(Math.min(96 / c.width, 72 / c.height))))
      c.style.width = `${c.width * s}px`; c.style.height = `${c.height * s}px`
      art.append(c)
      if (of.frames.length > 1) { const off = ed.on('tick', (t) => { if (!c.isConnected) { off(); return } draw(t) }) }
    }
    const meaning = (ax.x || ax.y) ? 'Drag the green arrows on the map to repeat it.' : def?.type === 0 ? 'Chain links: how long the swing chain is.' : def?.type === 1 ? 'Chain length: how far the cannon/slider travels.' : 'Counts used by some object types.'
    return h('section.pcard.sel-card',
      h('h3', icon('object'), def ? OBJECT_TYPES[def.type] ?? `Type ${def.type}` : 'Missing object', h('span.actions',
        h('button.btn.ghost.sm.icon', { title: 'Duplicate (Ctrl/Cmd+D)', on: { click: () => duplicateObject(ed, slot) } }, icon('duplicate')),
        h('button.btn.ghost.sm.icon', { title: 'Delete (Del)', on: { click: () => deleteSelection(ed) } }, icon('trash')),
        h('button.btn.ghost.sm.icon', { title: 'Deselect (Esc)', on: { click: () => ed.selectObject(-1) } }, icon('close')))),
      h('div.psel-top', art, h('div.psel-meta', h('b', `Slot ${slot}`), h('span', `Style object #${o.objectId}`), h('span', def ? `${of.frames.length} frame${of.frames.length === 1 ? '' : 's'}` : 'not in this tribe'))),
      row('Position', h('div.pair', x, y)),
      row(labelH, eh),
      row(labelV, ev),
      h('p.phint', meaning))
  }

  function cellsCard(sel) {
    const n = sel.w * sel.h
    const objs = objectsInRect(L(), sel).length
    return h('section.pcard.sel-card',
      h('h3', icon('select'), 'Selection', h('span.actions', h('button.btn.ghost.sm.icon', { title: 'Deselect (Esc)', on: { click: () => ed.setSelection(null) } }, icon('close')))),
      h('div.psel-meta.row', h('b', `${sel.w} × ${sel.h} cells`), h('span', `${n} cell${n > 1 ? 's' : ''}${objs ? ` · ${objs} object${objs > 1 ? 's' : ''}` : ''} · at ${sel.c0}, ${sel.r0}`)),
      h('div.pactions.wrap',
        h('button.btn.sm', { title: 'Save as a reusable stamp (My stamps)', on: { click: () => saveSelectionAsStamp(ed) } }, icon('save'), 'Save as stamp'),
        h('button.btn.sm', { title: 'Copy (Ctrl/Cmd+C)', on: { click: () => copySelection(ed) } }, icon('copy'), 'Copy'),
        h('button.btn.sm', { title: 'Cut (Ctrl/Cmd+X)', on: { click: () => cutSelection(ed) } }, 'Cut'),
        h('button.btn.sm', { title: 'Fill with the brush', disabled: !ed.brush, on: { click: () => ed.run('Fill selection', () => ed.writeCells(fillRectCells(L(), sel, ed.brush.pattern, ed.brush.raw ? null : ed.paint))) } }, icon('fill'), 'Fill'),
        h('button.btn.sm', { title: 'Delete (Del)', on: { click: () => deleteSelection(ed) } }, icon('trash'), 'Delete')),
      h('p.phint', 'Drag inside to move (Alt duplicates), arrows nudge.'))
  }

  // ------------------------------------------------------------------------------ plumbing
  const TABS = [['level', 'Level'], ['objects', 'Objects'], ['check', 'Check']]
  function renderTabs() {
    const probs = ed.allProblems()
    const errs = probs.filter((p) => p.severity === 'error').length
    tabsEl.replaceChildren(...TABS.map(([id, label]) => h('button', { role: 'tab', 'aria-pressed': String(id === tab), on: { click: () => show(id) } }, label,
      id === 'check' && probs.length ? h('span.tab-badge', { class: errs ? 'bad' : 'warn' }, probs.length) : null,
      id === 'objects' ? h('span.tab-count', L().objects.filter((o) => !isEmptyObject(o)).length) : null)))
  }
  function show(id) {
    tab = id
    localStorage.setItem(TAB_KEY, id)
    renderTabs()
    body.replaceChildren(...(id === 'level' ? [levelCard, skillsCard, viewCard] : id === 'objects' ? [objList] : [checkBox]))
    if (id === 'objects') renderObjects()
    if (id === 'check') renderCheck()
  }
  function updateLevel() {
    const l = L()
    updateName()
    tribeBtn.replaceChildren(h('span.dot', { style: { color: TRIBE_COLORS[l.style] } }), TRIBES[l.style] ?? '?', icon('chevron'))
    const s = MAP_SIZES[l.tileArrangementCode]
    sizeBtn.replaceChildren(sizeGlyph(s, 22), `${s.cols - 2} × ${s.rows - 2}`, h('span.muted', `${s.width}×${s.height}`), icon('chevron'))
    minutes.set(l.timeMinutes); seconds.set(String(l.timeSeconds).padStart(2, '0'))
    rate.set(l.releaseRate)
    if (document.activeElement !== rateRange) rateRange.value = l.releaseRate
    gold.set(l.killableForGold)
    sx.set(l.xScreenStart); sy.set(l.yScreenStart)
    for (const k of Object.keys(lim)) lim[k].set(l[k])
    renderSkills()
  }
  const refresh = () => {
    updateLevel()
    renderTabs()
    renderSelection()
    if (tab === 'objects') renderObjects()
    if (tab === 'check') renderCheck()
  }
  ed.on('level', refresh)
  ed.on('level-live', () => { if (ed.objSel >= 0) { const o = L().objects[ed.objSel]; const ins = selBox.querySelectorAll('input.num'); if (ins[0] && o) { ins[0].value = o.x; ins[1].value = o.y; ins[2].value = o.extendHorizontal; ins[3].value = o.extendVertical } } sx.set(L().xScreenStart); sy.set(L().yScreenStart) })
  ed.on('style', () => { thumbCache.clear(); refresh() })
  ed.on('selection', () => { renderSelection(); if (tab === 'objects') renderObjects() })
  ed.on('problems', () => { renderTabs(); if (tab === 'check') renderCheck() })
  ed.on('deep', () => { if (tab === 'check') renderCheck() })
  show(tab)
  updateLevel()
  renderSelection()
  return { show, focusName: () => { show('level'); nameInput.focus(); nameInput.select() } }
}

/** a proportional rectangle for a map size */
export function sizeGlyph(s, box = 22) {
  const k = box / Math.max(s.width, s.height)
  return h('span.size-glyph', { style: { width: `${box}px`, height: `${box}px` } }, h('span', { style: { width: `${Math.max(3, s.width * k)}px`, height: `${Math.max(3, s.height * k)}px` } }))
}

function openSizePicker(anchor, ed) {
  const L = ed.level
  let anchorX = 0
  let anchorY = 2
  const grid = h('div.anchor-grid')
  const renderAnchor = () => grid.replaceChildren(...[0, 1, 2].flatMap((ay) => [0, 1, 2].map((ax) => h('button', { type: 'button', 'aria-pressed': String(ax === anchorX && ay === anchorY), title: 'Keep the map anchored here', on: { click: () => { anchorX = ax; anchorY = ay; renderAnchor() } } }))))
  renderAnchor()
  const opts = MAP_SIZES.map((s, code) => h('button.size-opt', { type: 'button', 'aria-pressed': String(code === L.tileArrangementCode), on: { click: () => resize(code) } },
    sizeGlyph(s, 44), h('b', `${s.cols - 2}×${s.rows - 2}`), h('span', `${s.width}×${s.height}`)))
  const pop = popover(anchor, h('div.size-pop', h('div.menu-label', 'Map size (visible cells)'), h('div.size-opts', opts),
    h('div.size-anchor', grid, h('p.phint', { style: { margin: 0 } }, 'Anchor: where the existing map stays when the size changes. Cells that no longer fit are dropped; undo brings them back.'))), { align: 'start' })
  async function resize(code) {
    if (code === L.tileArrangementCode) { pop?.close(); return }
    const s = MAP_SIZES[code]
    const shiftCols = Math.round(((s.cols - L.cols) * anchorX) / 2)
    const shiftRows = Math.round(((s.rows - L.rows) * anchorY) / 2)
    pop?.close()
    ed.run(`Map size ${s.cols - 2}×${s.rows - 2}`, () => ed.hist.setLevel(resizeLevel(L, code, { shiftCols, shiftRows })))
    requestAnimationFrame(() => ed.vp.fit())
  }
}

function duplicateObject(ed, slot) {
  const o = ed.level.objects[slot]
  const free = ed.level.objects.findIndex(isEmptyObject)
  if (free < 0) { toast('All 64 object slots are in use', { error: true }); return }
  ed.run('Duplicate object', () => ed.hist.setObject(free, { ...o, x: o.x + CELL_W, y: o.y }))
  ed.selectObject(free)
}

export function saveSelectionAsStamp(ed) {
  if (!ed.selection) return
  const pattern = extractPattern(ed.level, ed.selection)
  if (!pattern.cells.some(Boolean) && !pattern.objects.length) { toast('The selection is empty', { error: true }); return }
  const name = prompt('Name the stamp', `Stamp ${ed.selection.w}×${ed.selection.h}`)
  if (!name?.trim()) return
  try {
    saveStamp({ name: name.trim(), style: ed.style.styleIndex, pattern })
    ed.emit('stamps')
    toast(`Saved "${name.trim()}" to My stamps`)
  } catch (err) { toast(err.message, { error: true }) }
}

export function revealProblem(ed, p) {
  if (p.object != null && !isEmptyObject(ed.level.objects[p.object])) { ed.selectObject(p.object); ed.reveal(ed.renderer.objectBox(ed.level.objects[p.object])) }
  else if (p.cell) { ed.setSelection({ c0: p.cell.col, r0: p.cell.row, c1: p.cell.col, r1: p.cell.row, w: 1, h: 1 }); ed.reveal([p.cell.col * CELL_W, p.cell.row * CELL_H, CELL_W, CELL_H]) }
  else if (p.code === 'start' || p.code === 'scroll') ed.reveal([ed.level.xScreenStart + 16, ed.level.yScreenStart + 16, 320, 160])
  else if (p.code === 'entrance' || p.code === 'exit') { ed.emit('need-object') }
  else if (p.code === 'name') ed.emit('focus-name')
}

export { clearRectCells, moveSelection, fmtTime }
