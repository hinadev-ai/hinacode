Two of the six services failed their last deploy: `billing` and `search`.

```ui
const services = [
  { name: "api", team: "Core", status: "Healthy", minutes: 4 },
  { name: "billing", team: "Payments", status: "Failed", minutes: 11 },
  { name: "search", team: "Discovery", status: "Failed", minutes: 9 },
  { name: "web", team: "Core", status: "Healthy", minutes: 6 },
  { name: "mailer", team: "Growth", status: "Healthy", minutes: 3 },
  { name: "ledger", team: "Payments", status: "Healthy", minutes: 7 },
]
const [query, setQuery] = useState("")
const [team, setTeam] = useState("All teams")
<box direction="row" align="end">
  <input label="Find a service" type="search" placeholder="billing" value={query} onChange={(e) => setQuery(e.target.value)} />
  <select label="Team" value={team} onChange={(e) => setTeam(e.target.value)}
    options={["All teams", ...new Set(services.map((s) => s.team))]} />
</box>
const shown = services.filter((s) => s.name.includes(query.trim().toLowerCase()) && (team === "All teams" || s.team === team))
<text tone="muted">{shown.length} of {services.length} services</text>
<table label="Services" rows={shown} columns={[
  { key: "name", label: "Service" },
  { key: "team", label: "Team" },
  { key: "status", label: "Last deploy" },
  { key: "minutes", label: "Minutes" },
]} />
```
