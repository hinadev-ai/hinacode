I need three details before I set up the release.

```ui
const [step, setStep] = useState(0)
const [name, setName] = useState("")
const [channel, setChannel] = useState("beta")
const [notify, setNotify] = useState(true)
<text tone="muted">Step {step + 1} of 3</text>
{step === 0 && <input label="Release name" placeholder="2.4.0" value={name} onChange={(e) => setName(e.target.value)} />}
{step === 1 && <select label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)}
  options={[{ value: "beta", label: "Beta testers" }, { value: "stable", label: "Everyone" }]} />}
{step === 2 && <checkbox label="Email the changelog to subscribers" checked={notify} onChange={(e) => setNotify(e.target.checked)} />}
<box direction="row">
  {step > 0 && <button variant="ghost" onClick={() => setStep(step - 1)}>Back</button>}
  {step < 2 && <button variant="primary" disabled={name.trim() === ""} onClick={() => setStep(step + 1)}>Next</button>}
  {step === 2 && (
    <button variant="primary" onClick={() => reply(`Set up release ${name} for the ${channel} channel. ${notify ? "Email" : "Do not email"} the changelog.`)}>
      Set up release
    </button>
  )}
</box>
```
