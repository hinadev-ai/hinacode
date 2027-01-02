The opening has a still frame, a clip and a note about timing.

```ui
const [slide, setSlide] = useState(0)
<carousel label="Opening sequence" value={slide} onChange={(e) => setSlide(e.target.value)}>
  <image alt="Teal fading into orange" src="media/still.png" />
  <video label="Opening clip" src="media/take-3.mp4" />
  <box surface>
    <text variant="title">Timing</text>
    <table label="Timing" columns={[{ key: "part", label: "Part" }, { key: "seconds", label: "Seconds", align: "end" }]} rows={[{ part: "Still", seconds: 2 }, { part: "Clip", seconds: 8 }]} />
  </box>
</carousel>
```
