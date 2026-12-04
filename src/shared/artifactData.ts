export const ARTIFACT_DATA_GUIDE = `To keep what the developer enters, use window.hinacode.data. It saves records with the artifact: JSON objects named by a collection and a key. They survive reloads and new versions you publish, and read_artifact_data shows them to you.
- data.subscribe(collection, (records) => ...) calls back with the collection's records now and after every change, whoever made it, and returns a function that stops it. Render from it.
- await data.set(collection, key, value) saves a whole value and answers the record. Pass { ifVersion } as a fourth argument to write only when the record is at that version, 0 for absent; a mismatch rejects with an Error whose current is the stored record.
- await data.get(collection, key) answers a record or null, await data.list(collection) the records, await data.remove(collection, key) deletes one.
A record is { collection, key, version, value, updatedAt }. A collection and a key are 1 to 128 characters, a value is a JSON object of at most 64 KB, and an artifact holds at most 1 MB.
<script type="module">
const { data } = window.hinacode
data.subscribe("votes", (records) => render(records))
button.onclick = () => data.set("votes", "developer", { choice: "b" })
</script>`
