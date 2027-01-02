export const RUNTIME = `(() => {
"use strict"
const format = globalThis.__format, sendReply = globalThis.__reply
delete globalThis.__format
delete globalThis.__reply
const ELEMENT = Symbol("element")
const MAX_ELEMENTS = 5000
const cells = new Map(), handlers = new Map(), events = new WeakSet()
let program = () => {}, previous = program, current = null, dirty = false, effects = [], count = 0, restored = {}, clicking = false

const segment = (key) => String(key).replace(/[%./|~\\s]/g, (char) => "%" + char.charCodeAt(0).toString(16) + ";")

const cell = (create) => {
  if (current === null) throw new Error("Hooks work only while the interface renders.")
  const key = current.path + "|" + current.index++
  if (!cells.has(key)) cells.set(key, create(key))
  return cells.get(key)
}
const pack = (value) =>
  value instanceof Date ? { $date: value.getTime() }
  : value instanceof Set ? { $set: [...value].map(pack) }
  : value instanceof Map ? { $map: [...value].map(pack) }
  : Array.isArray(value) ? value.map(pack)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, own]) => [key, pack(own)]))
  : value
const unpack = (value) => {
  if (Array.isArray(value)) return value.map(unpack)
  if (value === null || typeof value !== "object") return value
  if ("$date" in value) return new Date(value.$date)
  if ("$set" in value) return new Set(value.$set.map(unpack))
  if ("$map" in value) return new Map(value.$map.map(unpack))
  return Object.fromEntries(Object.entries(value).map(([key, own]) => [key, unpack(own)]))
}
const remember = () => { saved = [...cells].map(([key, own]) => [key, own, { ...own }]) }
const undo = () => {
  cells.clear()
  for (const [key, own, before] of saved) cells.set(key, Object.assign(own, before))
}
let saved = []
const unwrap = (value) => events.has(value) ? value.target.checked ?? value.target.value : value
const useReducer = (reduce, initial, init) => {
  const own = cell((key) => {
    const entry = { state: Object.hasOwn(restored, key) ? restored[key] : init ? init(initial) : initial }
    entry.dispatch = (action) => {
      const next = entry.reduce(entry.state, action)
      if (!Object.is(next, entry.state)) { entry.state = next; dirty = true }
    }
    return entry
  })
  own.reduce = reduce
  return [own.state, own.dispatch]
}
const useState = (initial) => useReducer(
  (state, action) => typeof action === "function" ? action(state) : unwrap(action),
  initial,
  (value) => typeof value === "function" ? value() : value,
)
const same = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
const useMemo = (create, deps) => {
  const own = cell(() => ({}))
  if (!same(own.deps, deps)) { own.value = create(); own.deps = deps }
  return own.value
}
const useCallback = (callback, deps) => useMemo(() => callback, deps)
const useRef = (value) => cell(() => ({ current: value }))
const useEffect = (run, deps) => {
  const own = cell(() => ({}))
  if (!same(own.deps, deps)) effects.push(() => { if (typeof own.stop === "function") own.stop(); own.deps = deps; own.stop = run() })
}
const hooks = { useState, useReducer, useMemo, useCallback, useRef, useEffect }

const h = (type, props, ...children) => ({ [ELEMENT]: true, type, props: { ...props }, children: children.length > 0 ? children : props.children ?? [] })
const render = (type, props, path) => {
  const outer = current
  current = { path, index: 0 }
  try { return type(props) } finally { current = outer }
}
const optionOf = (node) => ({ value: node.props.value ?? node.children.flat(9).join(""), label: node.children.flat(9).join("") })
const grow = (nodes) => {
  if (++count > MAX_ELEMENTS) throw new Error("The interface is too large to show.")
  return nodes
}
const resolve = (node, path) => {
  if (node === null || node === undefined || typeof node === "boolean") return []
  if (typeof node === "string" || typeof node === "number") return grow([String(node)])
  if (Array.isArray(node)) {
    const used = new Set()
    return node.flatMap((child, i) => {
      const own = segment(child?.props?.key ?? i)
      const key = used.has(own) ? own + "~" + i : own
      used.add(key)
      return resolve(child, path + "." + key)
    })
  }
  if (node[ELEMENT] !== true) throw new Error("Only text and elements can be shown, not " + (typeof node) + "s.")
  grow()
  const { key, children: _children, ...props } = node.props
  if (typeof node.type === "function") {
    const own = path + "/" + segment(node.type.name)
    return resolve(render(node.type, { ...props, children: node.children }, own), own)
  }
  const kept = {}, listens = []
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === "function") { handlers.set(path + " " + name, value); listens.push(name) }
    else if (value !== undefined && value !== null) kept[name] = value
  }
  if (node.type === "select" && kept.options === undefined) {
    kept.options = [node.children].flat(9).filter((child) => child?.type === "option").map(optionOf)
    return [{ type: node.type, id: path, props: kept, events: listens, children: [] }]
  }
  return [{ type: node.type, id: path, props: kept, events: listens, children: resolve(node.children, path) }]
}

const formatted = (kind, value, locale, options) =>
  format(kind, Number(value), typeof locale === "string" ? locale : Array.isArray(locale) ? String(locale[0]) : "", JSON.stringify(options ?? {}))
const define = (target, name, value) => Object.defineProperty(target, name, { value, configurable: true, writable: true })
define(Number.prototype, "toLocaleString", function (locale, options) { return formatted("number", this, locale, options) })
define(Date.prototype, "toLocaleString", function (locale, options) { return formatted("datetime", this, locale, options) })
define(Date.prototype, "toLocaleDateString", function (locale, options) { return formatted("date", this, locale, options) })
define(Date.prototype, "toLocaleTimeString", function (locale, options) { return formatted("time", this, locale, options) })
globalThis.Intl = {
  NumberFormat: function (locale, options) { return { format: (value) => formatted("number", value, locale, options) } },
  DateTimeFormat: function (locale, options) { return { format: (value) => formatted("intl", value ?? Date.now(), locale, options) } },
}
Object.assign(globalThis, hooks, { React: { ...hooks, Fragment: ({ children }) => children } })
globalThis.reply = (text) => {
  if (!clicking) throw new Error("reply() works only when the user clicks a button.")
  sendReply(typeof text === "string" ? text : JSON.stringify(text, null, 2))
}

return {
  restore: (json) => { restored = unpack(JSON.parse(json)) },
  snapshot: () => JSON.stringify(Object.fromEntries([...cells].filter(([, own]) => "reduce" in own).map(([key, own]) => [key, pack(own.state)]))),
  load: (next) => { remember(); previous = program; program = next },
  unload: () => { undo(); program = previous },
  rollback: undo,
  dispatch: (id, name, payload) => {
    const handler = handlers.get(id + " " + name)
    if (handler === undefined) return
    remember()
    const target = JSON.parse(payload)
    const event = { type: name.slice(2).toLowerCase(), target, currentTarget: target, preventDefault: () => {}, stopPropagation: () => {} }
    events.add(event)
    clicking = name === "onClick"
    try { handler(event) } finally { clicking = false }
  },
  render: () => {
    for (let pass = 0; pass < 25; pass++) {
      dirty = false
      effects = []
      count = 0
      handlers.clear()
      const roots = []
      render(() => program(h, (root) => { roots.push(root) }), {}, "root")
      const tree = resolve(roots, "ui")
      for (const effect of effects) effect()
      if (!dirty) return JSON.stringify(tree)
    }
    throw new Error("The interface keeps changing its own state while it renders.")
  },
}
})()`
