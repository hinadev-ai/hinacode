A team of 8 on the yearly plan pays $1,536 a year. Change the numbers to match yours.

```ui
const [seats, setSeats] = useState(8)
const [yearly, setYearly] = useState(true)
<slider label="Seats" min={1} max={50} value={seats} onChange={(e) => setSeats(e.target.value)} />
<checkbox label="Pay yearly (20% off)" checked={yearly} onChange={(e) => setYearly(e.target.checked)} />
const monthly = seats * 20 * (yearly ? 0.8 : 1)
const usd = (n) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })
<box columns={2}>
  <box surface gap="none">
    <text tone="muted">Per month</text>
    <text variant="value">{usd(monthly)}</text>
  </box>
  <box surface gap="none">
    <text tone="muted">Per year</text>
    <text variant="value">{usd(monthly * 12)}</text>
  </box>
</box>
```
