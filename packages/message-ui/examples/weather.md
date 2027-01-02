Taipei stays at least 20 °C warmer than Sapporo all week.

```ui
const days = ["Mon", "Tue", "Wed", "Thu", "Fri"]
const cities = {
  Taipei: { now: 21, sky: "Light rain", highs: [21, 20, 22, 24, 23], rain: 70 },
  Sapporo: { now: -2, sky: "Snow", highs: [-1, 0, -3, -4, 1], rain: 20 },
}
const [unit, setUnit] = useState("°C")
const show = (celsius) => Math.round(unit === "°C" ? celsius : celsius * 1.8 + 32)
<select label="Temperature unit" value={unit} options={["°C", "°F"]} onChange={(e) => setUnit(e.target.value)} />
<box columns={2}>
  {Object.entries(cities).map(([name, city]) => (
    <box key={name} surface gap="sm">
      <text variant="label">{name}</text>
      <text variant="value">{show(city.now)}{unit}</text>
      <text tone="muted">{city.sky}, {city.rain}% chance of rain</text>
    </box>
  ))}
</box>
<chart label="Daily high" type="line" x="day" unit={unit} series={["Taipei", "Sapporo"]}
  rows={days.map((day, i) => ({ day, Taipei: show(cities.Taipei.highs[i]), Sapporo: show(cities.Sapporo.highs[i]) }))} />
```

These are sample figures, not a live forecast.
