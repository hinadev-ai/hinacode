export default [
  { name: "app.asar", path: "dist/linux-unpacked/resources/app.asar", brotli: false, limit: "135 MB" },
  { name: "Linux app, installed", path: "dist/linux-unpacked", brotli: false, limit: "450 MB" },
  { name: "Linux AppImage download", path: "dist/*.AppImage", brotli: false, limit: "190 MB" },
]
