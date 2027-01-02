Here are the three takes of the sunrise shot. Take 2 has the most movement.

```ui
const takes = [
  { name: "Take 1", src: "media/take-1.mp4", poster: "media/take-1.jpg", captions: "media/take-1.vtt", note: "Slow, low light" },
  { name: "Take 2", src: "media/take-2.webm", poster: "media/take-2.jpg", note: "Faster color change" },
  { name: "Take 3", src: "media/take-3.mp4", poster: "media/take-3.jpg", note: "Strong contrast" },
]
const [index, setIndex] = useState(0)
<carousel label="Sunrise takes" value={index} onChange={(e) => setIndex(e.target.value)}>
  {takes.map((take) => (
    <box key={take.name} gap="sm">
      <video label={take.name} src={take.src} poster={take.poster} captions={take.captions} />
      <text tone="muted">{take.note}</text>
    </box>
  ))}
</carousel>
<button variant="primary" onClick={() => reply(`Use ${takes[index].name} (${takes[index].src}) for the sunrise shot.`)}>Use {takes[index].name}</button>
```
