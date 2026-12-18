"""Package only the files Chrome needs; no dependencies or build step required."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parent.parent
version = json.loads((root / "manifest.json").read_text(encoding="utf-8"))["version"]
output = root / "dist" / f"lightkick-v{version}.zip"
output.parent.mkdir(exist_ok=True)
files = ["manifest.json", "content.js", "playback.js", "theme.css", "popup.html", "popup.css", "popup.js"]
with ZipFile(output, "w", ZIP_DEFLATED) as archive:
    for filename in files:
        archive.write(root / filename, filename)
    for icon in sorted((root / "icons").glob("*.png")):
        archive.write(icon, icon.relative_to(root))
print(output)
