I found six placeholder clips that fit the intro.

```ui
const clips = [
  { id: "c1", title: "Harbour at dawn", kind: "Video", length: "0:12" },
  { id: "c2", title: "Paper texture", kind: "Image", length: "4K" },
  { id: "c3", title: "Night train", kind: "Video", length: "0:20" },
  { id: "c4", title: "Desk from above", kind: "Image", length: "6K" },
  { id: "c5", title: "Rain on glass", kind: "Video", length: "0:15" },
  { id: "c6", title: "Blue gradient", kind: "Image", length: "8K" },
]
const [kind, setKind] = useState("All")
const [picked, setPicked] = useState([])
<box direction="row" gap="sm" label="Filter by kind">
  {["All", "Video", "Image"].map((k) => <button key={k} pressed={kind === k} onClick={() => setKind(k)}>{k}</button>)}
</box>
<box columns={3}>
  {clips.filter((c) => kind === "All" || c.kind === kind).map((c) => (
    <box key={c.id} gap="sm">
      <image alt={c.title} />
      <text variant="label">{c.title}</text>
      <text variant="caption">{c.kind}, {c.length}</text>
      <checkbox label={`Use ${c.title}`} checked={picked.includes(c.id)}
        onChange={(e) => setPicked(e.target.checked ? [...picked, c.id] : picked.filter((id) => id !== c.id))} />
    </box>
  ))}
</box>
<button variant="primary" disabled={picked.length === 0}
  onClick={() => reply(`Use these clips: ${clips.filter((c) => picked.includes(c.id)).map((c) => c.title).join(", ")}`)}>
  Use {picked.length} selected
</button>
```
