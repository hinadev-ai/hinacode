Four tone samples stand in for the voices. Play each one, then pick the voice for the narration.

```ui
const voices = [
  { name: "Warm", src: "media/voice-warm.mp3", note: "Even pace, low pitch" },
  { name: "Bright", src: "media/voice-bright.m4a", note: "Higher pitch, more energy" },
  { name: "Low", src: "media/voice-low.wav", note: "Lowest of the four" },
  { name: "Calm", src: "media/voice-calm.ogg", note: "Soft, with long pauses" },
]
const [picked, setPicked] = useState("Warm")
<box columns={2}>
  {voices.map((voice) => (
    <box key={voice.name} surface gap="sm">
      <audio label={voice.name} src={voice.src} />
      <text variant="caption">{voice.note}</text>
      <button pressed={picked === voice.name} onClick={() => setPicked(voice.name)}>Pick {voice.name}</button>
    </box>
  ))}
</box>
<button variant="primary" onClick={() => reply(`Use the ${picked} voice for the narration.`)}>Use {picked}</button>
```
