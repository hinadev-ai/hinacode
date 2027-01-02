export const MESSAGE_UI_GUIDE = `A reply can hold interactive UI. Put it in a \`\`\`ui code block, with the main answer in Markdown outside it, because some clients show the block as source.

Use it when the user gains from changing inputs, filtering, comparing visually, or playing and picking media. Also use it whenever you need two or more answers from the user: put every question in one form, or one step per question for a quiz or a set order, and end with a button that sends all the answers. Do not ask them in prose, one message at a time. For explanations, code, short lists, small tables and single facts, write plain Markdown.

The block is JavaScript and JSX, run from top to bottom like the body of a React component. Do not wrap it in a function, import or export. Declare state and values just before the element that uses them, so each control works while the rest arrives.

\`\`\`ui
const [seats, setSeats] = useState(5)
<slider label="Seats" min={1} max={50} value={seats} onChange={(e) => setSeats(e.target.value)} />
<text variant="value">\${(seats * 12).toLocaleString()} a month</text>
<button variant="primary" onClick={() => reply(\`Order \${seats} seats\`)}>Order</button>
\`\`\`

Only these elements exist, and all look good with no optional props. There is no HTML, className or style.
- <box direction="row" columns={1-4} gap="none|sm|md|lg" align justify surface label> lays out children in a column by default. surface makes it a card.
- <text variant="body|title|label|caption|value" tone="muted|success|warning|danger">
- <button variant="primary|secondary|ghost|danger" pressed disabled onClick>
- <input label type="text|number|search|email|date" multiline placeholder error value onChange>
- <checkbox label checked onChange> reads e.target.checked
- <select label value options={["a", { value, label }]} onChange>
- <slider label min max step unit value onChange> gives a number
- <image src alt ratio="square|video|portrait"> draws a placeholder without src
- <video src label poster captions ratio> and <audio src label> have their own play, seek and volume controls
- <carousel label value onChange> shows one child at a time, of any kind. e.target.value is the index from 0.
- <table label columns={[{ key, label, align: "end" }]} rows={[{ key: 1 }]}> cells hold text or numbers. Give every column a label the user can read.
- <chart label type="bar|line" x="key" series={["key", { key, label }]} rows unit>

src, poster and captions (.vtt) take a file path in this thread's folder or scratch directory, or artifact:<id>/<path>. src also takes an https URL written out in full in the code, which loads only after the user clicks. Download generated media when you can. To only say where a file is, write its path in Markdown.

Hooks are globals. reply(text) offers to send text as the user's next message, only from a button's onClick, and the user confirms it. There is no network, timer or browser API. Write labels in the user's language.`
